// Where a call's time went (`CallRecord.stages`), through the dispatcher:
// each wait shows under the stage it happened in, a stage the call did not
// reach is 0, one it was stopped in lasted until its answer, and a slow
// call's log entry names the longest.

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

  it("are 0 where the call never came", async () => {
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
      ["NOT_FOUND", []],
      ["VALIDATION", ["input"]],
      ["UNAUTHENTICATED", ["input", "access"]],
      ["not-modified", ["input", "access", "version"]],
      ["INTERNAL", ["input", "access", "version", "handler"]],
    ]);
  });

  it("count until the answer when the time limit stops a stage, not until its work settles", async () => {
    const limits = { callTimeoutMs: 40 };
    const access = setup([counting({ access: custom(() => pause(400).then(() => true)) })], {
      limits,
    });
    expect(await access.call({ method: "count", input })).toMatchObject({ ok: false });
    const [stopped] = access.records;
    expect(stopped?.outcome).toBe("TIMEOUT");
    // The limit's timer may fire a millisecond early by this clock.
    expect(stagesOf(stopped).access).toBeGreaterThan(30);
    expect(stagesOf(stopped).access).toBeLessThan(300);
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
      methods: { get: query({ input: z.object({}), output: checkedBy(() => pause(400)) }) },
    });
    const service = qd.defineService(slow, {
      methods: { get: { access: "public", handler: () => 1 } },
    });
    const { call, records } = setup([service], {
      outputValidation: true,
      limits: { callTimeoutMs: 40 },
    });
    await call({ service: "slowService", method: "get", input: {} });
    const [stopped] = records;
    expect(stopped?.outcome).toBe("TIMEOUT");
    expect(stagesOf(stopped).output).toBeGreaterThan(20);
    expect(stagesOf(stopped).output).toBeLessThan(300);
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

  it("names it for a slow call that failed, and says nothing for one that reached no stage", async () => {
    const service = counting({ handler: () => pause(400).then(() => 1) });
    const { call, logger } = setup([service], { slowMs: 0, limits: { callTimeoutMs: 40 } });
    await call({ method: "count", input });
    await call({ method: "nosuch", input });
    expect(logger.at("error")[0]?.message).toMatch(
      /^taskService\.count TIMEOUT in \d+ ms \(handler \d+ ms\)$/,
    );
    expect(logger.at("warn")[0]?.message).toMatch(/^taskService\.nosuch NOT_FOUND in \d+ ms$/);
  });
});
