// Which errors say that nobody knows whether a write is stored. The code alone
// doesn't: a call that ran too long says `TIMEOUT` as well, and so does a read
// that got no answer. So whoever finds out that a write or a COMMIT got none
// marks its error: the tracked client (`../../prisma/trackPrisma.ts`), and the
// line to PostgreSQL for a client that isn't tracked
// (`../../prisma/postgres/adapter.ts`).
//
// The caller hears `TIMEOUT` for such an error (`../pipeline/errors.ts`), and
// `isUnknownOutcome` on the client (`src/client/call.ts`) is the word for it on
// the other side of the wire. A page can't tell the reasons apart, and for each
// of them it has to look.

import { QuickdrawError } from "../../protocol/errors";

/** What {@link unknownOutcome} says, and what the database's log lines are told by. */
export const NO_ANSWER = "The database gave no answer";

/** The errors of writes that may be stored. */
const lost = new WeakSet<object>();

/** Says of `error` that a write or a COMMIT ended with it, and that nobody knows whether it's stored. */
export function markLost(error: unknown): void {
  if (typeof error === "object" && error !== null) {
    lost.add(error);
  }
}

/**
 * True when `error` is of a write, or of the COMMIT of a transaction, that the
 * database gave no answer to: it may be stored. Also when the app has put an
 * error of its own around it, with that one as its `cause`. The server looks
 * for the write itself, and tells every open page when it's stored. So let the
 * error go on to the caller, and don't do it again unless twice does no harm.
 * False for a refusal of the database (`P2002`), for a read, for a query that
 * was never sent, and for a call that only ran too long.
 *
 * @example
 * try {
 *   await db.$transaction(async (tx) => await placeOrder(tx, order));
 * } catch (error) {
 *   // The goods stay reserved: the order may be there.
 *   if (!isUnknownOutcome(error)) await release(order.goods);
 *   throw error;
 * }
 */
export function isUnknownOutcome(error: unknown): boolean {
  const seen = new Set<object>();
  let one = error;
  while (typeof one === "object" && one !== null && !seen.has(one)) {
    if (lost.has(one)) {
      return true;
    }
    seen.add(one);
    one = (one as { readonly cause?: unknown }).cause;
  }
  return false;
}

/** The error of a statement that got no answer, with the error it came from (the driver's, or Prisma's around it) as its `cause`. */
export function unknownOutcome(cause: unknown): QuickdrawError {
  const error = new QuickdrawError("TIMEOUT", NO_ANSWER);
  error.cause = cause;
  return error;
}
