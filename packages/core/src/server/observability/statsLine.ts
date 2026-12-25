// One log entry of `createServer({ callStats })`: one method's, live list's
// or writer's numbers over a minute. The server writes it (`callStats.ts`)
// and the `quickdraw-stats` command reads it back (`../../cli/stats.ts`), so
// both take its shape from here. It carries no user, input or scope.

import {
  COARSE_BYTES,
  COARSE_MS,
  FINE_MS,
  read,
  total,
  type Histogram,
  type Scale,
} from "./histogram";

/** The entry's `category`, by which the command finds it in a log. */
export const STATS_CATEGORY = "quickdraw.stats";

/** What a line is about: method calls, reads of live lists, or batches of live updates. */
export type StatsKind = "call" | "collection" | "flush";

export const STATS_KINDS: readonly StatsKind[] = ["call", "collection", "flush"];

/** The name of the line that adds up the names past a minute's busiest. */
export const OTHERS = "_others";

/** The fields of one entry. Times are in milliseconds, sizes in bytes. */
export interface StatsLine {
  readonly category: typeof STATS_CATEGORY;
  readonly kind: StatsKind;
  /** `service.method`, or `service.collection.sub` (`resume`, `items`) for a read. */
  readonly name: string;
  /** How long the entry's window was. */
  readonly seconds: number;
  readonly count: number;
  /** Those that failed with `INTERNAL` or `TIMEOUT`, which the server also logs one by one. */
  readonly errors?: number;
  /**
   * How long they took. A call's or a read's wait for a slot is part of it;
   * a batch's wait for the ones before it is not, which is their time.
   */
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
  /** The wait for a slot, or behind the batches before it. */
  readonly queueP95: number;
  readonly accessP95?: number;
  /** Of the replies that have a size: a call from inside the server has none. */
  readonly bytesP95?: number;
  readonly totalMs: number;
  /**
   * How many names of its kind the window had, when they were more than get
   * a line of their own: the rest are in {@link OTHERS}. A name without a
   * line in such a window may be one of those, so its lines are not all of it.
   */
  readonly names?: number;
  /** The histogram of the durations, to add to other entries': `bucket:count` on `FINE_MS`. */
  readonly h: string;
  /** The histogram of a batch's waits, on `COARSE_MS`. */
  readonly hQueue?: string;
  /** The histogram of the reply sizes, on `COARSE_BYTES`. */
  readonly hBytes?: string;
}

/** Whole from 100 up, and three digits below: as exact as a histogram's percentile, and short. */
export function rounded(value: number): number {
  return value >= 100 ? Math.round(value) : Number(value.toPrecision(3));
}

/** What the command adds up of an entry. */
export interface ReadStats {
  readonly kind: StatsKind;
  readonly name: string;
  readonly count: number;
  readonly max: number;
  readonly totalMs: number;
  readonly names: number | undefined;
  readonly durations: Histogram;
  readonly waits: Histogram | undefined;
  readonly bytes: Histogram | undefined;
}

/** A number a server could have logged: a log may hold anything. */
function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function histogramIn(field: unknown, scale: Scale): Histogram | undefined {
  return typeof field === "string" ? read(scale, field) : undefined;
}

/**
 * Reads an entry back, or `undefined` when a field the command needs is
 * missing or malformed. Its histogram holds each of the ones it counted: one
 * with fewer was cut short, as some log systems do with a long field.
 */
export function readStatsLine(entry: Readonly<Record<string, unknown>>): ReadStats | undefined {
  const { name, count, max, totalMs, names } = entry;
  const kind = STATS_KINDS.find((known) => known === entry.kind);
  const durations = histogramIn(entry.h, FINE_MS);
  if (
    kind === undefined ||
    durations === undefined ||
    typeof name !== "string" ||
    !isAmount(max) ||
    !isAmount(totalMs) ||
    count !== total(durations)
  ) {
    return undefined;
  }
  return {
    kind,
    name,
    count,
    max,
    totalMs,
    names: isAmount(names) ? names : undefined,
    durations,
    waits: histogramIn(entry.hQueue, COARSE_MS),
    bytes: histogramIn(entry.hBytes, COARSE_BYTES),
  };
}
