// The one word for "nobody knows whether it's stored": `TIMEOUT`. A caller
// hears it when the server gave no answer in time, and the server's own code
// when the database gave none. `isUnknownOutcome` on the client
// (`src/client/call.ts`) is the same rule on the other side of the wire.

import { QuickdrawError } from "../../protocol/errors";

/** What {@link unknownOutcome} says, and what the database's log lines are told by. */
export const NO_ANSWER = "The database gave no answer";

/**
 * True when `error` leaves a write's outcome unknown: each `QuickdrawError`
 * with the code `TIMEOUT`, which is what a database opened with
 * `openDatabase` says when a query or a COMMIT got no answer. The write may
 * be stored: look before doing it again, or before saying that it failed.
 * False for a refusal of the database (`P2002`), and for a query that was
 * never sent.
 *
 * @example
 * try {
 *   return await db.order.create({ data: { id, ...order } });
 * } catch (error) {
 *   if (!isUnknownOutcome(error)) throw error;
 *   return await db.order.findUniqueOrThrow({ where: { id } }); // stored after all?
 * }
 */
export function isUnknownOutcome(error: unknown): boolean {
  return error instanceof QuickdrawError && error.code === "TIMEOUT";
}

/** The error of a statement that got no answer, with the error it came from (the driver's, or Prisma's around it) as its `cause`. */
export function unknownOutcome(cause: unknown): QuickdrawError {
  const error = new QuickdrawError("TIMEOUT", NO_ANSWER);
  error.cause = cause;
  return error;
}
