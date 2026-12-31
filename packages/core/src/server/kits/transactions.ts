// The interactive transactions the kits write in (RFC 0003 sections 5.1 and
// 12). A transaction's writes join the call's unit of work when it commits
// and are dropped when it rolls back; the framework's own reads inside it
// (access policies) go through its client.
//
// A kit change that reads rows and writes what it decided from them (a
// sharing change, a `reorder`) runs SERIALIZABLE: PostgreSQL's default
// isolation (READ COMMITTED) would let two changes that run at once both read
// the old state, and the second write undo the first. Under SERIALIZABLE the
// database fails one of them instead, also when the other write had nothing to
// do with it (a row's `updatedAt`). Nothing of the failed one is stored, so it
// runs once more from its beginning, up to three times in all; after that the
// kit answers `CONFLICT`. After any other failure it never runs again: nobody
// knows whether a COMMIT that got no answer is stored.

import { setTimeout as sleep } from "node:timers/promises";
import { QuickdrawError } from "../../protocol/errors";

/** How a kit's transaction runs. */
export interface KitTransaction {
  /** Who runs it, for the error when the client has no `$transaction`: "The sharing kit's changes". */
  readonly owner: string;
  /**
   * Run SERIALIZABLE, and again when the database fails the transaction for a
   * concurrent one. Failed every time, it is `CONFLICT` with this message.
   * Default isolation and one try without it.
   */
  readonly conflict?: string;
  /** The call's `ctx.signal`: once it aborted, nobody waits for the change, and it is not tried again. */
  readonly signal?: AbortSignal;
  /** The transaction's time limit in milliseconds; the client's default (Prisma's is 5 s) without it. */
  readonly timeoutMs?: number;
  /** How long it may wait to start, in milliseconds; the client's default (Prisma's is 2 s) without it. */
  readonly maxWaitMs?: number;
}

/**
 * True for Prisma's report of a transaction the database failed for a
 * concurrent one: `P2034` when a statement fails (a concurrent update of the
 * row), and the driver adapter's own `TransactionWriteConflict` when the
 * commit does (PostgreSQL finds most serialization failures only then;
 * Prisma 7 passes that one through unmapped).
 */
function isWriteConflict(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if (error.name === "PrismaClientKnownRequestError") {
    return (error as Error & { readonly code?: unknown }).code === "P2034";
  }
  const kind: unknown = (error.cause as { readonly kind?: unknown } | undefined)?.kind;
  return error.name === "DriverAdapterError" && kind === "TransactionWriteConflict";
}

/** How long to wait at most before the second and the third try, in milliseconds: a random part of it. */
const PAUSES_MS: readonly number[] = [25, 75];

/** Waits before another try, after `failed` of them; false when there is none left, or the call ended. */
async function mayTryAgain(failed: number, signal: AbortSignal | undefined): Promise<boolean> {
  const pause = PAUSES_MS[failed - 1];
  const ended = (): boolean => signal?.aborted === true;
  if (pause === undefined || ended()) {
    return false;
  }
  await sleep(Math.random() * pause);
  return !ended();
}

function optionsOf(how: KitTransaction): object | undefined {
  const options = {
    ...(how.conflict === undefined ? {} : { isolationLevel: "Serializable" }),
    ...(how.timeoutMs === undefined ? {} : { timeout: how.timeoutMs }),
    ...(how.maxWaitMs === undefined ? {} : { maxWait: how.maxWaitMs }),
  };
  return Object.keys(options).length === 0 ? undefined : Object.freeze(options);
}

/**
 * Runs `fn` in an interactive transaction of the database client, as `how`
 * says. With `conflict`, `fn` can run up to three times, each in a new
 * transaction: it has to read everything it decides from again when `again`
 * is true, and take nothing along from the try before.
 */
export async function inKitTransaction<T>(
  db: unknown,
  fn: (tx: unknown, again: boolean) => Promise<T>,
  how: KitTransaction,
): Promise<T> {
  const client = db as { readonly $transaction?: unknown } | null;
  if (typeof client?.$transaction !== "function") {
    throw new QuickdrawError("INTERNAL", `${how.owner} need a database client with $transaction`);
  }
  const run = client.$transaction as (
    callback: (tx: unknown) => Promise<T>,
    options?: object,
  ) => Promise<T>;
  const options = optionsOf(how);
  for (let failed = 0; ; ) {
    const again = failed > 0;
    const attempt = async (tx: unknown): Promise<T> => await fn(tx, again);
    try {
      return await (options === undefined
        ? run.call(client, attempt)
        : run.call(client, attempt, options));
    } catch (error) {
      if (how.conflict === undefined || !isWriteConflict(error)) {
        throw error;
      }
      failed += 1;
      if (!(await mayTryAgain(failed, how.signal))) {
        const conflict = new QuickdrawError("CONFLICT", how.conflict);
        conflict.cause = error;
        throw conflict;
      }
    }
  }
}
