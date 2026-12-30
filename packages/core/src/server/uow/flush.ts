// The flush (RFC 0003 section 5.3): once a handler has settled and its
// response was sent, its unit of work merges the recorded writes per row,
// takes one revision, and hands the batch to the dispatcher's sinks in the
// order they were given. A sink that throws is logged with the rows it
// failed on; every other sink then hears about it through `onFlushError`.
// Nothing here rejects: the caller's response was already sent.
//
// A dispatcher runs its flushes one after another, in revision order
// (`inRevisionOrder`): a flush's sinks run once every flush with a lower
// revision has finished its own, so frames leave in revision order and a
// client that merges a patch only "when rev is newer" never drops one. A
// slow flush therefore holds up every flush behind it: each one's record
// (`FlushRecord`) tells that wait from the flush's own time, and the log says
// when live updates come late for it (`lateWatch.ts`).
//
// Something else can take a place in that queue: a look for a write whose
// answer got lost (`inTurn`, `lostWrites.ts`). What was written after it waits
// behind it, and what it finds leaves in its turn.
//
// The app's `onFlush` hears of every flush, and may write to the database
// itself. What it writes flushes in its turn like any other write, and is
// known for its own (`inObserver`), or it would hear of that flush too, write
// again, and never stop.

import { AsyncLocalStorage } from "node:async_hooks";
import type { Logger } from "../../contract/logger";
import type { Revision } from "../../protocol/envelope";
import { describeError, type FlushRecord } from "../pipeline/metrics";
import { nextRev } from "../rev";
import { noFlushSink, type FlushInfo, type FlushOrigin, type FlushSink } from "./flushSink";
import type { LateWatch } from "./lateWatch";
import { mergeRecords } from "./records";
import type { UnitOfWorkScope, WriteRecord } from "./types";

// The dispatcher's tracked writes make them through this module, within their import budget.
export { createLateWatch } from "./lateWatch";
export { createLostWrites, type LostWritesParts } from "./lostWrites";

/** How many rows a failure's log entry names. */
const LOGGED_ROWS = 20;

function logFailure(
  logger: Logger,
  message: string,
  writes: readonly WriteRecord[],
  info: FlushInfo,
  error: unknown,
): void {
  logger.error(message, {
    category: "quickdraw.flush",
    requestId: info.requestId,
    service: info.service,
    method: info.method,
    rev: info.rev,
    rowCount: writes.length,
    rows: writes.slice(0, LOGGED_ROWS).map((write) => `${write.op} ${write.model} ${write.id}`),
    error: describeError(error),
  });
}

/** Where the writes of a unit come from, as its sink hears it: the call's warnings stay with the unit. */
export function originOf(scope: UnitOfWorkScope): FlushOrigin {
  const { sink: _sink, warnings: _warnings, detached: _detached, ...origin } = scope;
  return origin;
}

/**
 * Merges `records`, takes one revision and hands the batch to `scope.sink`.
 * With nothing recorded, or nothing left once merged (rows the unit created
 * and deleted again), no revision is taken and the sink is not called.
 * Never rejects; a sink's failure is logged.
 */
export async function flushWrites(
  records: readonly WriteRecord[],
  scope: UnitOfWorkScope,
  logger: Logger,
): Promise<void> {
  const writes = mergeRecords(records);
  if (writes.length === 0) {
    return;
  }
  const info: FlushInfo = { ...originOf(scope), rev: nextRev() };
  try {
    await scope.sink.flush(writes, info);
  } catch (error) {
    logFailure(
      logger,
      "Flushing writes failed; the response was already sent",
      writes,
      info,
      error,
    );
  }
}

interface Failure {
  readonly sink: FlushSink;
  readonly error: unknown;
}

/** Tells every sink but the one that failed, after all of them ran. */
async function reportFailures(
  sinks: readonly FlushSink[],
  failures: readonly Failure[],
  writes: readonly WriteRecord[],
  info: FlushInfo,
  logger: Logger,
): Promise<void> {
  for (const sink of sinks) {
    const failure = failures.find((candidate) => candidate.sink !== sink);
    if (failure === undefined || sink.onFlushError === undefined) {
      continue;
    }
    try {
      await sink.onFlushError(writes, info, failure.error);
    } catch (error) {
      logFailure(
        logger,
        "A flush sink failed to handle another sink's failure",
        writes,
        info,
        error,
      );
    }
  }
}

/**
 * Where a dispatcher's flushes take their revision when it is not the one
 * `flushWrites` took: a cluster's shared counter (`../cluster/revisions.ts`).
 */
export interface FlushRevisions {
  /**
   * Called when a flush arrives: `undefined` to keep the flush's own
   * revision, or a function that resolves with the revision to use instead,
   * called when the flush's turn comes. That one is past `left`, the highest
   * that has left by then, and known to every server of the cluster.
   */
  forFlush(): ((left: Revision) => Promise<Revision>) | undefined;
}

/**
 * Told of each flush once it ended, whether it failed or not. `own` is true
 * for one that holds only what an observer wrote ({@link inObserver}).
 */
export type FlushObserver = (record: FlushRecord, own: boolean) => void;

const observers = new AsyncLocalStorage<boolean>();

/** True in whatever an observer of flushes started, on any server of the process. */
export function inObserver(): boolean {
  return observers.getStore() === true;
}

/** Runs `fn` as no observer's work: writes that others made too are not its own. */
export function outsideObserver<T>(fn: () => T): T {
  return observers.run(false, fn);
}

/** A dispatcher's sink, whose flushes leave one after another: {@link inRevisionOrder}. */
export interface OrderedSink extends FlushSink {
  /**
   * Runs `fn` once everything that arrived before it has left, and holds up
   * what arrives after it until `fn` has ended. What `fn` flushes itself
   * leaves at once.
   */
  inTurn(fn: () => Promise<void>): Promise<void>;
}

/**
 * A sink that runs the flushes it receives one at a time, in the order they
 * arrive, which is revision order: `flushWrites` takes a flush's revision
 * and hands the batch over in one synchronous step. A flush waits until the
 * flush before it has finished every sink; one that fails does not hold up
 * the next. A flush started from inside one of these runs (a sink that
 * writes through `qd.run`) runs at once instead: waiting for the run that
 * started it would never end.
 *
 * With `revisions` that hand out their own (a cluster's shared counter), a
 * flush asks for its revision when it arrives, and its sinks run with it
 * once its turn comes and the answer is in: still in arrival order, which
 * the revisions keep increasing.
 *
 * A flush that leaves before others that arrived first (one started from
 * inside a run, or in its turn by `inTurn`) took its revision after theirs.
 * They take a new one when they leave, or a page that has the row from the
 * first would drop what they say of it as older. With `revisions` that one is
 * theirs to give, too: no other server would know of one that this process made.
 *
 * `observe` is told how long each flush waited for its turn and how long it
 * then took, the wait for a shared revision included: the flushes behind it
 * wait for that too. One started inside another waited for nothing. It is
 * told outside the run, so what it writes itself waits for its turn.
 *
 * `watch` is told as each flush arrives, takes its turn and ends, but for
 * those started inside another, which wait in no queue.
 */
export function inRevisionOrder(
  sink: FlushSink,
  revisions?: FlushRevisions,
  observe?: FlushObserver,
  watch?: LateWatch,
): OrderedSink {
  const running = new AsyncLocalStorage<boolean>();
  let last: Promise<void> = Promise.resolve();
  /** The highest revision that has left. */
  let left = 0;
  const pastLeft = (rev: Revision): Revision => (rev > left ? rev : nextRev());
  const queue = (fn: () => Promise<void>): Promise<void> => {
    const run = last.then(() => running.run(true, fn));
    last = run.catch(() => undefined);
    return run;
  };
  const tell = (record: FlushRecord): void => {
    const own = inObserver();
    running.run(false, () => observers.run(true, () => observe?.(record, own)));
  };
  return Object.freeze({
    flush(writes: readonly WriteRecord[], info: FlushInfo): Promise<void> {
      const arrivedAt = performance.now();
      const shared = revisions?.forFlush();
      const flushFrom = async (startedAt: number, late?: LateWatch): Promise<void> => {
        const flush = {
          requestId: info.requestId,
          service: info.service,
          method: info.method,
          rows: writes.length,
          waitMs: startedAt - arrivedAt,
        };
        late?.started(flush);
        try {
          const rev = shared === undefined ? pastLeft(info.rev) : await shared(left);
          left = Math.max(left, rev);
          await sink.flush(writes, { ...info, rev });
        } finally {
          const record = { ...flush, runMs: performance.now() - startedAt };
          tell(record);
          late?.ended(record);
        }
      };
      if (running.getStore() === true) {
        return flushFrom(arrivedAt);
      }
      watch?.arrived();
      return queue(() => flushFrom(performance.now(), watch));
    },
    inTurn: queue,
  });
}

/**
 * One sink made of several: each batch goes to every sink in order, a sink
 * that throws is logged and the others still run, and once all have run
 * every sink but a failed one receives `onFlushError`. It never rejects. A
 * lone sink is returned as it is, and no sinks make one that does nothing.
 */
export function combineSinks(sinks: readonly FlushSink[], logger: Logger): FlushSink {
  const all = [...sinks];
  if (all.length === 0) {
    return noFlushSink;
  }
  if (all.length === 1 && all[0] !== undefined) {
    return all[0];
  }
  return Object.freeze({
    async flush(writes: readonly WriteRecord[], info: FlushInfo): Promise<void> {
      const failures: Failure[] = [];
      for (const sink of all) {
        try {
          await sink.flush(writes, info);
        } catch (error) {
          failures.push({ sink, error });
          logFailure(
            logger,
            "A flush sink failed; the response was already sent",
            writes,
            info,
            error,
          );
        }
      }
      if (failures.length > 0) {
        await reportFailures(all, failures, writes, info, logger);
      }
    },
  });
}
