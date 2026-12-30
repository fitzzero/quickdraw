// How the pipeline turns whatever a stage or handler threw into the error the
// caller receives (RFC 0003 section 3). A `QuickdrawError` with one of the
// error codes passes through. Prisma's two known request errors that callers
// can act on become `CONFLICT` and `NOT_FOUND`. The error of a write that the
// database gave no answer to becomes `TIMEOUT`, whatever the driver calls it:
// nobody knows whether it's stored, and the caller has to hear that rather than
// that it failed. Everything else becomes `INTERNAL` with the generic message, keeping the original as `cause` for
// the log and for in-process callers; `toWire` never sends it. That includes
// a `QuickdrawError` whose code is not one of the error codes, which a cast or
// a 4.x port (`new QuickdrawError(404, ...)`) can build: no transport has a
// reply or an HTTP status for it.

import { INTERNAL_MESSAGE, isErrorCode, QuickdrawError } from "../../protocol/errors";
import { isUnknownOutcome } from "../uow/unknownOutcome";

/** What a caller hears of a write that got no answer. */
const MAY_BE_STORED = "The database gave no answer, so nobody knows whether this is stored";

/** The error a cancelled call settles with. */
export function cancelledError(): QuickdrawError {
  return new QuickdrawError("CANCELLED", "The call was cancelled");
}

/** The error a call settles with when its handler runs past the time limit. */
export function timeoutError(timeoutMs: number): QuickdrawError {
  return new QuickdrawError("TIMEOUT", `The call ran past its time limit of ${timeoutMs} ms`);
}

/** Throws `CANCELLED` when `signal` has aborted. */
export function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw cancelledError();
  }
}

/**
 * The error a call settles with once its signal aborted: the `TIMEOUT` error
 * its time limit aborted it with, or else `CANCELLED`.
 */
export function abortError(signal: AbortSignal): QuickdrawError {
  const reason: unknown = signal.reason;
  return reason instanceof QuickdrawError && reason.code === "TIMEOUT" ? reason : cancelledError();
}

/** The code of a known request error of Prisma's, such as `P2002`. */
function prismaCode(error: unknown): unknown {
  return error instanceof Error && error.name === "PrismaClientKnownRequestError"
    ? (error as Error & { readonly code?: unknown }).code
    : undefined;
}

/**
 * True when a write failed because another row has that value already: a name,
 * an address, an id (Prisma's `P2002`). Also for the `CONFLICT` that another
 * service's method, called through `ctx.services`, made of one. False for a
 * `CONFLICT` that a handler throws by itself. In a transaction, catch it
 * outside: PostgreSQL has ended that one.
 *
 * @example
 * if (isTaken(error)) return { error: "name_taken" };
 */
export function isTaken(error: unknown): boolean {
  const thrown = error instanceof QuickdrawError ? error.cause : error;
  return prismaCode(thrown) === "P2002";
}

function knownError(error: unknown): QuickdrawError | undefined {
  if (isUnknownOutcome(error)) {
    return new QuickdrawError("TIMEOUT", MAY_BE_STORED);
  }
  const code = prismaCode(error);
  if (code === "P2002") {
    return new QuickdrawError("CONFLICT", "A unique constraint failed");
  }
  if (code === "P2025") {
    return new QuickdrawError("NOT_FOUND", "Record not found");
  }
  return undefined;
}

/**
 * The `QuickdrawError` a caller receives for `error`. Anything but a
 * `QuickdrawError` with a known code becomes another error that keeps the
 * original as `cause`, so it can be logged in full.
 */
export function toQuickdrawError(error: unknown): QuickdrawError {
  if (error instanceof QuickdrawError && isErrorCode(error.code)) {
    return error;
  }
  const mapped = knownError(error) ?? new QuickdrawError("INTERNAL", INTERNAL_MESSAGE);
  mapped.cause = error;
  return mapped;
}
