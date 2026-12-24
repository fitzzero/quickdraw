// The record of each batch of live updates (`onFlush`), through the
// dispatcher: batches leave one at a time, so a slow one shows as its own
// `runMs` and as the `waitMs` of the ones behind it, and a slow batch is
// logged.

import { describe, expect, it } from "vitest";
import { deferred, qd, setup, task, taskDefaults, taskRow, tick } from "./__tests__/fixtures";
import type { FlushRecord, FlushSink, PipelineOptions } from "./index";
import { createWriteTracker } from "./uow/unitOfWork";

/** Waits until `ms` milliseconds passed by the clock the flush reads; a timer may fire early by it. */
async function pause(ms: number): Promise<void> {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    await tick(5);
  }
}

/** A dispatcher whose `rename` writes the task's title, twice, and whose batches go to `flush`. */
function writing(flush: FlushSink["flush"], options: PipelineOptions = {}) {
  const tracker = createWriteTracker({ development: false });
  const write = (id: string, ...fields: string[]): void => {
    tracker.record(fields.map((field) => ({ model: "task", id, op: "update", fields: [field] })));
  };
  const service = qd.defineService(task, {
    methods: {
      ...taskDefaults,
      rename: {
        access: "authenticated",
        rowless: true,
        handler: ({ input }) => {
          write(input.id, "title", "updatedAt");
          return taskRow(input);
        },
      },
    },
  });
  const flushes: FlushRecord[] = [];
  const app = setup([service], {
    unitOfWork: tracker.unitOfWork,
    flushSink: { flush },
    onFlush: (record) => flushes.push(record),
    ...options,
  });
  const rename = (id: string, requestId = id) =>
    app.call({ method: "rename", input: { id, title: "x" }, requestId });
  return { ...app, flushes, write, rename };
}

describe("onFlush", () => {
  it("tells each batch's rows, its wait for the batches before it, and its own time", async () => {
    const both = deferred();
    let arrived = 0;
    const { rename, flushes } = writing(async () => {
      arrived += 1;
      if (arrived === 1) {
        await both.promise;
        await pause(60);
      }
    });
    const calls = [rename("t1", "req-1"), rename("t2", "req-2")];
    await tick();
    both.resolve();
    await Promise.all(calls);
    const [first, second] = flushes;
    expect(first).toEqual({
      requestId: "req-1",
      service: "taskService",
      method: "rename",
      // One row: its two writes merged.
      rows: 1,
      waitMs: expect.any(Number),
      runMs: expect.any(Number),
    });
    expect(first?.runMs).toBeGreaterThanOrEqual(60);
    expect(first?.waitMs).toBeLessThan(first?.runMs ?? 0);
    expect(second?.requestId).toBe("req-2");
    // The second waited out the first, and then had nothing to do.
    expect(second?.waitMs).toBeGreaterThanOrEqual(60);
    expect(second?.runMs).toBeLessThan(second?.waitMs ?? 0);
  });

  it("says that a batch started inside another waited for nothing", async () => {
    let inner: Promise<unknown> | undefined;
    const app = writing(async () => {
      if (inner === undefined) {
        inner = app.dispatcher.run(() => {
          app.write("t2", "title");
        });
        await inner;
        await pause(20);
      }
    });
    await app.rename("t1");
    expect(app.flushes.map(({ service, rows, waitMs }) => [service, rows, waitMs])).toEqual([
      [undefined, 1, 0],
      ["taskService", 1, expect.any(Number)],
    ]);
  });

  it("names no service or method for a write outside any call: a run's, or one of its own", async () => {
    const { dispatcher, flushes, write } = writing(() => Promise.resolve());
    await dispatcher.run(() => {
      write("t1", "title");
      write("t2", "title");
    });
    write("t3", "title");
    await tick();
    expect(flushes).toMatchObject([
      { service: undefined, method: undefined, rows: 2 },
      { service: undefined, method: undefined, rows: 1 },
    ]);
  });

  it("is not called for a call that wrote nothing", async () => {
    const { call, flushes } = writing(() => Promise.resolve());
    await call({ method: "get", input: { id: "t1" } });
    expect(flushes).toEqual([]);
  });

  it("is told of a batch that failed too, and what it throws is logged and stops nothing", async () => {
    const seen: string[] = [];
    const { rename, logger } = writing(() => Promise.reject(new Error("socket gone")), {
      onFlush: ({ requestId }) => {
        seen.push(requestId);
        throw new Error("metrics down");
      },
    });
    await rename("t1", "req-1");
    await rename("t2", "req-2");
    expect(seen).toEqual(["req-1", "req-2"]);
    const threw = logger.at("error").filter((entry) => entry.message.startsWith("onFlush"));
    expect(threw).toMatchObject([
      {
        message: "onFlush threw; the live updates were not affected",
        meta: { category: "quickdraw.flush", error: { message: "metrics down" } },
      },
      { message: "onFlush threw; the live updates were not affected" },
    ]);
  });
});

describe("a slow batch of live updates", () => {
  const warnings = ({ logger }: Pick<ReturnType<typeof setup>, "logger">) =>
    logger
      .at("warn")
      .filter((entry) => entry.meta?.category === "quickdraw.flush")
      .map((entry) => [entry.message.replaceAll(/\d+ ms/g, "N ms"), entry.meta]);

  it("logs one warning with its service, method and rows, its wait included, without onFlush too", async () => {
    const begun = deferred();
    let batches = 0;
    const app = writing(
      async () => {
        batches += 1;
        begun.resolve();
        await pause(batches === 1 ? 60 : 0);
      },
      { slowMs: 40, onFlush: undefined },
    );
    const slow = app.rename("t1", "req-1");
    await begun.promise;
    await app.dispatcher.run(() => {
      app.write("t2", "title");
      app.write("t3", "title");
    });
    await slow;
    const times = { waitMs: expect.any(Number), runMs: expect.any(Number) };
    expect(warnings(app)).toEqual([
      [
        "The live updates of taskService.rename took N ms: N ms behind other batches, then N ms for 1 row",
        {
          category: "quickdraw.flush",
          requestId: "req-1",
          service: "taskService",
          method: "rename",
          rows: 1,
          ...times,
        },
      ],
      [
        "The live updates of a write outside any call took N ms: N ms behind other batches, then N ms for 2 rows",
        expect.objectContaining({ service: undefined, method: undefined, rows: 2, ...times }),
      ],
    ]);
  });

  it("is quiet about a batch within slowMs", async () => {
    const app = writing(() => Promise.resolve(), { slowMs: 60_000 });
    await app.rename("t1");
    expect(warnings(app)).toEqual([]);
  });
});
