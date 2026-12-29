// Where a call's time went (`CallRecord.stages`), through the dispatcher:
// each wait shows under the stage it happened in, a stage the call did not
// reach is 0, one it was stopped in lasted until its answer, all of them and
// `queueMs` add up to the call's duration, and a slow call's log entry names
// the longest.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineContract, query, type StandardSchemaV1 } from "../index";
import { deferred, qd, setup, task, taskDefaults } from "./__tests__/fixtures";
import { custom, type CallRecord } from "./index";

/**
 * Waits until `ms` milliseconds passed by the clock the pipeline reads: a
 * timer may fire a little early by that clock.
 */
async function pause(ms: number): Promise<void> {
  const until = performance.now() + ms;
  for (let left = ms; left > 0; left = until - performance.now()) {
    await new Promise((resolve) => {
      setTimeout(resolve, Math.ceil(left));
    });
  }
}

/** Holds the event loop for `ms` milliseconds, as a synchronous check does. */
function block(ms: number): void {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // Spin: nothing else runs meanwhile.
  }
}

/** A schema that takes what it is given, once `check` is done. */
function checkedBy(check: () => void | Promise<void>): StandardSchemaV1<number, number> {
  const validate = (value: unknown) => {
    const done = check();
    return done === undefined
      ? { value: value as number }
      : done.then(() => ({ value: value as number }));
  };
  return { "~standard": { version: 1, vendor: "test", validate } };
}

const input = { projectId: "p1" };

function stagesOf(record: CallRecord | undefined): CallRecord["stages"] {
  if (record === undefined) {
    throw new Error("the call has no record");
  }
  return record.stages;
}

function sum(stages: CallRecord["stages"]): number {
  return Object.values<number>({ ...stages }).reduce((total, ms) => total + ms, 0);
}

/** A task service whose `count` is defined by the test. */
function counting(count: Record<string, unknown>) {
  return qd.defineService(task, {
    methods: { ...taskDefaults, count: { access: "public", handler: () => 1, ...count } as never },
  });
}

describe("a call's stages", () => {
  it("show a handler that waits under handler, and add up to the call's duration", async () => {
    const { call, records } = setup([counting({ handler: () => pause(50).then(() => 1) })]);
    await call({ method: "count", input });
    const stages = stagesOf(records[0]);
    expect(stages.handler).toBeGreaterThanOrEqual(50);
    for (const stage of ["input", "access", "version", "output"] as const) {
      expect(stages[stage]).toBeGreaterThan(0);
      expect(stages[stage]).toBeLessThan(stages.handler);
    }
    expect(sum(stages)).toBeCloseTo(records[0]?.durationMs ?? 0, 6);
  });

  it("show an access rule that waits under access, and a version check that waits under version", async () => {
    const { call, records } = setup([
      counting({
        access: custom(() => pause(50).then(() => true)),
        version: () => pause(30).then(() => "v1"),
      }),
    ]);
    await call({ method: "count", input });
    const stages = stagesOf(records[0]);
    expect(stages.access).toBeGreaterThanOrEqual(50);
    expect(stages.version).toBeGreaterThanOrEqual(30);
    expect(stages.handler).toBeLessThan(stages.version);
  });

  it("count a stage's synchronous part too: a check of the input that never yields", async () => {
    const slow = defineContract("slowService", {
      methods: { echo: query({ input: checkedBy(() => block(30)), output: z.number() }) },
    });
    const service = qd.defineService(slow, {
      methods: { echo: { access: "public", handler: ({ input: given }) => given } },
    });
    const { call, records } = setup([service]);
    expect(await call({ service: "slowService", method: "echo", input: 4 })).toMatchObject({
      ok: true,
      data: 4,
    });
    const stages = stagesOf(records[0]);
    expect(stages.input).toBeGreaterThanOrEqual(30);
    expect(stages.handler).toBeLessThan(stages.input);
  });

  it("show the wait of a call that joined a run, and the output check on the call that started it", async () => {
    const shared = defineContract("sharedService", {
      methods: {
        total: query({ input: z.object({}), output: checkedBy(() => pause(60)) }),
      },
    });
    const service = qd.defineService(shared, {
      methods: {
        total: { access: "public", share: "all", handler: () => pause(40).then(() => 7) },
      },
    });
    const { call, records } = setup([service], { outputValidation: true });
    const total = () => call({ service: "sharedService", method: "total", input: {} });
    const results = await Promise.all([total(), total()]);
    expect(results.map((result) => result.ok)).toEqual([true, true]);
    const started = records.find((record) => !record.shared);
    const joined = records.find((record) => record.shared);
    expect(stagesOf(started).handler).toBeGreaterThanOrEqual(40);
    expect(stagesOf(started).output).toBeGreaterThanOrEqual(60);
    // The joined call waited for all of the run, and checked nothing itself.
    expect(stagesOf(joined).handler).toBeGreaterThanOrEqual(90);
    expect(stagesOf(joined).output).toBeLessThan(stagesOf(started).output);
  });

  it("leave the wait for a query slot to queueMs", async () => {
    const { call, records } = setup([counting({ handler: () => pause(40).then(() => 1) })], {
      limits: { maxInFlightQueries: 1 },
    });
    const count = (projectId: string) =>
      call({ method: "count", input: { projectId }, connectionId: "socket-1" });
    await Promise.all([count("p1"), count("p2")]);
    const queued = records.find((record) => record.queueMs > 0);
    expect(queued?.queueMs).toBeGreaterThan(20);
    const { durationMs = 0, queueMs = 0 } = queued ?? {};
    expect(sum(stagesOf(queued)) + queueMs).toBeCloseTo(durationMs, 6);
  });

  it("leave all of a query's time to queueMs when it was cancelled as it waited for a slot", async () => {
    const done = deferred();
    const { call, records } = setup([counting({ handler: () => done.promise.then(() => 1) })], {
      limits: { maxInFlightQueries: 1, maxQueuedQueries: 1 },
    });
    const controller = new AbortController();
    const count = (projectId: string, signal?: AbortSignal) =>
      call({ method: "count", input: { projectId }, connectionId: "socket-1", signal });
    const running = count("p1");
    const waiting = count("p2", controller.signal);
    // The queue is full: this one waited for nothing.
    await count("p3");
    await pause(40);
    controller.abort();
    await waiting;
    done.resolve();
    await running;
    const [refused, cancelled] = records;
    expect(refused).toMatchObject({ outcome: "RATE_LIMITED", queueMs: 0 });
    expect(cancelled).toMatchObject({ outcome: "CANCELLED", kind: "query" });
    expect(cancelled?.queueMs).toBeGreaterThanOrEqual(40);
    expect(cancelled?.queueMs).toBe(cancelled?.durationMs);
    for (const record of records) {
      expect(sum(stagesOf(record)) + record.queueMs).toBeCloseTo(record.durationMs, 6);
    }
  });

  it("are 0 where the call never came, and add up for every outcome", async () => {
    const { call, records } = setup([
      counting({ version: () => "v1", access: "authenticated" }),
      qd.defineService(
        defineContract("brokenService", {
          methods: { fail: query({ input: z.object({}), output: z.number() }) },
        }),
        {
          methods: {
            fail: {
              access: "public",
              handler: () => {
                throw new Error("no");
              },
            },
          },
        },
      ),
    ]);
    await call({ method: "nosuch", input });
    await call({ method: "count", input: { projectId: 4 } });
    await call({ method: "count", input, principal: null });
    await call({ method: "count", input, v: "v1" });
    await call({ service: "brokenService", method: "fail", input: {} });
    const reached = records.map((record) => [
      record.outcome,
      Object.entries<number>({ ...record.stages })
        .filter(([, ms]) => ms > 0)
        .map(([stage]) => stage),
    ]);
    expect(reached).toEqual([
      // Finding the method is part of the first.
      ["NOT_FOUND", ["input"]],
      ["VALIDATION", ["input"]],
      ["UNAUTHENTICATED", ["input", "access"]],
      ["not-modified", ["input", "access", "version"]],
      ["INTERNAL", ["input", "access", "version", "handler"]],
    ]);
    for (const record of records) {
      expect(sum(record.stages) + record.queueMs, record.outcome).toBeCloseTo(record.durationMs, 6);
    }
  });

  it("count until the answer when the time limit stops a stage, not until its work settles", async () => {
    // Far apart, so that a busy machine does not blur which is which.
    const limits = { callTimeoutMs: 200 };
    const access = setup([counting({ access: custom(() => pause(2_000).then(() => true)) })], {
      limits,
    });
    expect(await access.call({ method: "count", input })).toMatchObject({ ok: false });
    const [stopped] = access.records;
    expect(stopped?.outcome).toBe("TIMEOUT");
    expect(stagesOf(stopped).access).toBeGreaterThan(100);
    expect(stagesOf(stopped).access).toBeLessThan(1_500);
    expect(stagesOf(stopped)).toMatchObject({ version: 0, handler: 0, output: 0 });
  });

  it("hold nothing of a run that goes on to check its result once the call left it", async () => {
    // The handler answers a few promise callbacks after the call left, one more each time: in one
    // of them the check begins between the call's answer and its record.
    for (let callbacks = 0; callbacks < 12; callbacks += 1) {
      const gate = deferred<number>();
      const { call, records } = setup([counting({ share: "all", handler: () => gate.promise })]);
      const cancel = new AbortController();
      const left = call({ method: "count", input, signal: cancel.signal });
      const stayed = call({ method: "count", input });
      await pause(2);
      cancel.abort();
      for (let callback = 0; callback < callbacks; callback += 1) {
        await Promise.resolve();
      }
      gate.resolve(3);
      expect(await left).toMatchObject({ ok: false, error: { code: "CANCELLED" } });
      expect(await stayed).toMatchObject({ ok: true, data: 3 });
      const cancelled = records.find((record) => record.outcome === "CANCELLED");
      expect(cancelled?.shared).toBe(false);
      expect(Math.min(...Object.values<number>({ ...stagesOf(cancelled) }))).toBeGreaterThanOrEqual(
        0,
      );
      expect(sum(stagesOf(cancelled))).toBeCloseTo(cancelled?.durationMs ?? 0, 6);
    }
  });

  it("give the output check its own time when the time limit stops the call in it", async () => {
    const slow = defineContract("slowService", {
      methods: { get: query({ input: z.object({}), output: checkedBy(() => pause(2_000)) }) },
    });
    const service = qd.defineService(slow, {
      methods: { get: { access: "public", handler: () => 1 } },
    });
    const { call, records } = setup([service], {
      outputValidation: true,
      limits: { callTimeoutMs: 200 },
    });
    await call({ service: "slowService", method: "get", input: {} });
    const [stopped] = records;
    expect(stopped?.outcome).toBe("TIMEOUT");
    expect(stagesOf(stopped).output).toBeGreaterThan(100);
    expect(stagesOf(stopped).output).toBeLessThan(1_500);
    expect(stagesOf(stopped).handler).toBeLessThan(stagesOf(stopped).output);
  });
});

describe("a slow call's log entry", () => {
  it("names the stage the call was in longest, or its wait for a slot, and a fast call's names none", async () => {
    const service = counting({
      access: custom((_ctx, { projectId }: { projectId: string }) =>
        pause(projectId === "guarded" ? 60 : 0).then(() => true),
      ),
      handler: ({ input: { projectId } }: { input: { projectId: string } }) =>
        pause(projectId === "busy" ? 60 : 0).then(() => 1),
    });
    const { call, logger } = setup([service], { slowMs: 30, limits: { maxInFlightQueries: 1 } });
    const count = (projectId: string) =>
      call({ method: "count", input: { projectId }, connectionId: "socket-1" });
    await Promise.all([count("busy"), count("next")]);
    await count("guarded");
    const messages = logger.at("warn").map((entry) => entry.message.replaceAll(/\d+/g, "N"));
    expect(messages).toEqual([
      "taskService.count ok in N ms (handler N ms)",
      "taskService.count ok in N ms (queue N ms)",
      "taskService.count ok in N ms (access N ms)",
    ]);
    const quick = setup([counting({})], { slowMs: 60_000 });
    await quick.call({ method: "count", input });
    expect(quick.logger.entries[0]?.message).toMatch(/^taskService\.count ok in \d+ ms$/);
  });

  it("goes by the method's own slowMs: a wait within it is no news, and one beyond it is", async () => {
    const waiting = (slowMs: number, waitMs: number) => {
      const service = counting({ slowMs, handler: () => pause(waitMs).then(() => 1) });
      const records: CallRecord[] = [];
      return {
        ...setup([service], { slowMs: 10, onCall: (record) => records.push(record) }),
        records,
      };
    };
    const patient = waiting(60_000, 40);
    await patient.call({ method: "count", input });
    expect(patient.logger.entries.map(({ level, message }) => [level, message])).toEqual([
      ["debug", expect.stringMatching(/^taskService\.count ok in \d+ ms$/)],
    ]);
    // What reports every call still has it, with its whole time.
    expect(patient.records[0]?.durationMs).toBeGreaterThan(30);
    const beyond = waiting(20, 60);
    await beyond.call({ method: "count", input });
    expect(beyond.logger.at("warn").map((entry) => entry.message)).toEqual([
      expect.stringMatching(/^taskService\.count ok in \d+ ms \(handler \d+ ms\)$/),
    ]);
  });

  it("names it for a slow call that failed too", async () => {
    const service = counting({ handler: () => pause(2_000).then(() => 1) });
    const { call, logger } = setup([service], { slowMs: 0, limits: { callTimeoutMs: 200 } });
    await call({ method: "count", input });
    expect(logger.at("error")[0]?.message).toMatch(
      /^taskService\.count TIMEOUT in \d+ ms \(handler \d+ ms\)$/,
    );
  });
});
