// The record of each batch of live updates (`onFlush`), through the
// dispatcher: batches leave one at a time, so a slow one shows as its own
// `runMs` and as the `waitMs` of the ones behind it, and a slow batch is
// logged, once. A hook that writes to the database itself is not told of
// what it wrote, which leaves in its turn.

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

describe("an onFlush that writes to the database", () => {
  type App = ReturnType<typeof writing>;

  /** A dispatcher whose hook writes the row `log-<request id>` by `log`, and what then left, in order. */
  function logged(log: (app: App, id: string) => unknown, options: PipelineOptions = {}) {
    const heard: string[] = [];
    const left: string[] = [];
    const app: App = writing(
      async (writes) => {
        await pause(2);
        left.push(...writes.map((write) => write.id));
      },
      {
        onFlush: ({ requestId }) => {
          heard.push(requestId);
          // Hearing of its own writes, it would go on for good.
          if (heard.length < 30) {
            log(app, `log-${requestId}`);
          }
        },
        ...options,
      },
    );
    return { app, heard, left };
  }

  const ways: Readonly<Record<string, (app: App, id: string) => unknown>> = {
    "in a run of its own": (app, id) => app.dispatcher.run(() => app.write(id, "title")),
    "outside any run": (app, id) => app.write(id, "title"),
    "once it waited for something": async (app, id) => {
      await tick(5);
      await app.dispatcher.run(async () => {
        await tick(1);
        app.write(id, "title");
      });
    },
    "through a method": (app, id) => app.rename(id),
  };

  it.each(Object.entries(ways))("writes one row a batch, %s, and no more", async (_, log) => {
    const { app, heard, left } = logged(log);
    await Promise.all([app.rename("t1"), app.rename("t2"), app.rename("t3")]);
    await app.dispatcher.run(() => app.write("t4", "title"));
    await expect.poll(() => left.length).toBe(8);
    await pause(60);
    expect(heard).toHaveLength(4);
    expect(heard.slice(0, 3)).toEqual(["t1", "t2", "t3"]);
    expect(left.filter((id) => !id.startsWith("log-"))).toEqual(["t1", "t2", "t3", "t4"]);
    expect(left.filter((id) => id.startsWith("log-")).sort()).toEqual(
      heard.map((id) => `log-${id}`).sort(),
    );
  });

  it("waits its turn: its batch leaves after the ones that were waiting already", async () => {
    const running: string[] = [];
    const revs: number[] = [];
    let together = 0;
    const app: App = writing(
      async (writes, { rev }) => {
        running.push(...writes.map((write) => write.id));
        together = Math.max(together, running.length);
        await pause(5);
        revs.push(rev);
        running.length = 0;
      },
      {
        onFlush: ({ requestId }) => {
          void app.dispatcher.run(() => app.write(`log-${requestId}`, "title"));
        },
      },
    );
    await Promise.all([app.rename("t1"), app.rename("t2"), app.rename("t3")]);
    await expect.poll(() => revs.length).toBe(6);
    expect(revs).toEqual([...revs].sort((a, b) => a - b));
    expect(together).toBe(1);
  });

  it("hears of a batch that holds a write of the app beside its own", async () => {
    const wrote = deferred();
    const heard: number[] = [];
    const app: App = writing(() => Promise.resolve(), {
      onFlush: ({ rows }) => {
        heard.push(rows);
        if (heard.length < 30) {
          app.write(`log-${heard.length}`, "title");
        }
        wrote.resolve();
      },
    });
    // Both are written outside any run, in one tick: the hook's first, and one batch takes them.
    const beside = wrote.promise.then(() => app.write("t2", "title"));
    await app.rename("t1");
    await beside;
    await pause(30);
    expect(heard).toEqual([1, 2]);
  });

  it("may return its write, which is awaited for its failure alone", async () => {
    const left: string[] = [];
    const app: App = writing(
      (writes) => {
        left.push(...writes.map((write) => write.id));
        return Promise.resolve();
      },
      {
        // A database client's promise runs its query once somebody waits for it.
        onFlush: ({ requestId }) => ({
          then: (_done: unknown, failed: (error: unknown) => void) => {
            app.write(`log-${requestId}`, "title");
            failed(new Error("database gone"));
          },
        }),
      },
    );
    await app.rename("t1");
    await expect.poll(() => left).toEqual(["t1", "log-t1"]);
    expect(app.logger.at("error")).toMatchObject([
      {
        message: "onFlush threw; the live updates were not affected",
        meta: { category: "quickdraw.flush", error: { message: "database gone" } },
      },
    ]);
  });

  it("is warned about its own slow batch like anyone", async () => {
    const app: App = writing((writes) => pause(writes[0]?.id === "log" ? 250 : 0), {
      slowMs: 150,
      onFlush: () => {
        app.write("log", "title");
      },
    });
    await app.rename("t1");
    await expect.poll(() => app.logger.at("warn").length).toBe(1);
    expect(app.logger.at("warn")[0]?.message).toMatch(
      /^The live updates of a write outside any call took \d+ ms for 1 row/,
    );
  });
});

describe("a slow batch of live updates", () => {
  const warnings = ({ logger }: Pick<ReturnType<typeof setup>, "logger">) =>
    logger
      .at("warn")
      .filter((entry) => entry.meta?.category === "quickdraw.flush")
      .map((entry) => [entry.message.replaceAll(/\d+ ms/g, "N ms"), entry.meta]);

  it("logs one warning, which names it and none of those behind it, without onFlush too", async () => {
    const begun = deferred();
    let batches = 0;
    const app = writing(
      async () => {
        batches += 1;
        begun.resolve();
        await pause(batches === 1 ? 250 : 0);
      },
      { slowMs: 150, onFlush: undefined },
    );
    const slow = app.rename("t1", "req-1");
    await begun.promise;
    const behind = Array.from({ length: 50 }, (_, index) => app.rename(`t${index + 2}`));
    await Promise.all([slow, ...behind]);
    expect(batches).toBe(51);
    expect(warnings(app)).toEqual([
      [
        "The live updates of taskService.rename took N ms for 1 row, and every batch behind them waited",
        {
          category: "quickdraw.flush",
          requestId: "req-1",
          service: "taskService",
          method: "rename",
          rows: 1,
          waitMs: expect.any(Number),
          runMs: expect.any(Number),
        },
      ],
    ]);
  });

  it("logs one for each slow batch", async () => {
    const app = writing(() => pause(30), { slowMs: 20 });
    await app.rename("t1");
    await app.dispatcher.run(() => {
      app.write("t2", "title");
      app.write("t3", "title");
    });
    expect(warnings(app).map(([message]) => message)).toEqual([
      "The live updates of taskService.rename took N ms for 1 row, and every batch behind them waited",
      "The live updates of a write outside any call took N ms for 2 rows, and every batch behind them waited",
    ]);
  });

  it("is quiet about a batch within slowMs", async () => {
    const app = writing(() => Promise.resolve(), { slowMs: 60_000 });
    await app.rename("t1");
    expect(warnings(app)).toEqual([]);
  });
});
