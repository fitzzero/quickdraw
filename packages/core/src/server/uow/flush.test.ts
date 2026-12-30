import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../../contract/logger";
import type { FlushRecord } from "../pipeline/metrics";
import { nextRev } from "../rev";
import { combineSinks, flushWrites, inRevisionOrder } from "./flush";
import { noFlushSink, type FlushInfo, type FlushSink } from "./flushSink";
import type { UnitOfWorkScope, WriteRecord } from "./types";

function captureLogger(): Logger & { readonly entries: { level: string; message: string }[] } {
  const entries: { level: string; message: string }[] = [];
  const at =
    (level: string) =>
    (message: string): void => {
      entries.push({ level, message });
    };
  const logger = {
    entries,
    debug: at("debug"),
    info: at("info"),
    warn: at("warn"),
    error: at("error"),
    child: () => logger,
  };
  return logger;
}

const update = (id: string, field: string): WriteRecord => ({
  model: "task",
  id,
  op: "update",
  fields: [field],
});

function scopeWith(sink: FlushSink): UnitOfWorkScope {
  return {
    service: "taskService",
    method: "rename",
    kind: "mutation",
    requestId: "req-1",
    transport: "socket",
    sink,
  };
}

describe("nextRev", () => {
  it("is the time in microseconds, a safe integer, and always more than the last one", () => {
    const before = Date.now() * 1000;
    const first = nextRev();
    const second = nextRev();
    expect(second).toBeGreaterThan(first);
    expect(first).toBeGreaterThanOrEqual(before);
    expect(Number.isSafeInteger(second)).toBe(true);
  });

  it("keeps rising when the clock steps back", () => {
    const now = vi.spyOn(Date, "now");
    try {
      now.mockReturnValue(2_000_000_000_000);
      const ahead = nextRev();
      expect(ahead).toBe(2_000_000_000_000_000);
      now.mockReturnValue(1_000_000_000_000);
      expect(nextRev()).toBe(ahead + 1);
    } finally {
      now.mockRestore();
    }
  });

  it("takes a thousand revisions in one millisecond and is back on the clock the next", () => {
    const now = vi.spyOn(Date, "now");
    try {
      now.mockReturnValue(3_000_000_000_000);
      const revs = Array.from({ length: 1000 }, () => nextRev());
      expect(revs[0]).toBe(3_000_000_000_000_000);
      expect(revs.at(-1)).toBe(3_000_000_000_000_999);
      now.mockReturnValue(3_000_000_000_001);
      expect(nextRev()).toBe(3_000_000_000_001_000);
    } finally {
      now.mockRestore();
    }
  });
});

describe("flushWrites", () => {
  it("merges the writes per row, takes one revision and hands both to the sink", async () => {
    const received: [readonly WriteRecord[], FlushInfo][] = [];
    const sink: FlushSink = {
      flush: (writes, info) => {
        received.push([writes, info]);
        return Promise.resolve();
      },
    };
    const before = nextRev();
    await flushWrites(
      [update("t1", "title"), update("t2", "title"), update("t1", "status")],
      scopeWith(sink),
      captureLogger(),
    );
    expect(received).toHaveLength(1);
    const [writes, info] = received[0] ?? [[], undefined];
    expect(writes).toEqual([
      { model: "task", id: "t1", op: "update", fields: ["title", "status"] },
      update("t2", "title"),
    ]);
    expect(info).toEqual({
      service: "taskService",
      method: "rename",
      kind: "mutation",
      requestId: "req-1",
      transport: "socket",
      rev: expect.any(Number),
    });
    expect(info?.rev).toBeGreaterThan(before);
  });

  it("calls no sink and takes no revision when nothing was written", async () => {
    const flush = vi.fn(() => Promise.resolve());
    // A clock behind the last revision makes each revision exactly one more.
    const now = vi.spyOn(Date, "now").mockReturnValue(0);
    try {
      const before = nextRev();
      await flushWrites([], scopeWith({ flush }), captureLogger());
      expect(flush).not.toHaveBeenCalled();
      expect(nextRev()).toBe(before + 1);
    } finally {
      now.mockRestore();
    }
  });

  it("calls no sink and takes no revision when the unit only created rows it deleted again", async () => {
    const flush = vi.fn(() => Promise.resolve());
    const now = vi.spyOn(Date, "now").mockReturnValue(0);
    try {
      const before = nextRev();
      await flushWrites(
        [
          { model: "task", id: "t9", op: "create", fields: ["title"], after: { projectId: "p1" } },
          { model: "task", id: "t9", op: "delete", fields: [], before: { projectId: "p1" } },
        ],
        scopeWith({ flush }),
        captureLogger(),
      );
      expect(flush).not.toHaveBeenCalled();
      expect(nextRev()).toBe(before + 1);
    } finally {
      now.mockRestore();
    }
  });

  it("logs a failing sink with the rows it failed on, and never rejects", async () => {
    const logger = captureLogger();
    const sink: FlushSink = { flush: () => Promise.reject(new Error("socket gone")) };
    await expect(
      flushWrites([update("t1", "title")], scopeWith(sink), logger),
    ).resolves.toBeUndefined();
    expect(logger.entries).toEqual([
      { level: "error", message: "Flushing writes failed; the response was already sent" },
    ]);
  });
});

describe("inRevisionOrder", () => {
  const info = (rev: number): FlushInfo => ({ requestId: `r${rev}`, transport: "internal", rev });

  it("runs each flush once the one before has finished, and goes on past a failure", async () => {
    const events: string[] = [];
    let release = (): void => undefined;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ordered = inRevisionOrder({
      flush: async (_writes, { rev }) => {
        events.push(`start ${rev}`);
        if (rev === 1) {
          await slow;
        }
        events.push(`end ${rev}`);
        if (rev === 2) {
          throw new Error("sink broke");
        }
      },
    });
    const first = ordered.flush([update("t1", "title")], info(1));
    const second = ordered.flush([update("t1", "status")], info(2));
    const third = ordered.flush([update("t1", "notes")], info(3));
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
    expect(events).toEqual(["start 1"]);
    release();
    await first;
    await expect(second).rejects.toThrow("sink broke");
    await third;
    expect(events).toEqual(["start 1", "end 1", "start 2", "end 2", "start 3", "end 3"]);
  });

  it("runs a flush started inside a run at once, rather than after the run that waits for it", async () => {
    const events: string[] = [];
    const ordered: FlushSink = inRevisionOrder({
      flush: async (_writes, { rev }) => {
        events.push(`start ${rev}`);
        if (rev === 1) {
          // A sink that writes through qd.run flushes from inside this run.
          await ordered.flush([update("t2", "title")], info(2));
        }
        events.push(`end ${rev}`);
      },
    });
    await ordered.flush([update("t1", "title")], info(1));
    expect(events).toEqual(["start 1", "start 2", "end 2", "end 1"]);
  });

  it("queues what its observer flushes, and tells it that the flush was its own", async () => {
    const events: string[] = [];
    const more: Promise<void>[] = [];
    const ordered: FlushSink = inRevisionOrder(
      {
        flush: async (_writes, { rev }) => {
          events.push(`start ${rev}`);
          await Promise.resolve();
          events.push(`end ${rev}`);
        },
      },
      undefined,
      ({ requestId }, own) => {
        events.push(`${requestId}${own ? ", its own" : ""}`);
        if (requestId === "r1") {
          more.push(ordered.flush([update("log", "title")], info(3)));
        }
      },
    );
    await Promise.all([
      ordered.flush([update("t1", "title")], info(1)),
      ordered.flush([update("t2", "title")], info(2)),
    ]);
    await Promise.all(more);
    expect(events).toEqual([
      ...["start 1", "end 1", "r1"],
      ...["start 2", "end 2", "r2"],
      ...["start 3", "end 3", "r3, its own"],
    ]);
  });

  it("tells its observer of the wait for a shared revision as the flush's own time", async () => {
    const records: FlushRecord[] = [];
    const revs: number[] = [];
    const later = async (): Promise<number> => {
      const until = performance.now() + 30;
      while (performance.now() < until) {
        await new Promise((resolve) => {
          setTimeout(resolve, 5);
        });
      }
      return 90;
    };
    const ordered = inRevisionOrder(
      {
        flush: (_writes, { rev }) => {
          revs.push(rev);
          return Promise.resolve();
        },
      },
      { forFlush: () => later },
      (record) => records.push(record),
    );
    await ordered.flush([update("t1", "title"), update("t2", "title")], info(1));
    expect(revs).toEqual([90]);
    expect(records).toMatchObject([{ requestId: "r1", service: undefined, rows: 2 }]);
    expect(records[0]?.runMs).toBeGreaterThanOrEqual(30);
    expect(records[0]?.waitMs).toBeLessThan(30);
  });

  it("gives a turn to whatever asks for one: what that flushes leaves at once, and the others wait", async () => {
    const events: string[] = [];
    const ordered = inRevisionOrder({
      flush: async ([write]) => {
        events.push(`start ${write?.id}`);
        await Promise.resolve();
        events.push(`end ${write?.id}`);
      },
    });
    const all = [
      ordered.flush([update("before", "title")], info(1)),
      ordered.inTurn(async () => {
        events.push("the turn begins");
        await ordered.flush([update("in it", "title")], info(3));
        events.push("the turn ends");
      }),
      ordered.flush([update("after", "title")], info(2)),
    ];
    await Promise.all(all);
    expect(events).toEqual([
      ...["start before", "end before"],
      ...["the turn begins", "start in it", "end in it", "the turn ends"],
      ...["start after", "end after"],
    ]);
  });

  it("goes on after a turn that failed", async () => {
    const revs: number[] = [];
    const ordered = inRevisionOrder({
      flush: (_writes, { rev }) => {
        revs.push(rev);
        return Promise.resolve();
      },
    });
    const turn = ordered.inTurn(() => Promise.reject(new Error("the turn broke")));
    const after = ordered.flush([update("t1", "title")], info(1));
    await expect(turn).rejects.toThrow("the turn broke");
    await after;
    expect(revs).toEqual([1]);
  });

  it("gives a flush a new revision when a later one has left before it", async () => {
    const left: [string | undefined, number][] = [];
    const ordered = inRevisionOrder({
      flush: ([write], { rev }) => {
        left.push([write?.id, rev]);
        return Promise.resolve();
      },
    });
    const [waits, waitsToo] = [nextRev(), nextRev()];
    const turn = ordered.inTurn(async () => {
      await ordered.flush([update("found", "title")], info(nextRev()));
    });
    await Promise.all([
      turn,
      ordered.flush([update("waited", "title")], info(waits)),
      ordered.flush([update("waited too", "title")], info(waitsToo)),
    ]);
    expect(left.map(([id]) => id)).toEqual(["found", "waited", "waited too"]);
    // A page drops what is older than what it has.
    const revs = left.map(([, rev]) => rev);
    expect(revs).toEqual([...revs].sort((a, b) => a - b));
    expect(new Set(revs).size).toBe(3);
  });
});

describe("combineSinks", () => {
  it("returns a lone sink as it is, and a sink that does nothing for none", () => {
    const sink: FlushSink = { flush: () => Promise.resolve() };
    expect(combineSinks([sink], captureLogger())).toBe(sink);
    expect(combineSinks([], captureLogger())).toBe(noFlushSink);
  });

  it("runs every sink in order, and tells the others when one fails", async () => {
    const logger = captureLogger();
    const events: string[] = [];
    const sink = (name: string, fails: boolean): FlushSink => ({
      flush: (writes, info) => {
        events.push(`${name}:flush:${writes.length}:${info.rev}`);
        return fails ? Promise.reject(new Error(`${name} failed`)) : Promise.resolve();
      },
      onFlushError: (writes, info, error) => {
        events.push(`${name}:error:${writes.length}:${info.rev}:${(error as Error).message}`);
      },
    });
    const combined = combineSinks(
      [sink("access", false), sink("entities", true), sink("collections", false)],
      logger,
    );
    await combined.flush([update("t1", "title")], {
      requestId: "r",
      transport: "internal",
      rev: 7,
    });
    expect(events).toEqual([
      "access:flush:1:7",
      "entities:flush:1:7",
      "collections:flush:1:7",
      "access:error:1:7:entities failed",
      "collections:error:1:7:entities failed",
    ]);
    expect(logger.entries).toEqual([
      { level: "error", message: "A flush sink failed; the response was already sent" },
    ]);
  });

  it("logs a sink whose onFlushError throws, and still resolves", async () => {
    const logger = captureLogger();
    const combined = combineSinks(
      [
        { flush: () => Promise.reject(new Error("first")) },
        {
          flush: () => Promise.resolve(),
          onFlushError: () => {
            throw new Error("second");
          },
        },
      ],
      logger,
    );
    await expect(
      combined.flush([update("t1", "title")], { requestId: "r", transport: "internal", rev: 1 }),
    ).resolves.toBeUndefined();
    expect(logger.entries.map((entry) => entry.message)).toEqual([
      "A flush sink failed; the response was already sent",
      "A flush sink failed to handle another sink's failure",
    ]);
  });
});
