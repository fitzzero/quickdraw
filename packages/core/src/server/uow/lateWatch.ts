// The log about late live updates. They leave one batch at a time for the
// whole server (`flush.ts`), so they come late when a batch takes long, when
// more batches come than can leave, and when one never ends, behind which
// none leaves at all. A batch that itself takes longer than `slowMs` has a
// warning of its own as it ends (`../pipeline/metrics.ts`). The rest is said
// here, once a minute for as long as it lasts:
//
// - updates left more than `slowMs` after their write, the wait and the
//   batch's own time together: how late, and which batch took the longest;
// - a batch does not end while another one waits: its name, and how many wait.
//
// What one slow batch alone held up is not said again, since that batch's own
// warning says that all those behind it waited.
//
// A batch that ends is looked at then. One that never does tells nobody, and
// neither does a queue that never empties, so a timer looks as well, but only
// while a batch waits or something late is still to be said.

import { AsyncLocalStorage } from "node:async_hooks";
import type { Logger } from "../../contract/logger";
import { batchOf, type FlushRecord } from "../pipeline/metrics";

/** While updates are late, the log says so this often. */
const SAY_EVERY_MS = 60_000;

/**
 * How often the timer looks, and how long a batch has run by then to be one
 * that does not end: it is named 20 to 40 seconds after it began to hold up
 * another.
 */
const LOOK_EVERY_MS = 20_000;

/** Told how a dispatcher's queue of flushes moves. A flush started inside another is not in it. */
export interface LateWatch {
  /** A flush arrived, and waits for those before it. */
  arrived(): void;
  /** Its turn came. */
  started(flush: Omit<FlushRecord, "runMs">): void;
  /** It ended, whether it failed or not. */
  ended(record: FlushRecord): void;
  /** Stops the timer for good: the server closed. */
  stop(): void;
}

/** What left since the log last said something about it. */
interface Left {
  /** How many batches left late. */
  readonly late: number;
  /** The most a batch left after its write. */
  readonly lateMs: number;
  /** The batch that itself took the longest, late or not. */
  readonly longest: FlushRecord | undefined;
}

const NOTHING: Left = { late: 0, lateMs: 0, longest: undefined };

function add(left: Left, record: FlushRecord, slowMs: number): Left {
  const lateMs = record.waitMs + record.runMs;
  const { longest } = left;
  return {
    late: left.late + (lateMs > slowMs ? 1 : 0),
    lateMs: Math.max(left.lateMs, lateMs),
    longest: longest === undefined || record.runMs > longest.runMs ? record : longest,
  };
}

/** True when updates left late, by more than the warning of the longest batch, if it has one, says already. */
function isNews({ lateMs, longest }: Left, slowMs: number): boolean {
  const said = longest !== undefined && longest.runMs > slowMs ? longest.runMs : 0;
  return lateMs - said > slowMs;
}

function lateMessage({ late, lateMs, longest }: Left): string {
  const batches = `${late} ${late === 1 ? "batch" : "batches"}`;
  const which = longest === undefined ? "" : `. The longest batch: ${batchOf(longest)}`;
  return (
    `Live updates came up to ${Math.round(lateMs)} ms late (${batches}), ` +
    `because they leave one batch at a time${which}`
  );
}

function stuckMessage(running: FlushRecord, waiting: number): string {
  const batches = waiting === 1 ? "1 batch waits" : `${waiting} batches wait`;
  return (
    `The live updates of ${batchOf(running)} so far and have not ended, and ${batches} behind them: ` +
    "no live update leaves until they end. Look for a query that hangs"
  );
}

/** One timer that calls `ring`. It belongs to no call, and does not keep the process alive. */
export function createAlarm(outsideCalls: <T>(fn: () => T) => T, ring: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const clear = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  return {
    clear,
    /** Rings in `delayMs`, unless it is set already. */
    set(delayMs: number): void {
      if (timer === undefined && !stopped) {
        timer = outsideCalls(() => setTimeout(ring, Math.ceil(delayMs)));
        timer.unref();
      }
    },
    /** Never rings again. */
    stop(): void {
      stopped = true;
      clear();
    },
  };
}

/** Watches a dispatcher's queue of flushes, and logs to `logger` while its live updates are late. */
export function createLateWatch(logger: Logger, slowMs: number): LateWatch {
  // The timer, and what is logged here, are about no one call: inside the one that happened to
  // come by they would carry its trace.
  const outsideCalls = AsyncLocalStorage.snapshot();
  /** How many arrived and have not ended. */
  let pending = 0;
  let running: Omit<FlushRecord, "runMs"> | undefined;
  let startedAt = 0;
  /** The running batch was named as one that does not end. */
  let named = false;
  let left = NOTHING;
  let saidAt = -Infinity;
  const alarm = createAlarm(outsideCalls, () => {
    alarm.clear();
    look();
  });

  const say = (message: string, meta: object): void => {
    saidAt = performance.now();
    left = NOTHING;
    // The next look comes a whole turn after this.
    alarm.clear();
    outsideCalls(() => logger.warn(message, { category: "quickdraw.flush", ...meta }));
  };

  /** Looks again in a while: when the minute since the last line is over, if that is sooner. */
  const lookLater = (): void => {
    const rest = saidAt + SAY_EVERY_MS - performance.now();
    alarm.set(rest > 0 ? Math.min(rest, LOOK_EVERY_MS) : LOOK_EVERY_MS);
  };

  /** Says what is news, at most once a minute, but names a batch that does not end as soon as it is found. */
  function look(): void {
    const now = performance.now();
    const due = now - saidAt >= SAY_EVERY_MS;
    const record = running === undefined ? undefined : { ...running, runMs: now - startedAt };
    const waiting = pending - 1;
    if (
      record !== undefined &&
      waiting > 0 &&
      record.runMs >= LOOK_EVERY_MS &&
      record.waitMs + record.runMs > slowMs
    ) {
      if (due || !named) {
        named = true;
        say(stuckMessage(record, waiting), { ...record, waiting });
      }
    } else if (!isNews(left, slowMs)) {
      left = NOTHING;
    } else if (due) {
      say(lateMessage(left), { lateMs: left.lateMs, batches: left.late, longest: left.longest });
    }
    if (waiting > 0 || left.late > 0) {
      lookLater();
    }
  }

  return Object.freeze({
    arrived() {
      pending += 1;
      if (pending > 1) {
        lookLater();
      }
    },
    started(flush: Omit<FlushRecord, "runMs">) {
      running = flush;
      startedAt = performance.now();
      named = false;
    },
    ended(record: FlushRecord) {
      pending -= 1;
      running = undefined;
      left = add(left, record, slowMs);
      if (pending === 0) {
        look();
      }
    },
    stop: alarm.stop,
  });
}
