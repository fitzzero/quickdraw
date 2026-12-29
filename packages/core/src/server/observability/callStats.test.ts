// Statistics in the log (`callStats.ts`, `createServer({ callStats })`): one
// line per method, live list and writer each minute, the busiest by total
// time, with the histogram a day's percentiles are added up from.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  alice,
  captureLogger,
  db,
  deferred,
  qd,
  task,
  taskDefaults,
  tick,
} from "../__tests__/fixtures";
import { createServer } from "../createServer";
import type { CallRecord, CollectionReadRecord, FlushRecord } from "../pipeline/metrics";
import { createWriteTracker } from "../uow/unitOfWork";
import { callStatsSettings, createCallStats, type CallStats } from "./callStats";
import { guardLogger } from "./guardLogger";
import { COARSE_MS, FINE_MS, percentile, read } from "./histogram";
import { readStatsLine } from "./statsLine";

function call(method: string, durationMs: number, fields: Partial<CallRecord> = {}): CallRecord {
  return {
    service: "taskService",
    method,
    kind: "query",
    transport: "socket",
    requestId: "req-1",
    outcome: "ok",
    durationMs,
    queueMs: 0,
    stages: { input: 0.1, access: 1, version: 0, handler: durationMs, output: 0.1 },
    bytes: 1_000,
    shared: false,
    sqlStatements: 1,
    ...fields,
  };
}

function collectionRead(fields: Partial<CollectionReadRecord> = {}): CollectionReadRecord {
  return {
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
    queueMs: 4,
    bytes: 20_000,
    itemCount: 50,
    ...fields,
  };
}

function batch(fields: Partial<FlushRecord> = {}): FlushRecord {
  return {
    requestId: "req-3",
    service: "taskService",
    method: "rename",
    rows: 1,
    waitMs: 20,
    runMs: 5,
    ...fields,
  };
}

const running: CallStats[] = [];

afterEach(() => {
  vi.restoreAllMocks();
});

function start(top = 40, logger = captureLogger()) {
  const stats = createCallStats({ logger, everyMs: 60_000, top });
  running.push(stats);
  return { stats, logger, lines: () => logger.entries.map((entry) => entry.meta ?? {}) };
}

describe("the statistics", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const stats of running.splice(0)) {
      stats.stop();
    }
    vi.useRealTimers();
  });

  it("log one line per method each minute, and start again", () => {
    const { stats, logger, lines } = start();
    for (let count = 0; count < 95; count += 1) {
      stats.call(call("get", 4));
    }
    for (let count = 0; count < 5; count += 1) {
      stats.call(call("get", 200, { queueMs: 50, bytes: 9_000 }));
    }
    stats.call(call("get", 900, { outcome: "INTERNAL" }));
    vi.advanceTimersByTime(59_000);
    expect(logger.entries).toEqual([]);
    vi.advanceTimersByTime(1_000);
    expect(logger.entries).toEqual([
      {
        level: "info",
        message: expect.stringMatching(
          /^taskService\.get: 101 calls in 60 s, p50 [\d.]+ ms, p95 [\d.]+ ms, slowest 900 ms$/,
        ),
        meta: {
          category: "quickdraw.stats",
          kind: "call",
          name: "taskService.get",
          seconds: 60,
          count: 101,
          errors: 1,
          p50: expect.any(Number),
          p95: expect.any(Number),
          max: 900,
          queueP95: expect.any(Number),
          accessP95: expect.any(Number),
          bytesP95: expect.any(Number),
          totalMs: 2_280,
          h: expect.stringMatching(/^\d+:95,\d+:5,\d+:1$/),
          hBytes: expect.stringMatching(/^\d+:96,\d+:5$/),
        },
      },
    ]);
    const [line = {}] = lines();
    expect((line.p50 as number) / 4).toBeCloseTo(1, 1);
    expect((line.p95 as number) / 200).toBeCloseTo(1, 1);
    // 96 of 101 calls waited for no slot: within the 95%.
    expect(line.queueP95).toBe(0);
    expect((line.accessP95 as number) / 1).toBeCloseTo(1, 0);
    // The next minute counts from nothing.
    stats.call(call("get", 7));
    vi.advanceTimersByTime(60_000);
    expect(lines()[1]).toMatchObject({ count: 1, errors: 0, max: 7, p50: 7, p95: 7, totalMs: 7 });
  });

  it("log nothing for a minute without calls, and nothing for a kind that had none", () => {
    const { stats, logger, lines } = start();
    vi.advanceTimersByTime(180_000);
    expect(logger.entries).toEqual([]);
    stats.flush(batch());
    vi.advanceTimersByTime(60_000);
    expect(lines().map((line) => line.kind)).toEqual(["flush"]);
  });

  it("name a live list by what was read of it, and live updates by who wrote", () => {
    const { stats, logger, lines } = start();
    stats.collectionRead(collectionRead());
    stats.collectionRead(collectionRead({ kind: "items", durationMs: 3, outcome: "TIMEOUT" }));
    stats.flush(batch());
    stats.flush(batch({ service: undefined, method: undefined }));
    vi.advanceTimersByTime(60_000);
    expect(lines().map(({ kind, name, count, errors }) => [kind, name, count, errors])).toEqual([
      ["collection", "taskService.board.sub", 1, 0],
      ["collection", "taskService.board.items", 1, 1],
      ["flush", "taskService.rename", 1, undefined],
      ["flush", "_outside", 1, undefined],
    ]);
    const [sub = {}, , rename = {}] = lines();
    expect(sub.max).toBe(30);
    expect((sub.p95 as number) / 30).toBeCloseTo(1, 1);
    expect(sub).not.toHaveProperty("accessP95");
    // A batch's time is its own; how long it waited for the ones before it is the queue.
    expect(rename).toMatchObject({ max: 5, totalMs: 5 });
    expect((rename.queueP95 as number) / 20).toBeCloseTo(1, 0);
    const waits = read(COARSE_MS, String(rename.hQueue));
    expect(waits && percentile(waits, 1)).toBeCloseTo(rename.queueP95 as number, 1);
    expect(sub).not.toHaveProperty("hQueue");
    expect(rename).not.toHaveProperty("bytesP95");
    expect(rename).not.toHaveProperty("hBytes");
    expect(logger.entries.map((entry) => entry.message.split(" in ")[0])).toEqual([
      "taskService.board.sub: 1 read",
      "taskService.board.items: 1 read",
      "taskService.rename: 1 batch",
      "_outside: 1 batch",
    ]);
  });

  it("count what a client named but the server does not have under one name", () => {
    const { stats, lines } = start();
    stats.call(call("madeUp", 1, { kind: undefined, outcome: "NOT_FOUND" }));
    stats.call(call("madeUpToo", 1, { service: "x", kind: undefined, outcome: "NOT_FOUND" }));
    stats.collectionRead(collectionRead({ collection: "x", known: false, outcome: "NOT_FOUND" }));
    vi.advanceTimersByTime(60_000);
    expect(lines().map(({ name, count, errors }) => [name, count, errors])).toEqual([
      ["_unknown", 2, 0],
      ["_unknown", 1, 0],
    ]);
  });

  it("put the writer whose batches take the time first, not the ones that waited for them", () => {
    const { stats, lines } = start(1);
    // One batch of 800 ms every 2 s, and a small one every 50 ms that waits it out.
    for (let count = 0; count < 30; count += 1) {
      stats.flush(batch({ method: "importAll", waitMs: 0.1, runMs: 800 }));
      for (let behind = 0; behind < 16; behind += 1) {
        stats.flush(batch({ method: "rename", waitMs: 800 - behind * 50, runMs: 2 }));
      }
    }
    vi.advanceTimersByTime(60_000);
    expect(lines()).toMatchObject([
      { name: "taskService.importAll", count: 30, max: 800, totalMs: 24_000 },
      { name: "_others", count: 480, max: 2, totalMs: 960 },
    ]);
    expect(lines()[1]?.queueP95).toBeGreaterThan(700);
  });

  it("log the busiest by total time, and the rest together as _others", () => {
    const { stats, lines } = start(2);
    // Many short calls are busier than one long one.
    for (let count = 0; count < 100; count += 1) {
      stats.call(call("get", 10));
    }
    stats.call(call("export", 700));
    stats.call(call("list", 300, { outcome: "TIMEOUT" }));
    stats.call(call("count", 40));
    stats.call(call("count", 50));
    vi.advanceTimersByTime(60_000);
    expect(lines()).toMatchObject([
      { name: "taskService.get", count: 100, totalMs: 1_000 },
      { name: "taskService.export", count: 1, totalMs: 700 },
      { name: "_others", count: 3, errors: 1, max: 300, totalMs: 390 },
    ]);
    const others = read(FINE_MS, String(lines()[2]?.h));
    expect(others).toBeDefined();
    expect(others && percentile(others, 0.5) / 50).toBeCloseTo(1, 1);
  });

  it("say in each line of a minute that had more names than lines how many it had", () => {
    const { stats, lines } = start(2);
    for (const method of ["get", "list", "count"]) {
      stats.call(call(method, 5));
    }
    // Another kind, with names to spare: its lines are whole.
    stats.flush(batch());
    vi.advanceTimersByTime(60_000);
    expect(lines().map(({ kind, name, names }) => [kind, name, names])).toEqual([
      ["call", "taskService.get", 3],
      ["call", "taskService.list", 3],
      ["call", "_others", 3],
      ["flush", "taskService.rename", undefined],
    ]);
    // As many names as lines: nothing is left over.
    stats.call(call("get", 5));
    stats.call(call("list", 5));
    vi.advanceTimersByTime(60_000);
    expect(lines().slice(4)).toHaveLength(2);
    for (const line of lines().slice(3)) {
      expect(line).not.toHaveProperty("names");
    }
  });

  it("count the size of a reply that has one, and none for a call from inside the server", () => {
    const { stats, lines } = start();
    for (let count = 0; count < 50; count += 1) {
      stats.call(call("get", 5, { transport: "internal", bytes: 0 }));
      stats.call(call("list", 4, { transport: "internal", bytes: 0 }));
    }
    stats.call(call("get", 5, { bytes: 2_000 }));
    stats.collectionRead(collectionRead({ bytes: 0 }));
    vi.advanceTimersByTime(60_000);
    const [get = {}, list = {}, board = {}] = lines();
    expect(get).toMatchObject({ name: "taskService.get", count: 51 });
    expect((get.bytesP95 as number) / 2_000).toBeCloseTo(1, 0);
    expect(get.hBytes).toMatch(/^\d+:1$/);
    for (const line of [list, board]) {
      expect(line).not.toHaveProperty("bytesP95");
      expect(line).not.toHaveProperty("hBytes");
    }
  });

  it("survive a logger that throws, on the timer and as they stop", () => {
    const logger = captureLogger();
    const tried: string[] = [];
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const throwing = {
      ...logger,
      info: (message: string) => {
        tried.push(message.split(":")[0] ?? "");
        throw new Error("disk full");
      },
    };
    const { stats } = start(40, guardLogger(throwing) as typeof logger);
    stats.call(call("get", 5));
    stats.call(call("list", 4));
    expect(() => vi.advanceTimersByTime(60_000)).not.toThrow();
    // Each line is tried, and the next minute's too.
    expect(tried).toEqual(["taskService.get", "taskService.list"]);
    stats.call(call("get", 5));
    expect(() => stats.stop()).not.toThrow();
    expect(tried).toHaveLength(3);
  });

  it("log what they have when they stop, and leave no timer", () => {
    const { stats, lines } = start();
    stats.call(call("get", 5));
    vi.advanceTimersByTime(12_340);
    expect(vi.getTimerCount()).toBe(1);
    stats.stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(lines()).toMatchObject([{ name: "taskService.get", seconds: 12.3, count: 1 }]);
  });

  it("write no user, input or scope", () => {
    const { stats, logger } = start();
    stats.call({ ...call("get", 5), requestId: "secret-request" });
    stats.collectionRead(collectionRead({ scope: "secret-scope" }));
    vi.advanceTimersByTime(60_000);
    expect(logger.entries).toHaveLength(2);
    expect(JSON.stringify(logger.entries)).not.toContain("secret");
  });

  it("write lines quickdraw-stats can add up", () => {
    const { stats, lines } = start();
    stats.call(call("get", 4));
    stats.call(call("get", 8));
    vi.advanceTimersByTime(60_000);
    const stored = JSON.parse(JSON.stringify(lines()[0])) as Record<string, unknown>;
    expect(readStatsLine(stored)).toMatchObject({
      kind: "call",
      name: "taskService.get",
      count: 2,
      max: 8,
      totalMs: 12,
    });
    for (const broken of [{ h: "no" }, { h: undefined }, { kind: "x" }, { count: "2" }]) {
      expect(readStatsLine({ ...stored, ...broken })).toBeUndefined();
    }
  });
});

describe("createServer({ callStats })", () => {
  const service = qd.defineService(task, { methods: taskDefaults });
  /** What the statistics logged: kind, name and count of each line. */
  const logged = (logger: ReturnType<typeof captureLogger>) =>
    logger
      .at("info")
      .filter((entry) => entry.meta?.category === "quickdraw.stats")
      .map(({ meta }) => [meta?.kind, meta?.name, meta?.count])
      .sort();

  it("logs the calls of a server when it closes, beside the app's own onCall", async () => {
    const logger = captureLogger();
    const seen: string[] = [];
    const server = createServer({
      services: [service],
      db,
      http: false,
      logger,
      callStats: true,
      onCall: (record) => {
        seen.push(record.method);
        throw new Error("the app's hook failed");
      },
    });
    const caller = server.dispatcher.caller(alice);
    await caller.taskService.get({ id: "t1" });
    await caller.taskService.get({ id: "t2" });
    await caller.taskService.rename({ id: "t1", title: "x" });
    expect(logged(logger)).toEqual([]);
    await server.close();
    await server.close();
    expect(seen).toEqual(["get", "get", "rename"]);
    expect(logged(logger)).toEqual([
      ["call", "taskService.get", 2],
      ["call", "taskService.rename", 1],
    ]);
  });

  it("counts what an onFlush of the app writes, which the hook itself is not told of", async () => {
    const logger = captureLogger();
    const tracker = createWriteTracker({ development: false });
    const write = (id: string): void =>
      tracker.record([{ model: "task", id, op: "update", fields: ["title"] }]);
    const heard: string[] = [];
    const server = createServer({
      services: [
        qd.defineService(task, {
          methods: {
            ...taskDefaults,
            rename: {
              ...taskDefaults.rename,
              handler: ({ input }) => {
                write(input.id);
                return taskDefaults.rename.handler();
              },
            },
          },
        }),
      ],
      db,
      http: false,
      logger,
      callStats: true,
      unitOfWork: tracker.unitOfWork,
      onFlush: (record) => {
        heard.push(record.service ?? "none");
        if (heard.length < 30) {
          write("log");
        }
      },
    });
    const caller = server.dispatcher.caller(alice);
    await caller.taskService.rename({ id: "t1", title: "x" });
    await tick(5);
    await caller.taskService.rename({ id: "t2", title: "x" });
    await tick(5);
    await server.close();
    expect(heard).toEqual(["taskService", "taskService"]);
    expect(logged(logger)).toEqual([
      ["call", "taskService.rename", 2],
      ["flush", "_outside", 2],
      ["flush", "taskService.rename", 2],
    ]);
  });

  it("closes with a logger that throws", async () => {
    const logger = captureLogger();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const info = vi.fn(() => {
      throw new Error("disk full");
    });
    const server = createServer({
      services: [service],
      db,
      http: false,
      logger: { ...logger, info },
      callStats: true,
    });
    await server.dispatcher.caller(alice).taskService.get({ id: "t1" });
    await expect(server.close()).resolves.toBeUndefined();
    expect(info).toHaveBeenCalledOnce();
  });

  it("counts a call that ends while the server closes", async () => {
    const logger = captureLogger();
    const started = deferred();
    const answer = deferred<number>();
    const slow = qd.defineService(task, {
      methods: {
        ...taskDefaults,
        count: {
          access: "public",
          handler: () => {
            started.resolve();
            return answer.promise;
          },
        },
      },
    });
    const server = createServer({ services: [slow], db, http: false, logger, callStats: true });
    const counted = server.dispatcher.caller(alice).taskService.count({ projectId: "p1" });
    await started.promise;
    const closed = server.close();
    await tick(20);
    answer.resolve(1);
    await counted;
    await closed;
    expect(logged(logger)).toEqual([["call", "taskService.count", 1]]);
  });

  it("is off unless asked, and refuses options that make no sense before anything starts", () => {
    expect(callStatsSettings(undefined)).toBeUndefined();
    expect(callStatsSettings(false)).toBeUndefined();
    expect(callStatsSettings(true)).toEqual({ everyMs: 60_000, top: 40 });
    expect(callStatsSettings({ top: 5 })).toEqual({ everyMs: 60_000, top: 5 });
    const serverWith = (callStats: unknown) => () =>
      createServer({ services: [service], db, http: false, callStats: callStats as never });
    expect(serverWith({ everyMs: 500 })).toThrow(
      "createServer: callStats.everyMs must be a whole number of milliseconds, at least 1000",
    );
    expect(serverWith({ top: 0 })).toThrow("createServer: callStats.top must be a whole number");
    expect(serverWith("yes")).toThrow("createServer: callStats must be true, false or its options");
  });

  it("leaves a hook that is no function to the dispatcher, which refuses it", () => {
    expect(() =>
      createServer({
        services: [service],
        db,
        http: false,
        callStats: true,
        onCollectionRead: "yes" as never,
      }),
    ).toThrow("createDispatcher: onCollectionRead must be a function");
  });
});
