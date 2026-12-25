// `logEntries.ts`: the statistics lines of a log, in every form a log system
// gives it. Whatever the form, the log may arrive in pieces cut anywhere, be
// cut off, or have other text around it, and it costs no line but the damaged
// one. And however long it is, no more is held than one entry.

import { describe, expect, it } from "vitest";
import { createLogReader, LONGEST_ENTRY } from "./logEntries";

type Entry = Readonly<Record<string, unknown>>;

/** A line as a JSON logger writes it. */
function lineOf(name: string, fields: Entry = {}): Entry {
  return {
    level: "info",
    message: `${name}: 3 calls in 60 s, p50 3.98 ms, p95 3.98 ms, slowest 4 ms`,
    category: "quickdraw.stats",
    kind: "call",
    name,
    seconds: 60,
    count: 3,
    p50: 3.98,
    p95: 3.98,
    max: 4,
    totalMs: 12,
    h: "77:3",
    timestamp: "2026-12-24T21:35:22.123Z",
    ...fields,
  };
}

/** What a log holds: the names of its lines, in order, and how many it could not read. */
function readAll(log: string, pieceLength = log.length) {
  const names: string[] = [];
  let held = 0;
  const reader = createLogReader(({ name }) => names.push(name));
  for (let at = 0; at < log.length; at += pieceLength) {
    reader.write(log.slice(at, at + pieceLength));
    held = Math.max(held, reader.held);
  }
  reader.end();
  return { names, unreadable: reader.unreadable, held };
}

/** A form of a log: what each entry is wrapped in, and what stands before, between and after them. */
interface Form {
  readonly entry: (line: Entry) => string;
  readonly open?: string;
  readonly between?: string;
  readonly close?: string;
}

const json = JSON.stringify;
const indented = (value: unknown, by: string): string =>
  json(value, null, 2)
    .split("\n")
    .map((text) => `${by}${text}`)
    .join("\n");
const cloudLogging = (line: Entry): object => ({
  insertId: "1x2y3z",
  jsonPayload: line,
  labels: { "compute.googleapis.com/resource_name": "api-1" },
  logName: "projects/p/logs/api",
  resource: { labels: { zone: "a" }, type: "gce_instance" },
  severity: "INFO",
});
const awsEvent = (line: Entry): object => ({
  logStreamName: "api/1",
  timestamp: 1_766_612_122_123,
  message: `${json(line)}\n`,
  eventId: "3",
});

const forms: Readonly<Record<string, Form>> = {
  "JSON lines": { entry: json, between: "\n", close: "\n" },
  "JSON lines of Windows": { entry: json, between: "\r\n", close: "\r\n" },
  "a timestamp before each line": {
    entry: (line) => `2026-12-24T21:35:22: ${json(line)}`,
    between: "\n",
  },
  "text before and after the JSON": {
    entry: (line) => `api-1  | [info] it's "on" ${json(line)} (pid 12)`,
    between: "\n",
  },
  "Cloud Logging's jsonPayload": { entry: (line) => json(cloudLogging(line)), between: "\n" },
  "pm2's message": {
    entry: (line) => json({ message: `${json(line)}\n`, type: "out", app_name: "api" }),
    between: "\n",
  },
  "Docker's log": {
    entry: (line) => json({ log: `${json(line)}\n`, stream: "stdout", time: "2026-12-24" }),
    between: "\n",
  },
  "a string in a string": {
    entry: (line) => json({ MESSAGE: json({ msg: `21:35 ${json(line)}` }) }),
    between: "\n",
  },
  "the text beside its parsed copy": {
    entry: (line) => json({ log: `${json(line)}\n`, log_processed: line, stream: "stdout" }),
    between: "\n",
  },
  "gcloud's array": {
    open: "[\n",
    entry: (line) => indented(cloudLogging(line), "  "),
    between: ",\n",
    close: "\n]\n",
  },
  "an array on one line": {
    open: "[",
    entry: (line) => json(cloudLogging(line)),
    between: ",",
    close: "]",
  },
  "aws's object": {
    open: '{\n    "events": [\n',
    entry: (line) => indented(awsEvent(line), "        "),
    between: ",\n",
    close: '\n    ],\n    "searchedLogStreams": []\n}\n',
  },
  "aws's object on one line": {
    open: '{"events":[',
    entry: (line) => json(awsEvent(line)),
    between: ",",
    close: '],"searchedLogStreams":[]}',
  },
  "indented objects": { entry: (line) => indented(line, ""), between: "\n" },
  "objects with nothing between them": { entry: json },
};

/** A log of `names` in a form, and where each entry ends. */
function logOf({ entry, open = "", between = "", close = "" }: Form, names: readonly string[]) {
  let log = open;
  const ends: number[] = [];
  for (const [index, name] of names.entries()) {
    log += `${index === 0 ? "" : between}${entry(lineOf(name))}`;
    ends.push(log.length);
  }
  return { log: log + close, ends };
}

const NAMES = ["taskService.get", "taskService.list", "chatService.post"];

describe.each(Object.entries(forms))("a log in the form of %s", (_, form) => {
  const { log, ends } = logOf(form, NAMES);

  it("gives its lines, in whatever pieces it arrives", () => {
    for (const pieceLength of [1, 2, 7, 64, 1_000, log.length]) {
      expect(readAll(log, pieceLength)).toMatchObject({ names: NAMES, unreadable: 0 });
    }
  });

  it("gives them with other text before and after it", () => {
    const before = [
      "Reading the log of api-1...",
      "{",
      "  port: 4000,",
      "  origins: [ 'https://a.example', \"b\" ]",
      "}",
      'config = { "a": [',
      `it's 5" long, and it opens a { and a [`,
      "",
    ].join("\n");
    const after = '\n]}"\nError: read ECONNRESET {\n  errno: -104,\n';
    expect(readAll(`${before}${log}${after}`)).toMatchObject({ names: NAMES, unreadable: 0 });
    expect(readAll(`${log}${after}${before}${log}`)).toMatchObject({
      names: [...NAMES, ...NAMES],
      unreadable: 0,
    });
  });

  it("loses only the line it was cut off in, and says so", () => {
    for (let end = 0; end <= log.length; end += 1) {
      const whole = ends.filter((each) => each <= end).length;
      const { names, unreadable } = readAll(log.slice(0, end));
      // Of a wrapper that was cut, the line in it may be there still.
      const found = names.length === whole + 1 ? whole + 1 : whole;
      expect(names, `cut at ${end}`).toEqual(NAMES.slice(0, found));
      const lost = log.slice(ends[whole - 1] ?? 0, end).includes("quickdraw.stats");
      expect(unreadable, `cut at ${end}`).toBe(lost && found === whole ? 1 : 0);
    }
  });

  it("holds no more than an entry of it, however long it is", () => {
    const names = Array.from({ length: 4_000 }, (_unused, index) => `taskService.get${index}`);
    const long = logOf(form, names);
    expect(long.log.length).toBeGreaterThan(4 * LONGEST_ENTRY);
    const { names: found, held, unreadable } = readAll(long.log, 65_536);
    expect(found).toEqual(names);
    expect(unreadable).toBe(0);
    expect(held).toBeLessThan(LONGEST_ENTRY);
  });
});

describe("a log with damage in it", () => {
  const good = json(lineOf("taskService.get"));
  const next = json(lineOf("taskService.list"));

  it.each([
    ["in a string", good.slice(0, good.indexOf(": 3 calls"))],
    ["after a value", good.slice(0, good.indexOf(',"count"'))],
    ["after a comma", good.slice(0, good.indexOf('"count"'))],
    ["after a colon", good.slice(0, good.indexOf('60,"count"'))],
    ["before its end", good.slice(0, -1)],
    ["after a backslash", `{"log":"{\\`],
  ])("reads the line after one that was cut off %s", (_, cut) => {
    // A write that was interrupted leaves no newline: the next line follows at once.
    for (const separator of ["\n", ""]) {
      const { names } = readAll(`${cut}${separator}${next}\n${good}\n`);
      expect(names).toEqual(["taskService.list", "taskService.get"]);
    }
  });

  it("reads the line in a wrapper that is too long, or damaged", () => {
    const filler = "x".repeat(LONGEST_ENTRY);
    for (const log of [
      `{"error":"${filler}","jsonPayload":${good}}\n`,
      `{"jsonPayload":${good},"error":"${filler}"}\n`,
      `{"jsonPayload":${good},"severity":INFO}\n`,
      `{"jsonPayload":${good} "severity":null}\n`,
      `{"jsonPayload":${good},"severity":"IN\n`,
      `{jsonPayload: ${good}\n`,
    ]) {
      expect(readAll(`${log}${next}\n`, 65_536)).toMatchObject({
        names: ["taskService.get", "taskService.list"],
        unreadable: 0,
      });
    }
  });

  it("reads an entry that is too long the same way in any pieces: not at all", () => {
    const log = `${json({ message: good, error: "x".repeat(LONGEST_ENTRY) })}\n${next}\n`;
    for (const pieceLength of [10_000, 65_536, log.length]) {
      expect(readAll(log, pieceLength)).toMatchObject({
        names: ["taskService.list"],
        unreadable: 1,
      });
    }
  });

  it("does not hold the text after a brace that opens nothing", () => {
    const text = "GET /tasks 200 in 4 ms\n".repeat(400);
    for (const start of ["Loading {\n", "retry in { ", "{\n  port: 4000,\n", "[\n"]) {
      expect(readAll(`${start}${text}`, 1_000).held).toBeLessThan(1_000);
    }
  });

  it("does not take a brace that never closes, or a hundred of them, for long", () => {
    const startedAt = performance.now();
    const log = `${'{"a":'.repeat(50_000)}\n${"{".repeat(100_000)}\n${"[{".repeat(50_000)}\n${good}\n`;
    expect(readAll(log, 65_536).names).toEqual(["taskService.get"]);
    expect(performance.now() - startedAt).toBeLessThan(5_000);
  });
});

describe("one entry of a log", () => {
  const line = lineOf("taskService.get");
  const other = lineOf("taskService.list");
  const damaged = json(line).slice(0, -40);

  it.each<[string, unknown, string[]]>([
    ["the text and its parsed copy", { log: json(line), log_processed: line }, ["taskService.get"]],
    ["the copy before the text", { parsed: line, message: json(line) }, ["taskService.get"]],
    [
      "both, deeper in it",
      { event: { original: json(line), json: line }, host: "a" },
      ["taskService.get"],
    ],
    ["three copies", { a: json(line), b: line, c: json({ d: line }) }, ["taskService.get"]],
    ["its own fields and a copy", { ...line, message: json(line) }, ["taskService.get"]],
    [
      "fields turned to strings beside the text",
      { ...line, count: "3", _raw: json(line) },
      ["taskService.get"],
    ],
    ["a damaged text beside its copy", { log: damaged, log_processed: line }, ["taskService.get"]],
    ["two lines", { a: line, b: other }, ["taskService.get", "taskService.list"]],
    // Two servers, or two minutes, may have the same numbers.
    [
      "a list with two lines that are equal",
      { events: [line, line] },
      ["taskService.get", "taskService.get"],
    ],
    [
      "two lines in one string",
      { message: `${json(line)}\n${json(line)}` },
      ["taskService.get", "taskService.get"],
    ],
  ])("gives each line once: %s", (_, entry, names) => {
    for (const log of [
      json(entry),
      json(entry, null, 2),
      json([entry]),
      json({ log: json(entry) }),
    ]) {
      expect(readAll(log)).toMatchObject({ names, unreadable: 0 });
    }
  });

  it("gives an equal line of another entry too", () => {
    const log = json(line);
    expect(readAll(`${log}\n${log}\n${log} ${log}`).names).toHaveLength(4);
  });

  it.each<[string, string, number]>([
    ["other lines", '[INFO] listening on 4000\n{"category":"quickdraw.call","ms":3}\n', 0],
    ["a line cut at its end", json(line).slice(0, -10), 1],
    ["a line cut at its start", json(line).slice(20), 1],
    ["a line cut in its first field", '{"category":"quickdraw.stats', 1],
    [
      "a line of a printer for people",
      "taskService.get { category: 'quickdraw.stats', count: 3 }",
      1,
    ],
    ["a field that is no histogram", json({ ...line, h: "77" }), 1],
    ["a histogram that was cut short", json({ ...line, count: 300, h: "77:210,78:9" }), 1],
    ["a count that is no number", json({ ...line, count: "3" }), 1],
    ["a time that is no time", json({ ...line, max: -1 }), 1],
    ["a kind of a later version", json({ ...line, kind: "job" }), 1],
    ["a text that names them", "quickdraw.stats is on", 1],
    ["a string that names them", '{"message":"quickdraw.stats is on"}', 1],
    ["a damaged text in a string", json({ log: damaged }), 1],
    ["two damaged copies", json({ log: damaged, log_processed: { ...line, h: "77" } }), 1],
    ["two damaged lines", `${damaged}\n${damaged}`, 2],
    [
      "two damaged lines in a list",
      json({ events: [{ message: damaged }, { message: damaged }] }),
      2,
    ],
    ["a name before the line", `[quickdraw.stats] ${json(line)}`, 0],
    ["a label with the category", `{"category":"x","of":"quickdraw.stats"} ${json(line)}`, 1],
  ])("counts what names them and gives no line: %s", (_, log, unreadable) => {
    expect(readAll(log).unreadable).toBe(unreadable);
    expect(readAll(`${json(other)}\n${log}\n${json(other)}`)).toMatchObject({
      unreadable,
      names: expect.arrayContaining(["taskService.list", "taskService.list"]),
    });
  });
});
