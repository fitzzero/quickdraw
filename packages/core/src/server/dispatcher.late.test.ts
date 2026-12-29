// The log about live updates that come late (`uow/lateWatch.ts`), through the
// dispatcher and by a clock the tests move: which batches wait, and for how
// long, must not depend on how busy the machine is. `dispatcher.flush.test.ts`
// runs some by the real clock.

import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  captureLogger,
  db,
  deferred,
  qd,
  setup,
  task,
  taskDefaults,
  taskRow,
  type LogEntry,
} from "./__tests__/fixtures";
import { createServer, type PipelineOptions } from "./index";
import { createWriteTracker } from "./uow/unitOfWork";

const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Moves the clock, and lets everything that is due happen. */
const pass = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

/** A service whose `rename` and a tracker whose batches take as long as the written row's id says: `"900"`, or `"never"`. */
function parts() {
  const tracker = createWriteTracker({ development: false });
  const write = (id: string): void => {
    tracker.record([{ model: "task", id, op: "update", fields: ["title"] }]);
  };
  const service = qd.defineService(task, {
    methods: {
      ...taskDefaults,
      rename: {
        access: "authenticated",
        rowless: true,
        handler: ({ input }) => {
          write(input.id);
          return taskRow(input);
        },
      },
    },
  });
  const released = deferred();
  const options: PipelineOptions = {
    unitOfWork: tracker.unitOfWork,
    flushSink: {
      flush: async ([first]) => {
        await (first?.id === "never"
          ? released.promise
          : new Promise((resolve) => {
              setTimeout(resolve, Number(first?.id));
            }));
      },
    },
  };
  return { service, options, write, released };
}

/** What a dispatcher with a `slowMs` of 1,000 logs about its live updates, with the time of each line in seconds. */
function dispatching(more: PipelineOptions = {}) {
  const { service, options, write, released } = parts();
  const begun = performance.now();
  const logger = captureLogger();
  const lines: {
    readonly at: number;
    readonly message: string;
    readonly meta: LogEntry["meta"];
  }[] = [];
  const warn = (message: string, meta?: Record<string, unknown>): void => {
    if (meta?.category === "quickdraw.flush") {
      lines.push({ at: (performance.now() - begun) / 1_000, message, meta });
    }
  };
  const app = setup([service], { ...options, logger: { ...logger, warn }, ...more });
  return {
    ...app,
    lines,
    write,
    released,
    messages: () => lines.map((line) => line.message),
    /** A call whose live updates take `ms` to leave. */
    rename: (ms: number | "never") =>
      app.call({ method: "rename", input: { id: String(ms), title: "x" }, requestId: `r-${ms}` }),
    /** The same outside any call. */
    run: (ms: number) => app.dispatcher.run(() => write(String(ms))),
  };
}

const slow = (ms: number): string =>
  `The live updates of taskService.rename took ${ms} ms for 1 row, and every batch behind them waited`;

const late = (ms: number, batches: string, longest: number): string =>
  `Live updates came up to ${ms} ms late (${batches}), because they leave one batch at a time. ` +
  `The longest batch: taskService.rename took ${longest} ms for 1 row`;

const stuck = (seconds: number, waiting: string): string =>
  `The live updates of taskService.rename took ${seconds}000 ms for 1 row so far and have not ended, ` +
  `and ${waiting} behind them: no live update leaves until they end. Look for a query that hangs`;

describe("live updates that come late", () => {
  it("are logged once a minute for as long as they do, after a slow batch began it too", async () => {
    const { rename, lines, messages } = dispatching();
    void rename(1_200);
    // For ten minutes, 1% more batches than can leave.
    const more = setInterval(() => void rename(100), 99);
    await pass(10 * MINUTE);
    clearInterval(more);
    expect(messages()[0]).toBe(slow(1_200));
    const [, ...said] = lines;
    expect(said.map((line) => Math.round(line.at))).toEqual([
      40, 100, 160, 220, 280, 340, 400, 460, 520, 580,
    ]);
    // Each says how late they came in that minute: ever later.
    const lateMs = said.map((line) => Number(line.meta?.lateMs));
    expect(lateMs).toEqual([...lateMs].sort((a, b) => a - b));
    expect(lateMs.at(-1)).toBeGreaterThan(6_000);
    expect(said.at(-1)?.message).toBe(late(Math.round(lateMs.at(-1) ?? 0), "600 batches", 100));
    expect(said.at(-1)?.meta).toEqual({
      category: "quickdraw.flush",
      lateMs: expect.any(Number),
      batches: 600,
      longest: {
        requestId: "r-100",
        service: "taskService",
        method: "rename",
        rows: 1,
        waitMs: expect.any(Number),
        runMs: 100,
      },
    });
    // They catch up, and a while later nothing is said any more.
    await pass(2 * MINUTE);
    const count = lines.length;
    await pass(10 * MINUTE);
    expect(lines).toHaveLength(count);
  });

  it("are late by their wait and their own time together, which is logged once the last one left", async () => {
    const { rename, lines, messages } = dispatching();
    void rename(900);
    void rename(900);
    await pass(1_799);
    expect(lines).toEqual([]);
    await pass(1);
    expect(messages()).toEqual([late(1_800, "1 batch", 900)]);
  });

  it("are logged by the most they were late, when many batches came together", async () => {
    const { rename, messages } = dispatching();
    const burst = () => Array.from({ length: 100 }, () => rename(50));
    burst();
    await pass(5_000);
    // The first twenty were in time.
    expect(messages()).toEqual([late(5_000, "80 batches", 50)]);
    // Again within the minute, twice: it is said when the minute is over, by the later of the two.
    burst();
    await pass(10_000);
    burst();
    burst();
    await pass(49_999);
    expect(messages()).toHaveLength(1);
    await pass(1);
    expect(messages().slice(1)).toEqual([late(10_000, "260 batches", 50)]);
    await pass(10 * MINUTE);
    expect(messages()).toHaveLength(2);
  });

  it("are no news behind one slow batch, whose own warning says that they waited", async () => {
    const { rename, messages } = dispatching();
    void rename(1_400);
    Array.from({ length: 90 }, () => rename(2));
    await pass(10 * MINUTE);
    expect(messages()).toEqual([slow(1_400)]);
  });

  it("are news behind several slow batches: each has its warning, and one line says how late", async () => {
    const { rename, messages } = dispatching();
    void rename(1_400);
    void rename(1_200);
    void rename(1_300);
    await pass(10 * MINUTE);
    expect(messages()).toEqual([
      slow(1_400),
      slow(1_200),
      slow(1_300),
      late(3_900, "3 batches", 1_400),
    ]);
  });

  it("are in time within slowMs, the wait included", async () => {
    const { rename, messages } = dispatching();
    void rename(1_000);
    await pass(5_000);
    void rename(600);
    void rename(400);
    await pass(10 * MINUTE);
    expect(messages()).toEqual([]);
  });

  it("name the longest batch of their own time, not one that left long before", async () => {
    const { rename, messages } = dispatching();
    void rename(950);
    await pass(5 * MINUTE);
    void rename(700);
    void rename(600);
    await pass(5_000);
    expect(messages()).toEqual([late(1_300, "1 batch", 700)]);
  });

  it("name no method for a write outside any call", async () => {
    const { rename, run, messages } = dispatching();
    void run(800);
    void rename(700);
    await pass(5_000);
    expect(messages()).toEqual([
      late(1_500, "1 batch", 800).replace("taskService.rename", "a write outside any call"),
    ]);
  });
});

describe("a batch of live updates that never ends", () => {
  it("is named within a minute once another one waits, and once a minute after that", async () => {
    const { rename, lines, messages, released } = dispatching();
    void rename("never");
    await pass(5 * MINUTE);
    // Nobody waits for it yet.
    expect(lines).toEqual([]);
    void rename(5);
    await pass(30_000);
    void rename(5);
    void rename(5);
    await pass(3 * MINUTE - 30_000);
    expect(messages()).toEqual([
      stuck(320, "1 batch waits"),
      stuck(380, "3 batches wait"),
      stuck(440, "3 batches wait"),
    ]);
    expect(lines[0]?.meta).toEqual({
      category: "quickdraw.flush",
      requestId: "r-never",
      service: "taskService",
      method: "rename",
      rows: 1,
      waitMs: 0,
      runMs: 320_000,
      waiting: 1,
    });
    // Once it ended, its own warning says all there is to say.
    released.resolve();
    await pass(10 * MINUTE);
    expect(messages().slice(3)).toEqual([slow(480_000)]);
  });

  it("is named within a minute whenever it begins, just after another line too", async () => {
    // It begins at every moment of the minute after updates came late.
    for (let second = 0; second < 60; second += 1) {
      const { rename, lines } = dispatching();
      void rename(900);
      void rename(900);
      await pass(1_800 + second * 1_000);
      void rename("never");
      void rename(5);
      const began = lines[0]?.at ?? 0;
      await pass(MINUTE);
      const named = lines.filter((line) => line.message.includes("have not ended"));
      expect(named.length).toBeGreaterThanOrEqual(1);
      expect((named[0]?.at ?? Infinity) - began - second).toBeLessThanOrEqual(40);
    }
  });

  it("is not one that only takes long: under 20 seconds, or within slowMs", async () => {
    const quick = dispatching();
    void quick.rename(19_000);
    void quick.rename(5);
    const patient = dispatching({ slowMs: 2 * MINUTE });
    void patient.rename(100_000);
    void patient.rename(5);
    await pass(10 * MINUTE);
    expect(quick.messages()).toEqual([slow(19_000)]);
    expect(patient.messages()).toEqual([]);
  });

  it("is said no more once the server closed", async () => {
    const { service, options, released } = parts();
    const logger = captureLogger();
    const server = createServer({ services: [service], db, http: false, logger, ...options });
    const { taskService } = server.dispatcher.caller({ userId: "ada", kind: "user" });
    void taskService.rename({ id: "never", title: "x" });
    void taskService.rename({ id: "5", title: "x" });
    const stood = () =>
      logger.at("warn").filter((entry) => entry.message.includes("have not ended"));
    await pass(MINUTE);
    expect(stood()).toHaveLength(1);
    const closing = server.close();
    await pass(10 * MINUTE);
    await closing;
    // `close()` waited ten seconds for the calls whose live updates hang.
    expect(stood()).toHaveLength(1);
    released.resolve();
    await pass(10 * MINUTE);
  });
});

describe("the lines about late live updates", () => {
  it("belong to no call: they carry no context of the one that came by", async () => {
    const calls = new AsyncLocalStorage<string>();
    const contexts: (string | undefined)[] = [];
    const app = dispatching({
      logger: { ...captureLogger(), warn: () => contexts.push(calls.getStore()) },
    });
    calls.run("a call", () => {
      void app.rename(900);
      void app.rename(900);
    });
    await pass(2 * MINUTE);
    calls.run("another call", () => {
      void app.rename("never");
      void app.rename(5);
    });
    await pass(MINUTE);
    expect(contexts).toEqual([undefined, undefined]);
  });

  it("leave no timer once every batch left, and none for a batch that nobody waits for", async () => {
    const { rename } = dispatching();
    void rename(5_000);
    await pass(1);
    // The batch's own.
    expect(vi.getTimerCount()).toBe(1);
    await pass(MINUTE);
    expect(vi.getTimerCount()).toBe(0);
    void rename(1);
    void rename(1);
    await pass(MINUTE);
    expect(vi.getTimerCount()).toBe(0);
  });
});
