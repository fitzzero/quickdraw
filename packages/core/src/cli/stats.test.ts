// `quickdraw-stats` (src/cli/stats.ts): the lines of
// `createServer({ callStats })`, added up from a log in whatever a log
// system wraps around them. `scripts/dist-smoke.mjs` runs the built command.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureLogger } from "../server/__tests__/fixtures";
import { createCallStats } from "../server/observability/callStats";
import type { CallRecord, CollectionReadRecord } from "../server/pipeline/metrics";
import { main } from "./stats";

async function* linesOf(log: string): AsyncGenerator<string> {
  yield* log.split("\n");
}

/** Runs the command on a log, collecting what it prints. */
async function run(log: string, ...args: string[]) {
  let out = "";
  let err = "";
  const code = await main(args, {
    lines: () => linesOf(log),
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

/** What a server logs of these minutes, as a JSON logger writes it: one entry per line. */
function entriesOfMinutes(...minutes: (readonly (CallRecord | CollectionReadRecord)[])[]) {
  const logger = captureLogger();
  const stats = createCallStats({ logger, everyMs: 60_000, top: 40 });
  for (const records of minutes) {
    for (const record of records) {
      if ("collection" in record) {
        stats.collectionRead(record);
      } else {
        stats.call(record);
      }
    }
    vi.advanceTimersByTime(60_000);
  }
  stats.stop();
  return logger.entries.map(({ level, message, meta }) => ({ level, message, ...meta }));
}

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
    expect(err).toBe("quickdraw-stats: skipped 2 entries it could not read\n");
    expect(row(out, "taskService.get")[1]).toBe("1");
  });

  it("fails on a log without an entry, and says where entries come from", async () => {
    for (const log of ["", "[]", '{"level":"info","message":"API listening on 4000"}']) {
      const { code, out, err } = await run(log);
      expect(code).toBe(1);
      expect(out).toBe("");
      expect(err).toContain("createServer({ callStats: true })");
    }
  });

  it("fails on a JSON array that was cut off", async () => {
    const { code, err } = await run('[\n  {"jsonPayload": {');
    expect(code).toBe(1);
    expect(err).toMatch(/^quickdraw-stats: .*JSON/);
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
