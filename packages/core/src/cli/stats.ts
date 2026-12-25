// The work of the `quickdraw-stats` command: adds up the lines servers log
// with `createServer({ callStats })` (`../server/observability/statsLine.ts`)
// and prints each name's percentiles over all of them. Percentiles of
// different minutes and servers cannot be averaged, so it adds the lines'
// histograms, and the result is as exact as one line is: the times within
// 5%, from 0.1 ms up, the sizes and the waits, whose scale is coarser, within
// about 10%. `logEntries.ts` finds the lines in what a log system made of
// them, in memory that does not grow with the log.
//
// A server logs a line for the busiest names of a minute only, and the rest
// of them together. Such a minute's lines say so, and a name without one in
// it is marked: what it did then, if anything, is in no line of its own, so
// its row has only some of its minutes, and may look better or worse than it
// was.

import {
  createHistogram,
  FINE_MS,
  merge,
  percentile,
  type Histogram,
} from "../server/observability/histogram";
import {
  OTHERS,
  rounded,
  STATS_CATEGORY,
  STATS_KINDS,
  type ReadStats,
  type StatsKind,
} from "../server/observability/statsLine";
import { createLogReader } from "./logEntries";

/** Where the command reads and writes. */
export interface StatsInput {
  /** The log, in pieces cut anywhere; read only when there is something to add up. */
  readonly log: () => AsyncIterable<string>;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
}

const USAGE = `Usage: quickdraw-stats < api.log

Adds up the lines a quickdraw server logs with createServer({ callStats: true })
and prints, busiest first, how often each method was called, its p50, p95, p99
and slowest call, the p95 of its replies' sizes and its total time. The same for
live lists, and for live updates with how long they waited for the ones before
them. Lines of several servers and days add up. A name marked * was not among
the busiest in some of the minutes, so its row may lack them.

It reads the log on stdin, of any length: JSON lines, in whatever the log system
wrapped around them (jsonPayload, message, a timestamp before them), or one JSON
array of them. Other lines are ignored. Entries that were cut off are skipped and
counted. The server's logger has to write its fields as JSON.
`;

/** One name's lines, added up. */
interface Sum {
  count: number;
  maxMs: number;
  totalMs: number;
  /** Its lines of minutes that had more names than lines. */
  crowded: number;
  readonly durations: Histogram;
  waits: Histogram | undefined;
  bytes: Histogram | undefined;
}

type Names = Map<string, Sum>;

interface Sums {
  readonly of: Readonly<Record<StatsKind, Names>>;
  /** The most names a minute had, when they were more than its lines. */
  mostNames: number;
}

function mergeInto(sum: Histogram | undefined, more: Histogram | undefined): Histogram | undefined {
  if (more === undefined) {
    return sum;
  }
  const into = sum ?? createHistogram(more.scale);
  merge(into, more);
  return into;
}

function addTo(sums: Sums, stats: ReadStats): void {
  const names = sums.of[stats.kind];
  let sum = names.get(stats.name);
  if (sum === undefined) {
    sum = {
      count: 0,
      maxMs: 0,
      totalMs: 0,
      crowded: 0,
      durations: createHistogram(FINE_MS),
      waits: undefined,
      bytes: undefined,
    };
    names.set(stats.name, sum);
  }
  sum.count += stats.count;
  sum.maxMs = Math.max(sum.maxMs, stats.max);
  sum.totalMs += stats.totalMs;
  sum.crowded += stats.names === undefined ? 0 : 1;
  merge(sum.durations, stats.durations);
  sum.waits = mergeInto(sum.waits, stats.waits);
  sum.bytes = mergeInto(sum.bytes, stats.bytes);
  sums.mostNames = Math.max(sums.mostNames, stats.names ?? 0);
}

/**
 * The names whose rows may lack minutes: those that may be in the line of the
 * others (`_others`) of one. Every crowded minute has one such line, so a
 * name that was among the busiest in all of them has as many of its own. When
 * a name has more, some of those lines are missing from the log (it was
 * filtered), and none of the names is known to be whole.
 */
function incomplete(names: Names): ReadonlySet<string> {
  const minutes = names.get(OTHERS)?.crowded ?? 0;
  const isKnown = [...names.values()].every(({ crowded }) => crowded <= minutes);
  const lacking = [...names].filter(
    ([name, { crowded }]) => name !== OTHERS && (!isKnown || crowded < minutes),
  );
  return new Set(lacking.map(([name]) => name));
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

/** The longest name a row shows, in characters. */
const LONGEST_NAME = 120;

/** A name as it may go to a terminal: a log may hold anything, and a control character does things there. */
function printable(name: string): string {
  const cut = name.length > LONGEST_NAME ? `${name.slice(0, LONGEST_NAME)}...` : name;
  return cut.replaceAll(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (char) => `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`,
  );
}

const TITLES: Readonly<Record<StatsKind, string>> = {
  call: "Calls",
  collection: "Live lists",
  flush: "Live updates",
};

/** The columns between a name and its `total s`: its times, and what else tells most of its kind. */
const TIMES = ["count", "p50 ms", "p95 ms", "p99 ms", "slowest ms"];
const LAST: Readonly<Record<StatsKind, string>> = {
  call: "size p95",
  collection: "size p95",
  flush: "wait p95 ms",
};

function rowOf(name: string, { count, maxMs, totalMs, durations, waits, bytes }: Sum): string[] {
  const at = (share: number): string => number(Math.min(percentile(durations, share), maxMs));
  const last =
    waits === undefined ? bytes && size(percentile(bytes, 0.95)) : number(percentile(waits, 0.95));
  return [
    name,
    count.toLocaleString("en-US"),
    at(0.5),
    at(0.95),
    at(0.99),
    number(maxMs),
    last ?? "-",
    number(totalMs / 1000),
  ];
}

/** A table: the names to the left, the numbers to the right of their columns. */
function tableOf(kind: StatsKind, names: Names): string {
  const busiest = [...names].sort(([, a], [, b]) => b.totalMs - a.totalMs);
  const marked = incomplete(names);
  const titles = [TITLES[kind], ...TIMES, LAST[kind], "total s"];
  const rows = [
    titles,
    ...busiest.map(([name, sum]) =>
      rowOf(`${printable(name)}${marked.has(name) ? " *" : ""}`, sum),
    ),
  ];
  const widths = titles.map((_, column) =>
    Math.max(...rows.map((row) => row[column]?.length ?? 0)),
  );
  const pad = (cell: string, column: number): string =>
    column === 0 ? cell.padEnd(widths[column] ?? 0) : cell.padStart(widths[column] ?? 0);
  return rows.map((row) => `${row.map(pad).join("  ")}\n`).join("");
}

/** What a marked row means, and what helps; empty when no row is marked. */
function footnoteOf({ of, mostNames }: Sums): string {
  if (Object.values(of).every((names) => incomplete(names).size === 0)) {
    return "";
  }
  return `
* May lack minutes: a server logs a line for each of a minute's busiest names,
  and one for the rest together (${OTHERS}). A marked row has only some of its
  minutes, so its times may look better or worse than they were. A minute had
  up to ${mostNames} names here: createServer({ callStats: { top: ${mostNames} } }) logs a line
  for each.
`;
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
  const sums: Sums = {
    of: { call: new Map(), collection: new Map(), flush: new Map() },
    mostNames: 0,
  };
  const reader = createLogReader((line) => addTo(sums, line));
  try {
    for await (const piece of io.log()) {
      reader.write(piece);
    }
    reader.end();
  } catch (error) {
    io.err(`quickdraw-stats: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  const { unreadable } = reader;
  if (unreadable > 0) {
    const entries = unreadable === 1 ? "entry" : "entries";
    io.err(`quickdraw-stats: skipped ${unreadable} ${entries} it could not read\n`);
  }
  const tables = STATS_KINDS.filter((kind) => sums.of[kind].size > 0).map((kind) =>
    tableOf(kind, sums.of[kind]),
  );
  if (tables.length === 0) {
    io.err(
      `quickdraw-stats: no ${STATS_CATEGORY} entry in the log. They come from createServer({ callStats: true }) with a logger that writes its fields as JSON\n`,
    );
    return 1;
  }
  io.out(tables.join("\n") + footnoteOf(sums));
  return 0;
}
