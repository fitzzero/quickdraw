// Small histograms, for percentiles from logs alone (`callStats.ts`, and the
// `quickdraw-stats` command that reads its lines). Percentiles of two
// minutes, or of two servers, cannot be averaged; two histograms can be
// added. So a log line carries its histogram as text, and a day's
// percentiles come from the sum.
//
// A histogram counts values in buckets that each reach the same share
// higher than the one before, so a percentile is as exact for a call of two
// milliseconds as for one of two seconds: it is off by at most half a step.
// The lowest buckets hold 0 alone, then everything up to `from`; the last
// one also holds what lies above it.
//
// The scales never change: logs hold their bucket numbers.

/** How a histogram's buckets lie. */
export interface Scale {
  /** The top of bucket 1; what lies below it is not told apart, except 0. */
  readonly from: number;
  /** How many times as high each later bucket reaches as the one before it. */
  readonly growth: number;
  /** One over the growth's logarithm: turns a value's logarithm into its bucket. */
  readonly perStep: number;
  readonly buckets: number;
}

function scale(from: number, to: number, growth: number): Scale {
  const perStep = 1 / Math.log(growth);
  // Bucket 0 is 0, bucket 1 reaches `from`, and the last one reaches `to`.
  const buckets = 2 + Math.ceil(Math.log(to / from) * perStep);
  return Object.freeze({ from, growth, perStep, buckets });
}

/** Milliseconds from 0.1 to ten minutes, in steps of 5%: percentiles within 2.5%. */
export const FINE_MS: Scale = scale(0.1, 600_000, 1.05);

/** Milliseconds from 0.1 to ten minutes, in steps of 20%: percentiles within 10%, for a quarter of the memory. */
export const COARSE_MS: Scale = scale(0.1, 600_000, 1.2);

/** Bytes from 10 to a gigabyte, in steps of 20%. */
export const COARSE_BYTES: Scale = scale(10, 1_000_000_000, 1.2);

/** Counts of values, by bucket of a scale. */
export interface Histogram {
  readonly scale: Scale;
  readonly counts: Uint32Array;
}

export function createHistogram(of: Scale): Histogram {
  return { scale: of, counts: new Uint32Array(of.buckets) };
}

function bucketOf({ from, perStep, buckets }: Scale, value: number): number {
  if (value <= 0) {
    return 0;
  }
  if (value <= from) {
    return 1;
  }
  return Math.min(buckets - 1, 1 + Math.ceil(Math.log(value / from) * perStep));
}

/** Counts one value. */
export function add({ scale: of, counts }: Histogram, value: number): void {
  const bucket = bucketOf(of, value);
  counts[bucket] = (counts[bucket] ?? 0) + 1;
}

/** What a bucket's values are taken for: the middle between its bounds, as ratios go. */
function middleOf({ from, growth }: Scale, bucket: number): number {
  if (bucket <= 1) {
    return bucket * from;
  }
  return from * growth ** (bucket - 1.5);
}

/** How many values a histogram counted. */
export function total({ counts }: Histogram): number {
  return counts.reduce((sum, count) => sum + count, 0);
}

/** The value `share` (0.95) of the counted ones do not exceed, to half a bucket; 0 when nothing was counted. */
export function percentile(histogram: Histogram, share: number): number {
  const { scale: of, counts } = histogram;
  const rank = Math.max(1, Math.ceil(share * total(histogram)));
  let seen = 0;
  const bucket = counts.findIndex((count) => {
    seen += count;
    return seen >= rank;
  });
  return bucket < 0 ? 0 : middleOf(of, bucket);
}

/** Adds `other`'s counts to `into`'s; both are of one scale. */
export function merge(into: Histogram, other: Histogram): void {
  for (const [bucket, count] of other.counts.entries()) {
    into.counts[bucket] = (into.counts[bucket] ?? 0) + count;
  }
}

/** A histogram as text: `bucket:count` for each bucket that counted something, as `"77:210,78:190"`. */
export function write({ counts }: Histogram): string {
  const used: string[] = [];
  for (const [bucket, count] of counts.entries()) {
    if (count > 0) {
      used.push(`${bucket}:${count}`);
    }
  }
  return used.join(",");
}

/** The histogram `text` writes on scale `of`, or `undefined` when it is not one. */
export function read(of: Scale, text: string): Histogram | undefined {
  const histogram = createHistogram(of);
  for (const part of text === "" ? [] : text.split(",")) {
    const [, bucket = "", count = ""] = /^(\d+):(\d+)$/.exec(part) ?? [];
    if (bucket === "" || Number(bucket) >= of.buckets) {
      return undefined;
    }
    histogram.counts[Number(bucket)] = Number(count);
  }
  return histogram;
}
