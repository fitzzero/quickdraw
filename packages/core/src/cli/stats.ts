// The work of the `quickdraw-stats` command: adds up the lines servers log
// with `createServer({ callStats })` (`../server/observability/statsLine.ts`)
// and prints each name's percentiles over all of them. Percentiles of
// different minutes and servers cannot be averaged, so it adds the lines'
// histograms, and the result is as exact as one line is: within 5%.
//
// It takes a log as the log system hands it out. Entries are looked for in
// the line's JSON, in the objects inside it (Cloud Logging's `jsonPayload`),
// in JSON written as a string inside it (pm2's and Docker's `message` and
// `log`), and after a text the line starts with (a timestamp). Every other
// line is ignored.

import { createHistogram, FINE_MS, merge, percentile } from "../server/observability/histogram";
import {
  readStatsLine,
  rounded,
  STATS_CATEGORY,
  STATS_KINDS,
  type ReadStats,
  type StatsKind,
} from "../server/observability/statsLine";

/** Where the command reads and writes. */
export interface StatsInput {
  /** The log, line by line; read only when there is something to add up. */
  readonly lines: () => AsyncIterable<string>;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
}

const USAGE = `Usage: quickdraw-stats < api.log

Adds up the lines a quickdraw server logs with createServer({ callStats: true })
and prints, busiest first, how often each method was called, its p50, p95, p99
and slowest call, the p95 of its replies' sizes and its total time. The same for
live lists and live updates. Lines of several servers and days add up.

It reads the log on stdin: JSON lines, in whatever the log system wrapped around
them (jsonPayload, message, a timestamp before them), or one JSON array of them.
Other lines are ignored. The server's logger has to write its fields as JSON.
`;

type Entry = Readonly<Record<string, unknown>>;

/** How deep an entry may sit in what a log system wraps around it. */
const MAX_DEPTH = 10;
/** How many opening braces of a line are tried as the start of its JSON. */
const MAX_STARTS = 5;

/** The JSON object in a text, from its first brace on that starts one to its end. */
function jsonIn(text: string): unknown {
  let start = text.indexOf("{");
  for (let tries = 0; start >= 0 && tries < MAX_STARTS; tries += 1) {
    try {
      return JSON.parse(text.slice(start)) as unknown;
    } catch {
      start = text.indexOf("{", start + 1);
    }
  }
  return undefined;
}

/** The statistics entries in `value`, and in whatever it wraps. */
function* entriesIn(value: unknown, depth = 0): Generator<Entry> {
  if (depth > MAX_DEPTH) {
    return;
  }
  if (typeof value === "string") {
    if (value.includes(STATS_CATEGORY)) {
      yield* entriesIn(jsonIn(value), depth + 1);
    }
    return;
  }
  if (typeof value !== "object" || value === null) {
    return;
  }
  const fields = value as Entry;
  if (fields.category === STATS_CATEGORY) {
    yield fields;
    return;
  }
  for (const member of Object.values(fields)) {
    yield* entriesIn(member, depth + 1);
  }
}

/**
 * The first line of a log that is one JSON value, not a line per entry: the
 * array `gcloud logging read --format=json` prints, or the object
 * `aws logs filter-log-events` does.
 */
const DOCUMENT_START = /^\s*(?:\[\s*(?:[{\]]|$)|\{\s*$)/;

/** The statistics entries of a log. */
async function* entriesOf(lines: AsyncIterable<string>): AsyncGenerator<Entry> {
  let document: string[] | undefined;
  let started = false;
  for await (const line of lines) {
    if (!started && line.trim() !== "") {
      started = true;
      document = DOCUMENT_START.test(line) ? [] : undefined;
    }
    if (document === undefined) {
      yield* entriesIn(line);
    } else {
      document.push(line);
    }
  }
  if (document !== undefined) {
    yield* entriesIn(JSON.parse(document.join("\n")));
  }
}

/** One name's lines, added up. */
interface Sum {
  count: number;
  maxMs: number;
  totalMs: number;
  readonly durations: ReadStats["durations"];
  bytes: ReadStats["bytes"];
}

type Sums = Readonly<Record<StatsKind, Map<string, Sum>>>;

function addTo(sums: Sums, stats: ReadStats): void {
  const names = sums[stats.kind];
  let sum = names.get(stats.name);
  if (sum === undefined) {
    sum = {
      count: 0,
      maxMs: 0,
      totalMs: 0,
      durations: createHistogram(FINE_MS),
      bytes: undefined,
    };
    names.set(stats.name, sum);
  }
  sum.count += stats.count;
  sum.maxMs = Math.max(sum.maxMs, stats.max);
  sum.totalMs += stats.totalMs;
  merge(sum.durations, stats.durations);
  if (stats.bytes !== undefined) {
    sum.bytes ??= createHistogram(stats.bytes.scale);
    merge(sum.bytes, stats.bytes);
  }
}

function number(value: number): string {
  return rounded(value).toLocaleString("en-US");
}

/** A size to three digits: `940 B`, `12.3 KB`, `1.63 MB`. */
function size(bytes: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 999.5 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${Number(value.toPrecision(3))} ${units[unit]}`;
}

const TITLES: Readonly<Record<StatsKind, string>> = {
  call: "Calls",
  collection: "Live lists",
  flush: "Live updates",
};

const COLUMNS = ["count", "p50 ms", "p95 ms", "p99 ms", "slowest ms", "size p95", "total s"];

function rowOf(name: string, { count, maxMs, totalMs, durations, bytes }: Sum): string[] {
  const at = (share: number): string => number(Math.min(percentile(durations, share), maxMs));
  return [
    name,
    count.toLocaleString("en-US"),
    at(0.5),
    at(0.95),
    at(0.99),
    number(maxMs),
    bytes === undefined ? "-" : size(percentile(bytes, 0.95)),
    number(totalMs / 1000),
  ];
}

/** A table: the names to the left, the numbers to the right of their columns. */
function tableOf(kind: StatsKind, names: ReadonlyMap<string, Sum>): string {
  const busiest = [...names].sort(([, a], [, b]) => b.totalMs - a.totalMs);
  const rows = [[TITLES[kind], ...COLUMNS], ...busiest.map(([name, sum]) => rowOf(name, sum))];
  const widths = [TITLES[kind], ...COLUMNS].map((_, column) =>
    Math.max(...rows.map((row) => row[column]?.length ?? 0)),
  );
  const pad = (cell: string, column: number): string =>
    column === 0 ? cell.padEnd(widths[column] ?? 0) : cell.padStart(widths[column] ?? 0);
  return rows.map((row) => `${row.map(pad).join("  ")}\n`).join("");
}

/**
 * Runs the command with `args` (the arguments after `quickdraw-stats`), and
 * resolves with its exit code: 0, 1 when the log holds no line it can add
 * up, 2 for a usage error.
 */
export async function main(args: readonly string[], io: StatsInput): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    io.out(USAGE);
    return 0;
  }
  if (args.length > 0) {
    io.err(`quickdraw-stats: unknown argument "${String(args[0])}"\n\n${USAGE}`);
    return 2;
  }
  const sums: Sums = { call: new Map(), collection: new Map(), flush: new Map() };
  let unreadable = 0;
  try {
    for await (const entry of entriesOf(io.lines())) {
      const stats = readStatsLine(entry);
      if (stats === undefined) {
        unreadable += 1;
      } else {
        addTo(sums, stats);
      }
    }
  } catch (error) {
    io.err(`quickdraw-stats: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  if (unreadable > 0) {
    io.err(`quickdraw-stats: skipped ${unreadable} entries it could not read\n`);
  }
  const tables = STATS_KINDS.filter((kind) => sums[kind].size > 0).map((kind) =>
    tableOf(kind, sums[kind]),
  );
  if (tables.length === 0) {
    io.err(
      `quickdraw-stats: no ${STATS_CATEGORY} entry in the log. They come from createServer({ callStats: true }) with a logger that writes its fields as JSON\n`,
    );
    return 1;
  }
  io.out(tables.join("\n"));
  return 0;
}
