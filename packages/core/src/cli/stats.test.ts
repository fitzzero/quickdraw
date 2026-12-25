// `quickdraw-stats` (src/cli/stats.ts): the lines of
// `createServer({ callStats })`, added up from a log, as tables. How they are
// found in a log is `logEntries.test.ts`'s. `scripts/dist-smoke.mjs` runs the
// built command.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureLogger } from "../server/__tests__/fixtures";
import { createCallStats } from "../server/observability/callStats";
import type { CallRecord, CollectionReadRecord, FlushRecord } from "../server/pipeline/metrics";
import { main } from "./stats";

/** A log as stdin hands it over: in pieces cut anywhere. */
async function* piecesOf(log: string): AsyncGenerator<string> {
  for (let at = 0; at < log.length; at += 1_000) {
    yield log.slice(at, at + 1_000);
  }
}

/** Runs the command on a log, collecting what it prints. */
async function run(log: string, ...args: string[]) {
  let out = "";
  let err = "";
  const code = await main(args, {
    log: () => piecesOf(log),
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
  });
  return { code, out, err };
}

/** The cells of a table's row, by its first column. */
function row(out: string, name: string): readonly string[] {
  const line = out.split("\n").find((text) => text.startsWith(`${name} `));
  return line === undefined ? [] : line.trim().split(/ {2,}/);
}

function call(method: string, durationMs: number, bytes = 1_000): CallRecord {
  return {
    service: "taskService",
    method,
    kind: "query",
    transport: "socket",
    requestId: "req-1",
    outcome: "ok",
    durationMs,
    queueMs: 0,
    stages: { input: 0, access: 0, version: 0, handler: durationMs, output: 0 },
    bytes,
    shared: false,
    sqlStatements: 1,
  };
}

const boardRead: CollectionReadRecord = {
  requestId: "req-2",
  service: "taskService",
  collection: "board",
  scope: "project-1",
  kind: "sub",
  cursor: false,
  known: true,
  resumed: false,
  outcome: "ok",
  durationMs: 30,
  queueMs: 0,
  bytes: 1_630_000,
  itemCount: 50,
};

function batch(method: string, waitMs: number, runMs: number): FlushRecord {
  return { requestId: "req-3", service: "taskService", method, rows: 1, waitMs, runMs };
}

type Records = readonly (CallRecord | CollectionReadRecord | FlushRecord)[];

/** What a server that logs `top` lines a kind logs of these minutes, as a JSON logger writes it: one entry per line. */
function entriesWith(top: number, ...minutes: Records[]) {
  const logger = captureLogger();
  const stats = createCallStats({ logger, everyMs: 60_000, top });
  for (const records of minutes) {
    for (const record of records) {
      if ("collection" in record) {
        stats.collectionRead(record);
      } else if ("rows" in record) {
        stats.flush(record);
      } else {
        stats.call(record);
      }
    }
    vi.advanceTimersByTime(60_000);
  }
  stats.stop();
  return logger.entries.map(({ level, message, meta }) => ({ level, message, ...meta }));
}

const entriesOfMinutes = (...minutes: Records[]) => entriesWith(40, ...minutes);

const jsonLines = (entries: readonly unknown[]): string =>
  entries.map((entry) => JSON.stringify(entry)).join("\n");

describe("quickdraw-stats", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("adds up the minutes of each name, the busiest first", async () => {
    const log = jsonLines(
      entriesOfMinutes(
        [
          ...Array.from({ length: 90 }, () => call("get", 4)),
          ...Array.from({ length: 10 }, () => call("get", 20)),
          call("search", 1_250, 300),
        ],
        [...Array.from({ length: 900 }, () => call("get", 4)), call("get", 640), boardRead],
      ),
    );
    const { code, out, err } = await run(log);
    expect(err).toBe("");
    expect(code).toBe(0);
    expect(out).toMatchInlineSnapshot(`
      "Calls               count  p50 ms  p95 ms  p99 ms  slowest ms  size p95  total s
      taskService.get     1,001    3.98    3.98    19.9         640   1.05 KB      4.8
      taskService.search      1   1,250   1,250   1,250       1,250     292 B     1.25

      Live lists             count  p50 ms  p95 ms  p99 ms  slowest ms  size p95  total s
      taskService.board.sub      1    29.4    29.4    29.4          30   1.54 MB     0.03
      "
    `);
  });

  it("prints the percentiles of all calls together, within 5% of the exact ones", async () => {
    // Two minutes that are nothing alike: no average of their percentiles is right.
    const quiet = Array.from({ length: 200 }, (_, index) => 2 + index / 100);
    const busy = Array.from({ length: 4_000 }, (_, index) => 30 + index / 10);
    const log = jsonLines(
      entriesOfMinutes(
        quiet.map((ms) => call("get", ms)),
        busy.map((ms) => call("get", ms)),
      ),
    );
    const exact = [...quiet, ...busy];
    const at = (share: number): number => exact[Math.ceil(share * exact.length) - 1] ?? 0;
    const [, count, p50, p95, p99] = row((await run(log)).out, "taskService.get");
    expect(count).toBe("4,200");
    for (const [printed, share] of [
      [p50, 0.5],
      [p95, 0.95],
      [p99, 0.99],
    ] as const) {
      expect(Math.abs(Number(printed) / at(share) - 1)).toBeLessThan(0.05);
    }
  });

  it("puts the writer whose batches take the time first, and shows the waits for them apart", async () => {
    // One batch of 800 ms every 2 s, and one of 2 ms every 50 ms, which waits for it when it must.
    const minute = Array.from({ length: 30 }, () => [
      batch("importAll", 0.5, 800),
      ...Array.from({ length: 40 }, (_, index) =>
        batch("rename", Math.max(0, 800 - index * 50), 2),
      ),
    ]).flat();
    const { out } = await run(jsonLines(entriesOfMinutes(minute, minute)));
    expect(out).toMatchInlineSnapshot(`
      "Live updates           count  p50 ms  p95 ms  p99 ms  slowest ms  wait p95 ms  total s
      taskService.importAll     60     800     800     800         800        0.471       48
      taskService.rename     2,400       2       2       2           2          692      4.8
      "
    `);
  });

  it("shows no size for a method whose replies have none, and the size of those that do", async () => {
    const { out } = await run(
      jsonLines(
        entriesOfMinutes([
          ...Array.from({ length: 50 }, () => call("get", 4, 0)),
          call("get", 4, 1_000),
          call("list", 4, 0),
        ]),
      ),
    );
    expect(row(out, "taskService.get")[6]).toBe("1.05 KB");
    expect(row(out, "taskService.list")[6]).toBe("-");
  });

  describe("marks a name that may lack minutes", () => {
    // 60 methods, of which `get` is among the busiest only when something held it up.
    const others = Array.from({ length: 59 }, (_, index) => call(`other${index}`, 1_000 + index));
    const quiet = [...others, ...Array.from({ length: 600 }, () => call("get", 1))];
    const heldUp = [...others, ...Array.from({ length: 600 }, () => call("get", 390))];
    const day = [heldUp, ...Array.from({ length: 11 }, () => quiet)];
    const footnote = `
* May lack minutes: a server logs a line for each of a minute's busiest names,
  and one for the rest together (_others). A marked row has only some of its
  minutes, so its times may look better or worse than they were. A minute had
  up to 60 names here: createServer({ callStats: { top: 60 } }) logs a line
  for each.
`;

    it("when a minute had more names than lines, and says what helps", async () => {
      const { out } = await run(jsonLines(entriesOfMinutes(...day)));
      const [name, count, p50] = row(out, "taskService.get");
      expect([name, count]).toEqual(["taskService.get *", "600"]);
      expect(Number(p50)).toBeGreaterThan(380);
      // It was among the busiest in every minute: all of it is here.
      expect(row(out, "taskService.other58").slice(0, 2)).toEqual(["taskService.other58", "12"]);
      expect(row(out, "_others")[0]).toBe("_others");
      expect(out.endsWith(footnote)).toBe(true);
    });

    it("and none when every name had a line, as it advises", async () => {
      const { out } = await run(jsonLines(entriesWith(60, ...day)));
      expect(row(out, "taskService.get").slice(0, 3)).toEqual(["taskService.get", "7,200", "1.02"]);
      expect(out).not.toContain("*");
      expect(out).not.toContain("_others");
    });

    it("in each kind for itself, and over several servers", async () => {
      const batches = [batch("rename", 0, 2), batch("importAll", 0, 9)];
      const one = entriesWith(1, [call("get", 9), call("list", 1), batches[0] as FlushRecord]);
      const two = entriesWith(1, [call("list", 9), ...batches]);
      const { out } = await run(jsonLines([...one, ...two]));
      const marked = out.split("\n").flatMap((text) => /^(\S+) \*/.exec(text)?.[1] ?? []);
      // `get` and `importAll` had a line in the one minute of their kind that had more names.
      expect(marked).toEqual(["taskService.list", "taskService.rename"]);
      expect(out).toContain("callStats: { top: 2 }");
    });

    it("every name, when the lines of the others were filtered out of the log", async () => {
      const lines = jsonLines(entriesOfMinutes(...day)).split("\n");
      const { out } = await run(lines.filter((line) => /other5|get/.test(line)).join("\n"));
      const names = out.split("\n").filter((text) => text.startsWith("taskService."));
      expect(names).toHaveLength(10);
      for (const text of names) {
        expect(text).toMatch(/^taskService\.\w+ \*/);
      }
    });
  });

  it("prints no control character of a name, and no more of a long one than a row can show", async () => {
    const [entry = {}] = entriesOfMinutes([call("get", 4)]);
    const names = ["\u001b[2J\u001b]0;title\u0007", "a\r\nb\u0085", "\u202eevil\u2066", "\u2028"];
    const { out } = await run(
      jsonLines([...names, "x".repeat(5_000)].map((name) => ({ ...entry, name }))),
    );
    expect(out.replaceAll("\n", "")).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}]/u);
    expect(out).toContain("\\u{1b}[2J\\u{1b}]0;title\\u{7} ");
    expect(out).toContain("a\\u{d}\\u{a}b\\u{85} ");
    expect(out).toContain(`${"x".repeat(120)}... `);
    expect(Math.max(...out.split("\n").map((text) => text.length))).toBeLessThan(200);
  });

  describe("finds the entries in what a log system wraps around them", () => {
    const wrappers: Readonly<Record<string, (entry: object) => string>> = {
      "Cloud Logging's jsonPayload": (entry) =>
        JSON.stringify({ insertId: "1", jsonPayload: entry, severity: "INFO" }),
      "pm2's JSON log": (entry) =>
        JSON.stringify({ message: `${JSON.stringify(entry)}\n`, type: "out", app_name: "api" }),
      "Docker's JSON log": (entry) =>
        JSON.stringify({ log: `${JSON.stringify(entry)}\n`, stream: "stdout" }),
      "a string in a string": (entry) =>
        JSON.stringify({ MESSAGE: JSON.stringify({ msg: JSON.stringify(entry) }) }),
      "pm2's timestamp": (entry) => `2026-12-24T21:35:22: ${JSON.stringify(entry)}`,
      "a level and the message": (entry) =>
        `21:35:22 [info]: taskService.get: 1 call ${JSON.stringify(entry)}`,
      "labels in braces": (entry) => `{app="api"} {pod="api-1"} ${JSON.stringify(entry)}`,
    };

    it.each(Object.entries(wrappers))("%s", async (_, wrap) => {
      const entries = entriesOfMinutes([call("get", 4)], [call("get", 4), call("list", 9)]);
      const bare = await run(jsonLines(entries));
      expect(row(bare.out, "taskService.get")[1]).toBe("2");
      expect(row(bare.out, "taskService.list")[1]).toBe("1");
      expect(await run(entries.map(wrap).join("\n"))).toEqual(bare);
    });

    it("one JSON array, as gcloud prints it", async () => {
      const entries = entriesOfMinutes([call("get", 4)], [call("get", 4)]);
      const array = entries.map((jsonPayload) => ({ insertId: "1", jsonPayload }));
      for (const log of [JSON.stringify(array, null, 2), JSON.stringify(array)]) {
        const { code, out } = await run(`\n${log}\n`);
        expect(code).toBe(0);
        expect(row(out, "taskService.get")[1]).toBe("2");
      }
    });

    it("one JSON object with the entries in a list, as aws prints it", async () => {
      const entries = entriesOfMinutes([call("get", 4)], [call("get", 4)]);
      const events = entries.map((entry) => ({ message: JSON.stringify(entry), timestamp: 1 }));
      const { code, out } = await run(JSON.stringify({ events }, null, 4));
      expect(code).toBe(0);
      expect(row(out, "taskService.get")[1]).toBe("2");
    });
  });

  it("ignores every other line, and says how many entries it could not read", async () => {
    const [entry = {}] = entriesOfMinutes([call("get", 4)]);
    const log = [
      "[INFO] API listening on 4000",
      "",
      '{"level":"warn","message":"Slow call: taskService.get took 300 ms (handler 290 ms)"}',
      "quickdraw.stats is on",
      '{"note":"quickdraw.stats"',
      JSON.stringify({ ...entry, h: "not a histogram" }),
      JSON.stringify({ ...entry, name: undefined }),
      JSON.stringify(entry),
    ].join("\n");
    const { code, out, err } = await run(log);
    expect(code).toBe(0);
    // Two that are damaged, and two lines that only name them.
    expect(err).toBe("quickdraw-stats: skipped 4 entries it could not read\n");
    expect(row(out, "taskService.get")[1]).toBe("1");
    const { err: one } = await run(`${JSON.stringify(entry).slice(0, -5)}\n`);
    expect(one).toContain("quickdraw-stats: skipped 1 entry it could not read\n");
  });

  it("fails on a log without an entry, and says where entries come from", async () => {
    for (const log of ["", "[]", '{"level":"info","message":"API listening on 4000"}']) {
      const { code, out, err } = await run(log);
      expect(code).toBe(1);
      expect(out).toBe("");
      expect(err).toContain("createServer({ callStats: true })");
    }
  });

  it("adds up what is left of a JSON array that was cut off, and says what it lost", async () => {
    const entries = entriesOfMinutes([call("get", 4)], [call("get", 4)], [call("get", 4)]);
    const array = JSON.stringify(
      entries.map((jsonPayload) => ({ insertId: "1", jsonPayload })),
      null,
      2,
    );
    const { code, out, err } = await run(array.slice(0, -100));
    expect(code).toBe(0);
    expect(row(out, "taskService.get")[1]).toBe("2");
    expect(err).toBe("quickdraw-stats: skipped 1 entry it could not read\n");
    // Nothing of it is one: the usual answer to a log without an entry.
    expect((await run('[\n  {"jsonPayload": {')).code).toBe(1);
  });

  it("fails when the log cannot be read, and prints no table of its beginning", async () => {
    let err = "";
    const code = await main([], {
      log: async function* () {
        yield `${jsonLines(entriesOfMinutes([call("get", 4)]))}\n`;
        throw new Error("EIO: i/o error, read");
      },
      out: () => {
        throw new Error("printed a table");
      },
      err: (text) => {
        err += text;
      },
    });
    expect(code).toBe(1);
    expect(err).toBe("quickdraw-stats: EIO: i/o error, read\n");
  });

  it("prints its usage, and refuses arguments it does not know", async () => {
    const help = await run("", "--help");
    expect(help.code).toBe(0);
    expect(help.out).toContain("Usage: quickdraw-stats < api.log");
    const unknown = await run("", "api.log");
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain('unknown argument "api.log"');
    expect(unknown.err).toContain("Usage: quickdraw-stats < api.log");
  });
});
