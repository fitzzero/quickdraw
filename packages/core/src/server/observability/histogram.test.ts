// The histograms behind `callStats` and `quickdraw-stats`: percentiles from
// them are close to the exact ones, and adding two equals counting it all.

import { describe, expect, it } from "vitest";
import {
  add,
  COARSE_BYTES,
  COARSE_MS,
  createHistogram,
  FINE_MS,
  merge,
  percentile,
  read,
  total,
  write,
  type Histogram,
  type Scale,
} from "./histogram";

/** Random numbers from 0 to 1, the same in every run. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

/** Durations as a server's: most of a few milliseconds, some of seconds. */
function durations(count: number, seed = 7): number[] {
  const random = seeded(seed);
  return Array.from({ length: count }, () => 0.2 * Math.exp(random() ** 3 * 12));
}

function counted(of: Scale, values: readonly number[]): Histogram {
  const histogram = createHistogram(of);
  for (const value of values) {
    add(histogram, value);
  }
  return histogram;
}

function exact(values: readonly number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] ?? 0;
}

const SHARES = [0.01, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99, 0.999, 1];

describe("a histogram", () => {
  it("gives percentiles within 5% of the exact ones on 10,000 random values", () => {
    const values = durations(10_000);
    // From under a millisecond to half a minute: every size of call there is.
    expect(exact(values, 0)).toBeLessThan(0.5);
    expect(exact(values, 1)).toBeGreaterThan(10_000);
    const histogram = counted(FINE_MS, values);
    for (const share of SHARES) {
      const ratio = percentile(histogram, share) / exact(values, share);
      expect(ratio, `p${share * 100}`).toBeGreaterThan(0.975);
      expect(ratio, `p${share * 100}`).toBeLessThan(1.025);
    }
  });

  it("gives them within 10% on the coarse scales", () => {
    const values = durations(10_000);
    const coarse = counted(COARSE_MS, values);
    const bytes = values.map((value) => Math.round(value * 1000));
    const sizes = counted(COARSE_BYTES, bytes);
    for (const share of SHARES) {
      expect(Math.abs(percentile(coarse, share) / exact(values, share) - 1)).toBeLessThan(0.1);
      expect(Math.abs(percentile(sizes, share) / exact(bytes, share) - 1)).toBeLessThan(0.1);
    }
  });

  it("holds the same after adding two halves as after counting the whole", () => {
    const values = durations(4_000);
    const whole = counted(FINE_MS, values);
    const sum = counted(FINE_MS, values.slice(0, 1_500));
    merge(sum, counted(FINE_MS, values.slice(1_500)));
    expect(sum.counts).toEqual(whole.counts);
    expect(total(sum)).toBe(4_000);
  });

  it("tells 0 from little, and keeps what lies outside its scale in its outer buckets", () => {
    const none = counted(COARSE_MS, [0, 0, 0]);
    expect(percentile(none, 0.95)).toBe(0);
    expect(percentile(counted(FINE_MS, [0.0004, 0.1]), 1)).toBe(0.1);
    const beyond = counted(FINE_MS, [600_000, 86_400_000]);
    expect(percentile(beyond, 1) / 600_000).toBeGreaterThan(0.95);
    expect(percentile(createHistogram(FINE_MS), 0.5)).toBe(0);
  });

  it("puts a bucket's own bounds in it, up to the last", () => {
    for (let bucket = 2; bucket < FINE_MS.buckets - 1; bucket += 1) {
      const top = FINE_MS.from * FINE_MS.growth ** (bucket - 1);
      expect(write(counted(FINE_MS, [top * 0.9999]))).toBe(`${bucket}:1`);
      expect(write(counted(FINE_MS, [top * 1.0001]))).toBe(`${bucket + 1}:1`);
    }
  });

  it("keeps the bucket numbers that logs already hold", () => {
    // A server writes these numbers into its log, and `quickdraw-stats` reads them back with the
    // scales of its own version, months later or against a fleet that is half upgraded. With any
    // other scale the same numbers stand for other times, and every percentile of those logs is
    // wrong without an error. A scale that must change needs a new field in the line beside the old.
    const bucketsOf = (of: Scale, values: readonly number[]): string[] =>
      values.map((value) => write(counted(of, [value])).replace(":1", ""));
    const times = [0, 0.05, 0.5, 4, 25, 120, 3_000, 60_000, 700_000];
    expect(bucketsOf(FINE_MS, times).join()).toBe("0,1,34,77,115,147,213,274,321");
    expect(bucketsOf(COARSE_MS, times).join()).toBe("0,1,10,22,32,40,58,74,87");
    const sizes = [0, 5, 100, 1_000, 20_000, 1_630_000, 2_000_000_000];
    expect(bucketsOf(COARSE_BYTES, sizes).join()).toBe("0,1,14,27,43,67,103");
    // The same numbers, read back.
    const middle = (of: Scale, text: string): number =>
      percentile(read(of, text) ?? createHistogram(of), 0.5);
    expect(middle(FINE_MS, "77:1")).toBeCloseTo(3.979, 3);
    expect(middle(COARSE_MS, "22:1")).toBeCloseTo(4.2, 3);
    expect(middle(COARSE_BYTES, "27:1")).toBeCloseTo(1_045.013, 3);
  });

  it("is written with only the buckets it used, and read back the same", () => {
    const histogram = counted(FINE_MS, [0, 4.1, 4.1, 120]);
    const text = write(histogram);
    expect(text).toMatch(/^0:1,\d+:2,\d+:1$/);
    expect(read(FINE_MS, text)?.counts).toEqual(histogram.counts);
    expect(write(createHistogram(FINE_MS))).toBe("");
    expect(read(FINE_MS, "")?.counts).toEqual(createHistogram(FINE_MS).counts);
  });

  it("reads nothing from text that is no histogram of its scale", () => {
    for (const text of ["x", "3", "3:", ":4", "3:-1", "3:1.5", "3:1,", `${FINE_MS.buckets}:1`]) {
      expect(read(FINE_MS, text), text).toBeUndefined();
    }
  });
});
