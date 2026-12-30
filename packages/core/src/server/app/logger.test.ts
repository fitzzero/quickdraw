// The log of a server (`createServerLogger`): what it writes in production
// and elsewhere, and to which stream, and that `quickdraw-stats` reads a day
// of both.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../../cli/stats";
import { QuickdrawError } from "../../protocol/errors";
import { createCallStats } from "../observability/callStats";
import type { CallRecord } from "../pipeline/metrics";
import { createServerLogger } from "./logger";

let out: string[] = [];
let err: string[] = [];

beforeEach(() => {
  out = [];
  err = [];
  for (const [stream, lines] of [
    [process.stdout, out],
    [process.stderr, err],
  ] as const) {
    vi.spyOn(stream, "write").mockImplementation((text) => {
      lines.push(String(text));
      return true;
    });
  }
  for (const name of ["LOG_LEVEL", "MCP_MODE"]) {
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv("NODE_ENV", "development");
  // no colours, whatever this runs in
  vi.stubEnv("NO_COLOR", "1");
  vi.stubEnv("FORCE_COLOR", undefined);
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 9, 5, 7) });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** The one line written, read as JSON. */
function entry(): Record<string, unknown> {
  expect(out).toHaveLength(1);
  return JSON.parse(out[0] ?? "") as Record<string, unknown>;
}

describe("createServerLogger", () => {
  it("writes one readable line for each entry outside production", () => {
    const logger = createServerLogger();
    logger.info("It runs");
    logger.warn("Slow", { ms: 1200, method: "listMine" });
    expect(out).toEqual([
      "2026-12-30 09:05:07 [info]: It runs\n",
      '2026-12-30 09:05:07 [warn]: Slow {"ms":1200,"method":"listMine"}\n',
    ]);
    expect(err).toEqual([]);
  });

  it("writes JSON with Google's severity in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("LOG_LEVEL", "debug");
    const logger = createServerLogger();
    logger.debug("a");
    logger.info("b");
    logger.warn("c");
    logger.error("d", { chat: "c1" });
    expect(out.map((line) => JSON.parse(line) as unknown)).toEqual([
      { level: "debug", severity: "DEBUG", message: "a", timestamp: "2026-12-30 09:05:07" },
      { level: "info", severity: "INFO", message: "b", timestamp: "2026-12-30 09:05:07" },
      { level: "warn", severity: "WARNING", message: "c", timestamp: "2026-12-30 09:05:07" },
      {
        level: "error",
        severity: "ERROR",
        message: "d",
        timestamp: "2026-12-30 09:05:07",
        chat: "c1",
      },
    ]);
    expect(out.every((line) => line.endsWith("}\n"))).toBe(true);
  });

  it("reads LOG_LEVEL, NODE_ENV and MCP_MODE with each line", () => {
    const logger = createServerLogger();
    logger.debug("unseen");
    vi.stubEnv("LOG_LEVEL", " DEBUG ");
    logger.debug("seen");
    vi.stubEnv("LOG_LEVEL", "error");
    logger.warn("unseen");
    vi.stubEnv("LOG_LEVEL", "a word that is none");
    logger.debug("unseen");
    vi.stubEnv("NODE_ENV", "production");
    logger.info("as JSON");
    vi.stubEnv("MCP_MODE", "true");
    logger.info("to stderr");
    expect(out).toHaveLength(2);
    expect(out[0]).toContain("[debug]: seen");
    expect(out[1]).toContain('"message":"as JSON"');
    expect(err).toHaveLength(1);
    expect(err[0]).toContain('"message":"to stderr"');
  });

  it("puts a child's fields into each of its lines, under what the line says itself", () => {
    const logger = createServerLogger().child({ service: "boardService", board: "b1" });
    logger.info("Stored");
    logger.child({ page: 2 }).info("Read", { board: "b2" });
    expect(out).toEqual([
      '2026-12-30 09:05:07 [info]: Stored {"service":"boardService","board":"b1"}\n',
      '2026-12-30 09:05:07 [info]: Read {"service":"boardService","board":"b2","page":2}\n',
    ]);
  });

  it("writes an error's name, text, code and stack, however deep it is", () => {
    vi.stubEnv("NODE_ENV", "production");
    const error = Object.assign(new TypeError("no address"), { code: "ENOTFOUND" });
    const described = {
      name: "TypeError",
      message: "no address",
      code: "ENOTFOUND",
      stack: expect.stringContaining("logger.test.ts") as unknown,
    };
    createServerLogger().error("Failed", { error, tried: [{ why: error }] });
    expect(entry()).toMatchObject({
      message: "Failed",
      error: described,
      tried: [{ why: described }],
    });
  });

  it("writes no value of a Prisma error", () => {
    vi.stubEnv("NODE_ENV", "production");
    const error = Object.assign(new Error('Invalid create({ data: { email: "ada@home.test" } })'), {
      name: "PrismaClientKnownRequestError",
      code: "P2002",
      meta: { modelName: "User", target: ["email"], database_error: "ada@home.test is there" },
    });
    createServerLogger().error("Not stored", { error });
    expect(entry().error).toMatchObject({
      name: "PrismaClientKnownRequestError",
      code: "P2002",
      meta: { modelName: "User", target: ["email"] },
    });
    expect(out[0]).not.toContain("ada@home.test");
  });

  it("writes what JSON has no words for, and never throws", () => {
    vi.stubEnv("NODE_ENV", "production");
    const ring: Record<string, unknown> = { size: 12n };
    ring.self = ring;
    const error = new QuickdrawError("CONFLICT", "taken", { cause: "x" });
    Object.assign(error, { data: { again: error } });
    createServerLogger().info("Odd", { ring, twice: [ring.size, ring.size], error });
    expect(entry()).toMatchObject({
      ring: { size: "12", self: "[Circular]" },
      twice: ["12", "12"],
      error: { code: "CONFLICT", data: { again: "[Circular]" } },
    });

    out.length = 0;
    const broken = {
      get secret(): string {
        throw new Error("not open");
      },
    };
    createServerLogger().info("Broken", { broken });
    expect(entry()).toEqual({
      level: "info",
      severity: "INFO",
      message: "Broken",
      timestamp: "2026-12-30 09:05:07",
      unwritten: "Error: not open",
    });
  });

  describe.each(["production", "development"])("under NODE_ENV=%s", (env) => {
    /** The fields of the one line written since the last call, whose text is `text`. */
    function fieldsAfter(text: string): unknown {
      expect(out).toHaveLength(1);
      const line = out.splice(0).join("");
      if (env === "production") {
        const { message, level, severity, timestamp, ...fields } = JSON.parse(line) as Record<
          string,
          unknown
        >;
        expect(message).toBe(text);
        expect([level, severity, timestamp]).not.toContain(undefined);
        return fields;
      }
      const [, rest = ""] = line.split(/^\S+ \S+ \[\w+\]: /);
      expect(rest.slice(0, text.length)).toBe(text);
      return JSON.parse(rest.slice(text.length));
    }

    beforeEach(() => {
      vi.stubEnv("NODE_ENV", env);
    });

    it("writes an error in the place of the fields, and a child's fields beside it", () => {
      const logger = createServerLogger().child({ service: "boardService" });
      const failed: unknown = new Error("boom");
      const error = {
        name: "Error",
        message: "boom",
        stack: expect.stringContaining("logger.test.ts") as unknown,
      };
      logger.error("Failed", failed as Record<string, unknown>);
      expect(fieldsAfter("Failed")).toEqual({ service: "boardService", error });
      logger.child(failed as Record<string, unknown>).info("Again");
      expect(fieldsAfter("Again")).toEqual({ service: "boardService", error });
    });

    it("writes a message among the fields that is no text as JSON", () => {
      const logger = createServerLogger();
      logger.info("A", { message: Object.create(null) as unknown, by: "ada" });
      expect(fieldsAfter("A {}")).toEqual({ by: "ada" });
      logger.info("C", { message: { a: 1 }, by: "ada" });
      expect(fieldsAfter('C {"a":1}')).toEqual({ by: "ada" });
      logger.info("D", { message: 12n, by: "ada" });
      expect(fieldsAfter("D 12")).toEqual({ by: "ada" });
    });

    it("says of a line that can't be written why, and never throws", () => {
      const logger = createServerLogger();
      const throws = (thrown: unknown) => ({
        get secret(): string {
          throw thrown;
        },
      });
      const closed = new Error("not open");
      logger.info("B", throws(closed));
      expect(fieldsAfter("B")).toEqual({ unwritten: "Error: not open" });
      logger.info("B", { deep: throws(closed), message: "by ada" });
      expect(fieldsAfter("B by ada")).toEqual({ unwritten: "Error: not open" });
      logger.info("B", { message: throws(closed) });
      expect(fieldsAfter("B")).toEqual({ unwritten: "Error: not open" });
      logger.info("B", throws(Object.create(null)));
      expect(fieldsAfter("B")).toEqual({ unwritten: "an error without a text" });
    });

    it("writes an error in the place of the text, with its stack", () => {
      const failed: unknown = new Error("boom");
      createServerLogger().error(failed as string);
      expect(out.join("")).toContain("boom");
      expect(out.join("")).toContain("logger.test.ts");
    });
  });

  it("writes the same thing twice when it's there twice, and is no ring", () => {
    vi.stubEnv("NODE_ENV", "production");
    const who = { id: "ada" };
    createServerLogger().info("Moved", { from: who, to: who, all: [who, { who }] });
    expect(entry()).toMatchObject({ from: who, to: who, all: [who, { who }] });
  });

  it("lets no field take the place of its own, and loses no text", () => {
    vi.stubEnv("NODE_ENV", "production");
    const logger = createServerLogger();
    logger.warn("Refused", { level: "Admin", severity: "x", timestamp: 0, message: "by ada" });
    expect(entry()).toEqual({
      level: "warn",
      severity: "WARNING",
      timestamp: "2026-12-30 09:05:07",
      message: "Refused by ada",
    });
    out.length = 0;
    vi.stubEnv("NODE_ENV", "development");
    logger.warn("Refused", { message: "by ada" });
    expect(out).toEqual(["2026-12-30 09:05:07 [warn]: Refused by ada\n"]);
  });

  it("lets a test listen in on the app's logger, and hear its services' loggers too", () => {
    const logger = createServerLogger();
    const boards = logger.child({ service: "boardService" });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    logger.warn("Slow");
    boards.warn("A board wasn't stored", { board: "b1" });
    boards.child({ page: 2 }).warn("Nor was this page");
    expect(warn.mock.calls).toEqual([
      ["Slow"],
      ["A board wasn't stored", { board: "b1" }],
      ["Nor was this page"],
    ]);
    expect(out).toEqual([]);

    warn.mockRestore();
    boards.warn("Again");
    expect(out).toEqual(['2026-12-30 09:05:07 [warn]: Again {"service":"boardService"}\n']);
  });

  it("writes when a function of it is called on its own", () => {
    const { error } = createServerLogger();
    error("Not sent", { to: "ada" });
    expect(out).toEqual(['2026-12-30 09:05:07 [error]: Not sent {"to":"ada"}\n']);
  });
});

describe("quickdraw-stats", () => {
  const call = (method: string, durationMs: number): CallRecord => ({
    service: "chatService",
    method,
    kind: "query",
    transport: "socket",
    requestId: "r1",
    outcome: "ok",
    durationMs,
    queueMs: 0,
    stages: { input: 0, access: 1, version: 0, handler: durationMs, output: 0 },
    bytes: 1_000,
    shared: false,
    sqlStatements: 1,
  });

  it.each(["production", "development"])(
    "reads a day of its lines under NODE_ENV=%s",
    async (env) => {
      vi.stubEnv("NODE_ENV", env);
      const logger = createServerLogger();
      const stats = createCallStats({ logger, everyMs: 60_000, top: 40 });
      const minutes = 24 * 60;
      for (let minute = 0; minute < minutes; minute += 1) {
        stats.call(call("listMine", 10));
        stats.call(call("post", 4));
        logger.info("A line between", { minute });
        vi.advanceTimersByTime(60_000);
      }
      stats.stop();

      const printed: string[] = [];
      const problems: string[] = [];
      const status = await main([], {
        log: async function* () {
          yield* out;
        },
        out: (text) => printed.push(text),
        err: (text) => problems.push(text),
      });
      expect({ status, problems }).toEqual({ status: 0, problems: [] });
      expect(printed.join("")).toMatch(/^chatService\.listMine +1,440 +/m);
      expect(printed.join("")).toMatch(/^chatService\.post +1,440 +/m);
    },
  );
});
