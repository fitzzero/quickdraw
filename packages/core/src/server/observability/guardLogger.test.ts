// `guardLogger`: the five methods of `Logger` never throw, and everything
// else is the app's own logger. The loggers here have the traits that the real
// ones do: Winston's child is made with `Object.create` and has a read-only
// `write`, pino's `level` replaces its methods, a class has private fields.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Logger } from "../../index";
import { captureLogger } from "../__tests__/fixtures";
import { guardLogger } from "./guardLogger";

const LEVELS = ["debug", "info", "warn", "error"] as const;

/** What was said on the console, as `[message, fields]`. */
let told: unknown[][];

beforeEach(() => {
  told = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    told.push(args);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function fails(): never {
  throw new Error("disk full");
}

/** A logger that throws at every entry; `child` returns another one. */
const failing = (): Logger => ({
  debug: fails,
  info: fails,
  warn: fails,
  error: fails,
  child: failing,
});

describe("a guarded logger", () => {
  it("writes to the app's logger: every argument, by all five methods", () => {
    const calls: unknown[][] = [];
    const write =
      (level: string) =>
      (...args: unknown[]) => {
        calls.push([level, ...args]);
        return `${level} written`;
      };
    const made: unknown[][] = [];
    const app = { ...captureLogger(), ...Object.fromEntries(LEVELS.map((at) => [at, write(at)])) };
    const child = vi.fn((...args: unknown[]) => {
      made.push(args);
      return app;
    });
    const logger = guardLogger({ ...app, child } as unknown as Logger) as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    for (const level of LEVELS) {
      expect(logger[level]?.("message", { a: 1 }, "more")).toBe(`${level} written`);
    }
    // pino's takes options as well.
    logger.child?.({ requestId: "r1" }, { level: "warn" });
    expect(calls).toEqual(LEVELS.map((level) => [level, "message", { a: 1 }, "more"]));
    expect(made).toEqual([[{ requestId: "r1" }, { level: "warn" }]]);
    expect(told).toEqual([]);
  });

  it("never throws, nor does a child, or a child's child", () => {
    const logger = guardLogger(failing());
    for (const each of [logger, logger.child({}), logger.child({}).child({})]) {
      for (const level of LEVELS) {
        expect(() => each[level]("message")).not.toThrow();
      }
    }
    const { info } = logger;
    expect(() => info("called on its own")).not.toThrow();
  });

  it("logs on when the app's cannot make a child, or makes none", () => {
    const app = captureLogger();
    guardLogger({ ...app, child: fails })
      .child({})
      .info("first");
    guardLogger({ ...app, child: () => undefined as never })
      .child({})
      .info("second");
    expect(app.entries.map((entry) => entry.message)).toEqual(["first", "second"]);
  });

  it("hears a promise that rejects, and runs no query that was not run", async () => {
    const run = vi.fn();
    const logger = guardLogger({
      ...captureLogger(),
      info: () => Promise.reject(new Error("socket gone")),
      // A database client's query runs once somebody calls its `then`.
      warn: () => ({ then: run }),
    });
    logger.info("lost");
    logger.warn("a query");
    // An unheard rejection would end the process, and fails the test run.
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
    expect(told).toHaveLength(1);
    expect(told[0]?.[1]).toMatchObject({ entry: "lost", error: { message: "socket gone" } });
    expect(run).not.toHaveBeenCalled();
  });

  it("is the console without a logger, and itself when it is guarded again", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    guardLogger(undefined).info("hello");
    expect(log).toHaveBeenCalledExactlyOnceWith("[INFO] hello", "");
    const app = captureLogger();
    expect(guardLogger(guardLogger(app))).toBe(guardLogger(app));
  });
});

describe("what a guarded logger has beside the five methods", () => {
  /** An app's logger with a private field, an accessor and a method of its own. */
  class AppLogger {
    readonly #lines: string[];
    #level = "info";
    constructor(
      lines: string[],
      readonly fields: Record<string, unknown> = {},
    ) {
      this.#lines = lines;
    }
    get level(): string {
      return this.#level;
    }
    set level(level: string) {
      this.#level = level;
    }
    http(message: string): this {
      this.#lines.push(`${this.#level} ${JSON.stringify(this.fields)} ${message}`);
      return this;
    }
    debug = fails;
    info = fails;
    warn = fails;
    error = fails;
    child(fields: Record<string, unknown>): AppLogger {
      return new AppLogger(this.#lines, { ...this.fields, ...fields });
    }
  }

  it("is its own: methods, private fields, accessors and its class", () => {
    const lines: string[] = [];
    const root = guardLogger(new AppLogger(lines)) as AppLogger;
    // A call's `ctx.log`, and a channel's, which is the server's own logger.
    for (const log of [root.child({ requestId: "r1" }), root]) {
      log.http("one");
      log.level = "debug";
      log.http("two");
      expect(log.level).toBe("debug");
      expect(log).toBeInstanceOf(AppLogger);
      expect("http" in log && !("trace" in log)).toBe(true);
      expect(() => log.info()).not.toThrow();
    }
    expect(lines).toEqual([
      'info {"requestId":"r1"} one',
      'debug {"requestId":"r1"} two',
      "info {} one",
      "debug {} two",
    ]);
  });

  it("is there for a copy of ctx.log too, whose five methods are guarded as well", () => {
    const http = vi.fn();
    const child = () => ({ ...failing(), http });
    const copy = { ...guardLogger({ ...failing(), child }).child({}) } as Logger & {
      http: (message: string) => void;
    };
    copy.http("hello");
    expect(http).toHaveBeenCalledExactlyOnceWith("hello");
    expect(() => copy.error("message")).not.toThrow();
    expect(Object.keys(copy)).toEqual([...LEVELS, "child", "http"]);
  });

  it("does not keep a frozen logger, or a read-only member, from being guarded", () => {
    const frozen = guardLogger(Object.freeze({ ...failing(), version: 3 }));
    expect(() => frozen.warn("message")).not.toThrow();
    expect(frozen).toMatchObject({ version: 3 });
    // As Winston makes a child: its `write` can be neither written nor configured.
    const parent = captureLogger();
    const child = Object.create(parent, {
      write: { value: (entry: string) => parent.info(`written: ${entry}`) },
    }) as Logger;
    const logger = guardLogger({ ...parent, child: () => child }).child({});
    (logger as unknown as { write: (entry: string) => void }).write("x");
    logger.info("y");
    expect(parent.entries.map((entry) => entry.message)).toEqual(["written: x", "y"]);
  });

  it("chains as Winston's does, and stays guarded", () => {
    const app = captureLogger();
    const chained = {
      ...app,
      info(message: string) {
        app.info(message);
        return this;
      },
      warn: fails,
    };
    const logger = guardLogger(chained as unknown as Logger) as unknown as {
      info: (message: string) => Logger;
    };
    expect(() => logger.info("one").warn("two")).not.toThrow();
    expect(app.entries.map((entry) => entry.message)).toEqual(["one"]);
  });
});

describe("a logger that throws", () => {
  const MESSAGE =
    "[ERROR] The app's logger threw, so its log may lack this entry and others; the server goes on";

  it("is told of on the console, by the entry's message and never by its fields", () => {
    guardLogger(failing()).warn("Rows are late", { category: "app", email: "ada@example.com" });
    expect(told).toEqual([
      [
        MESSAGE,
        {
          category: "quickdraw.logger",
          entry: "Rows are late",
          error: { name: "Error", message: "disk full", stack: expect.any(String) },
        },
      ],
    ]);
    expect(JSON.stringify(told)).not.toContain("ada@example.com");
  });

  it("is told of once a minute, children and other places it was given to included", () => {
    vi.useFakeTimers();
    const app = failing();
    const everywhere = [guardLogger(app), guardLogger(app).child({}), guardLogger(app)];
    for (let second = 0; second < 150; second += 1) {
      for (const logger of everywhere) {
        logger.info("message");
      }
      vi.advanceTimersByTime(1_000);
    }
    expect(told).toHaveLength(3);
  });

  it("stops nothing when the console throws too, or what it threw cannot be written", () => {
    const odd = guardLogger({
      ...failing(),
      warn: () => {
        // Has no `toString`.
        throw Object.create(null) as Error;
      },
    });
    expect(() => odd.warn("message")).not.toThrow();
    vi.spyOn(console, "error").mockImplementation(fails);
    expect(() => guardLogger(failing()).warn("message")).not.toThrow();
  });
});
