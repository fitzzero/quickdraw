// Statistics of every method in the log (`createServer({ callStats })`).
// Slow calls are logged and fast ones are not, so a log alone says nothing
// of a method's p50 or p95. This counts every call, every read of a live
// list and every batch of live updates in memory, in one small histogram per
// name (`histogram.ts`), and each minute logs the busiest names' lines
// (`statsLine.ts`) and starts again.
//
// Why the log and not metrics: a metric with an attribute per method is a
// series per method, outcome and bucket, and a large app has thousands. A
// minute's lines are at most `top` per kind, the busiest by total time, and
// one more, `_others`, for the rest together. So a name that is among the
// busiest in some minutes only has lines of those minutes alone, and they may
// look better or worse than its day: every line of a minute with more names
// than lines says so (`names`), and the command marks the names that may lack
// minutes.
//
// Percentiles of two minutes, or of two servers, cannot be averaged, so each
// line carries its histogram, and the `quickdraw-stats` command adds them.
//
// Batches of live updates leave one at a time, so one slow batch makes all
// those behind it late. A batch's times are its own work, which puts the
// writers whose batches take the time first; its wait is counted apart.
//
// Cost: a call is one map lookup and four counts, after its reply was sent;
// a name takes about 2.4 KB while it is in use, freed with each line.

import type { Logger } from "../../contract/logger";
import {
  isFault,
  type CallRecord,
  type CollectionReadRecord,
  type FlushRecord,
  type RecordListener,
} from "../pipeline/metrics";
import {
  add,
  COARSE_BYTES,
  COARSE_MS,
  createHistogram,
  FINE_MS,
  merge,
  percentile,
  total,
  write,
  type Histogram,
} from "./histogram";
import {
  OTHERS,
  rounded,
  STATS_CATEGORY,
  STATS_KINDS,
  type StatsKind,
  type StatsLine,
} from "./statsLine";
import { UNKNOWN_NAME } from "./tracing";

/** Options of `createServer({ callStats })`. */
export interface CallStatsOptions {
  /** How often the lines are logged and the counts start again, in milliseconds; at least 1,000. Default 60,000. */
  readonly everyMs?: number;
  /**
   * How many names get a line of their own, of each kind: the busiest, by
   * total time. The others of that minute share one line, `_others`, and a
   * day's numbers of such a name lack the minute: raise it above the number
   * of names the app has to see them whole. Default 40.
   */
  readonly top?: number;
}

const DEFAULT_EVERY_MS = 60_000;
const MIN_EVERY_MS = 1_000;
/** The longest interval a timer honours. */
const MAX_EVERY_MS = 2_147_483_647;
const DEFAULT_TOP = 40;

/** The live updates of writes made outside any call. */
const OUTSIDE = "_outside";

/** What a line's message calls the things it counted: one, or several. */
const COUNTED: Readonly<Record<StatsKind, readonly [string, string]>> = {
  call: ["call", "calls"],
  collection: ["read", "reads"],
  flush: ["batch", "batches"],
};

interface Settings {
  readonly everyMs: number;
  readonly top: number;
}

/** The settings from `createServer`'s option; `undefined` when it is off. */
export function callStatsSettings(
  option: boolean | CallStatsOptions | undefined,
): Settings | undefined {
  if (option === undefined || option === false) {
    return undefined;
  }
  const given: CallStatsOptions = option === true ? {} : option;
  if (typeof given !== "object" || given === null) {
    throw new TypeError("createServer: callStats must be true, false or its options");
  }
  const { everyMs = DEFAULT_EVERY_MS, top = DEFAULT_TOP } = given;
  if (!(Number.isSafeInteger(everyMs) && everyMs >= MIN_EVERY_MS && everyMs <= MAX_EVERY_MS)) {
    throw new TypeError(
      `createServer: callStats.everyMs must be a whole number of milliseconds, at least ${MIN_EVERY_MS}`,
    );
  }
  if (!(Number.isSafeInteger(top) && top >= 1)) {
    throw new TypeError("createServer: callStats.top must be a whole number, at least 1");
  }
  return { everyMs, top };
}

/** One name's numbers since the last line. */
interface Series {
  count: number;
  errors: number;
  maxMs: number;
  totalMs: number;
  readonly durations: Histogram;
  readonly queues: Histogram;
  /** A call's only. */
  readonly accesses: Histogram | undefined;
  /** A call's and a read's, of the replies that have a size; live updates have none. */
  readonly bytes: Histogram | undefined;
}

function createSeries(kind: StatsKind): Series {
  return {
    count: 0,
    errors: 0,
    maxMs: 0,
    totalMs: 0,
    durations: createHistogram(FINE_MS),
    queues: createHistogram(COARSE_MS),
    accesses: kind === "call" ? createHistogram(COARSE_MS) : undefined,
    bytes: kind === "flush" ? undefined : createHistogram(COARSE_BYTES),
  };
}

function countOne(series: Series, durationMs: number, queueMs: number): void {
  series.count += 1;
  series.totalMs += durationMs;
  series.maxMs = Math.max(series.maxMs, durationMs);
  add(series.durations, durationMs);
  add(series.queues, queueMs);
}

/** What a call's and a read's records have in common: how they ended, and their reply's size. */
function countReply(series: Series, { outcome, bytes }: CallRecord | CollectionReadRecord): void {
  if (isFault(outcome)) {
    series.errors += 1;
  }
  // A call from inside the server sends no reply, and some parsers measure none.
  if (series.bytes !== undefined && bytes > 0) {
    add(series.bytes, bytes);
  }
}

function mergeAll(kind: StatsKind, all: readonly Series[]): Series {
  const sum = createSeries(kind);
  for (const series of all) {
    sum.count += series.count;
    sum.errors += series.errors;
    sum.totalMs += series.totalMs;
    sum.maxMs = Math.max(sum.maxMs, series.maxMs);
    merge(sum.durations, series.durations);
    merge(sum.queues, series.queues);
    if (sum.accesses !== undefined && series.accesses !== undefined) {
      merge(sum.accesses, series.accesses);
    }
    if (sum.bytes !== undefined && series.bytes !== undefined) {
      merge(sum.bytes, series.bytes);
    }
  }
  return sum;
}

function lineOf(
  kind: StatsKind,
  name: string,
  series: Series,
  window: Pick<StatsLine, "seconds" | "names">,
): StatsLine {
  const { durations, queues, accesses, maxMs } = series;
  const bytes = series.bytes !== undefined && total(series.bytes) > 0 ? series.bytes : undefined;
  // A bucket's middle may lie above the highest value that fell in it.
  const at = (share: number): number => rounded(Math.min(percentile(durations, share), maxMs));
  return {
    category: STATS_CATEGORY,
    kind,
    name,
    seconds: window.seconds,
    count: series.count,
    ...(kind === "flush" ? {} : { errors: series.errors }),
    p50: at(0.5),
    p95: at(0.95),
    max: rounded(maxMs),
    queueP95: rounded(percentile(queues, 0.95)),
    ...(accesses === undefined ? {} : { accessP95: rounded(percentile(accesses, 0.95)) }),
    ...(bytes === undefined ? {} : { bytesP95: Math.round(percentile(bytes, 0.95)) }),
    totalMs: rounded(series.totalMs),
    ...(window.names === undefined ? {} : { names: window.names }),
    h: write(durations),
    ...(kind === "flush" ? { hQueue: write(queues) } : {}),
    ...(bytes === undefined ? {} : { hBytes: write(bytes) }),
  };
}

function messageOf({ kind, name, count, seconds, p50, p95, max }: StatsLine): string {
  const counted = COUNTED[kind][count === 1 ? 0 : 1];
  return `${name}: ${count} ${counted} in ${seconds} s, p50 ${p50} ms, p95 ${p95} ms, slowest ${max} ms`;
}

/** Running statistics: hand it every record the dispatcher makes. */
export interface CallStats extends RecordListener {
  /** Stops the timer, and logs what was counted since the last lines. */
  readonly stop: () => void;
}

/**
 * Starts counting, and logs the lines every `everyMs`: at `info`, nothing
 * for a kind that counted nothing. The timer does not keep the process
 * alive, and a logger that throws does not end it. `createServer({ callStats
 * })` starts it and stops it on `close()`.
 */
export function createCallStats(options: Settings & { readonly logger: Logger }): CallStats {
  const { logger, everyMs, top } = options;
  const windows: Readonly<Record<StatsKind, Map<string, Series>>> = {
    call: new Map(),
    collection: new Map(),
    flush: new Map(),
  };
  let since = performance.now();
  const seriesOf = (kind: StatsKind, name: string): Series => {
    const window = windows[kind];
    let series = window.get(name);
    if (series === undefined) {
      series = createSeries(kind);
      window.set(name, series);
    }
    return series;
  };
  const log = (line: StatsLine): void => {
    try {
      logger.info(messageOf(line), { ...line });
    } catch {
      // The timer runs this, where an error ends the process, and there is nowhere else to say it.
    }
  };
  const report = (): void => {
    const now = performance.now();
    const seconds = Math.round((now - since) / 100) / 10;
    since = now;
    for (const kind of STATS_KINDS) {
      const ranked = [...windows[kind]].sort(([, a], [, b]) => b.totalMs - a.totalMs);
      windows[kind].clear();
      const names = ranked.length > top ? ranked.length : undefined;
      const lines = ranked.slice(0, top);
      if (names !== undefined) {
        const rest = ranked.slice(top).map(([, series]) => series);
        lines.push([OTHERS, mergeAll(kind, rest)]);
      }
      for (const [name, series] of lines) {
        log(lineOf(kind, name, series, { seconds, names }));
      }
    }
  };
  const timer = setInterval(report, everyMs);
  timer.unref();
  return Object.freeze({
    call(record: CallRecord) {
      const known = record.kind !== undefined;
      const series = seriesOf("call", known ? `${record.service}.${record.method}` : UNKNOWN_NAME);
      countOne(series, record.durationMs, record.queueMs);
      countReply(series, record);
      if (series.accesses !== undefined) {
        add(series.accesses, record.stages.access);
      }
    },
    collectionRead(record: CollectionReadRecord) {
      const { service, collection, kind, known } = record;
      const name = known ? `${service}.${collection}.${kind}` : UNKNOWN_NAME;
      const series = seriesOf("collection", name);
      countOne(series, record.durationMs, record.queueMs);
      countReply(series, record);
    },
    flush({ service, method, waitMs, runMs }: FlushRecord) {
      const series = seriesOf("flush", service === undefined ? OUTSIDE : `${service}.${method}`);
      countOne(series, runMs, waitMs);
    },
    stop() {
      clearInterval(timer);
      report();
    },
  });
}

/** The statistics `createServer({ callStats })` asked for; both are `undefined` when it is off. */
export interface ServerCallStats {
  /** Hands them every record the dispatcher makes. */
  readonly listener: RecordListener | undefined;
  /** Starts counting, once the server is built. */
  readonly start: ((logger: Logger) => CallStats) | undefined;
}

/**
 * Checks the `callStats` option at once: a bad one throws before anything
 * starts. The listener is there for the dispatcher to be made with, and
 * hands its records on once the statistics started.
 */
export function prepareCallStats(option: boolean | CallStatsOptions | undefined): ServerCallStats {
  const settings = callStatsSettings(option);
  if (settings === undefined) {
    return { listener: undefined, start: undefined };
  }
  let stats: CallStats | undefined;
  return {
    listener: {
      call: (record) => stats?.call(record),
      collectionRead: (record) => stats?.collectionRead(record),
      flush: (record) => stats?.flush(record),
    },
    start: (logger) => {
      stats = createCallStats({ ...settings, logger });
      return stats;
    },
  };
}
