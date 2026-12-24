// One log entry of `createServer({ callStats })`: one method's, live list's
// or writer's numbers over a minute. The server writes it (`callStats.ts`)
// and the `quickdraw-stats` command reads it back (`../../cli/stats.ts`), so
// both take its shape from here. It carries no user, input or scope.

import { COARSE_BYTES, FINE_MS, read, type Histogram } from "./histogram";

/** The entry's `category`, by which the command finds it in a log. */
export const STATS_CATEGORY = "quickdraw.stats";

/** What a line is about: method calls, reads of live lists, or batches of live updates. */
export type StatsKind = "call" | "collection" | "flush";

export const STATS_KINDS: readonly StatsKind[] = ["call", "collection", "flush"];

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
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
  /** The wait for a slot, or behind the batches before it. */
  readonly queueP95: number;
  readonly accessP95?: number;
  readonly bytesP95?: number;
  readonly totalMs: number;
  /** The histogram of the durations, to add to other entries': `bucket:count` on `FINE_MS`. */
  readonly h: string;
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
  readonly durations: Histogram;
  readonly bytes: Histogram | undefined;
}

/** Reads an entry back, or `undefined` when a field the command needs is missing or malformed. */
export function readStatsLine(entry: Readonly<Record<string, unknown>>): ReadStats | undefined {
  const { name, count, max, totalMs, h, hBytes } = entry;
  const kind = STATS_KINDS.find((known) => known === entry.kind);
  const durations = typeof h === "string" ? read(FINE_MS, h) : undefined;
  const bytes = typeof hBytes === "string" ? read(COARSE_BYTES, hBytes) : undefined;
  if (
    kind === undefined ||
    durations === undefined ||
    typeof name !== "string" ||
    typeof count !== "number" ||
    typeof max !== "number" ||
    typeof totalMs !== "number"
  ) {
    return undefined;
  }
  return { kind, name, count, max, totalMs, durations, bytes };
}
