// Which errors leave it open whether a write is stored. The tracked client
// asks when a write failed, and hands over what nobody knows the end of
// (`trackPrisma.ts`, `operations.ts`), so the server looks for it.
//
// Once a transaction's callback has returned, only its COMMIT is left. So
// whatever error comes then is about the COMMIT, and leaves it open unless it
// says no. The error of one write can be about anything, a wrong input too.
// So that one leaves nothing open unless it says that no answer came. A
// batch (`$transaction([...])`) counts as one write, for the same reason.
//
// Errors are told by their `code`, their `name` and their `cause.kind`, never
// by their class: an app may have two copies of a package. A wrong guess does
// no harm. The server looks before it says anything.

import { isErrorCode } from "../protocol/errors";

/**
 * Prisma's codes for a COMMIT that the database refused, and `P2028`: the
 * transaction's time was over, so its COMMIT was never sent.
 */
const REFUSED: ReadonlySet<unknown> = new Set(["P2028", "P2034", "P2002", "P2003", "P2011"]);

/** The same in the driver adapter's words: Prisma hands on what a COMMIT says as it is. */
const REFUSED_KINDS: ReadonlySet<unknown> = new Set([
  "TransactionWriteConflict",
  "UniqueConstraintViolation",
  "ForeignKeyConstraintViolation",
  "RestrictViolation",
  "NullConstraintViolation",
]);

/** No answer in time (quickdraw's own word, which `openDatabase` says), and Prisma's codes for a line that broke. */
const UNANSWERED: ReadonlySet<unknown> = new Set(["TIMEOUT", "P1008", "P1017"]);

const UNANSWERED_KINDS: ReadonlySet<unknown> = new Set(["SocketTimeout", "ConnectionClosed"]);

function codeOf(error: unknown): unknown {
  return (error as { readonly code?: unknown } | null | undefined)?.code;
}

/** What the driver adapter calls it, for an error that comes from there. */
function kindOf(error: unknown): unknown {
  const { name, cause } = (error ?? {}) as { readonly name?: unknown; readonly cause?: unknown };
  return name === "DriverAdapterError"
    ? (cause as { readonly kind?: unknown } | null | undefined)?.kind
    : undefined;
}

/**
 * True when the COMMIT of a transaction, which is all that was left of it,
 * ended with an error that says that it's not stored: the database refused it,
 * or it was never sent. After any other error nobody knows.
 */
export function refusesCommit(error: unknown): boolean {
  const code = codeOf(error);
  return (
    REFUSED.has(code) ||
    REFUSED_KINDS.has(kindOf(error)) ||
    (isErrorCode(code) && code !== "TIMEOUT")
  );
}

/** What an app says of its own database's errors: `trackPrisma(client, { isUnknownOutcome })`. */
export type UnknownOutcome = (error: unknown) => boolean;

/** What the app says. When it throws, nobody knows. */
function appSays(app: UnknownOutcome | undefined, error: unknown): boolean {
  try {
    return app?.(error) === true;
  } catch {
    return true;
  }
}

/**
 * True when one write, or a batch, ended with an error after which it may be
 * stored: no answer came, or the line broke, or `app` says so.
 */
export function leavesOpen(error: unknown, app?: UnknownOutcome): boolean {
  return (
    UNANSWERED.has(codeOf(error)) || UNANSWERED_KINDS.has(kindOf(error)) || appSays(app, error)
  );
}
