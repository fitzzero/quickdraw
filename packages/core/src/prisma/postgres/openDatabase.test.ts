// What `openDatabase` does without a database: what it reads, what it
// refuses, and when it opens. `silent.test.ts` has the line itself.

import { Client, Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../test/prisma/setup";
import { storageOf } from "../../server/storage";
import { openDatabase } from "./index";
import { connect } from "./pool";

/** Nobody listens on port 1, so whatever opens here fails at once. */
const NOWHERE = "postgresql://nobody:nothing@127.0.0.1:1/none";
const make = vi.fn((options: ConstructorParameters<typeof PrismaClient>[0]) => {
  return new PrismaClient(options);
});

beforeEach(() => {
  make.mockClear();
  for (const name of ["DATABASE_URL", "DB_QUERY_TIMEOUT_MS", "DB_POOL_MAX", "DB_POOL_MIN"]) {
    vi.stubEnv(name, undefined);
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("problem()", () => {
  const { problem } = openDatabase(make);
  const LIMIT = "DB_QUERY_TIMEOUT_MS has to be a whole number of milliseconds from 1000 to 3600000";

  it.each([
    [{}, null],
    [{ DB_QUERY_TIMEOUT_MS: "", DB_POOL_MAX: "", DB_POOL_MIN: "" }, null],
    [{ DB_QUERY_TIMEOUT_MS: "1000" }, null],
    [{ DB_QUERY_TIMEOUT_MS: "3600000" }, null],
    [{ DB_QUERY_TIMEOUT_MS: "999" }, `${LIMIT}, not "999"`],
    [{ DB_QUERY_TIMEOUT_MS: "3600001" }, `${LIMIT}, not "3600001"`],
    [{ DB_QUERY_TIMEOUT_MS: "20s" }, `${LIMIT}, not "20s"`],
    [{ DB_QUERY_TIMEOUT_MS: "2e4" }, `${LIMIT}, not "2e4"`],
    [{ DB_POOL_MAX: "50", DB_POOL_MIN: "0" }, null],
    // Fewer connections than the five that rest otherwise
    [{ DB_POOL_MAX: "2" }, null],
    [
      { DB_POOL_MAX: "0" },
      'DB_POOL_MAX has to be a whole number of connections, 1 or more, not "0"',
    ],
    [
      { DB_POOL_MAX: "many" },
      'DB_POOL_MAX has to be a whole number of connections, 1 or more, not "many"',
    ],
    [
      { DB_POOL_MIN: "-1" },
      'DB_POOL_MIN has to be a whole number of connections, 0 or more, not "-1"',
    ],
    [
      { DB_POOL_MIN: "1.5" },
      'DB_POOL_MIN has to be a whole number of connections, 0 or more, not "1.5"',
    ],
    [
      { DB_POOL_MAX: "4", DB_POOL_MIN: "5" },
      "DB_POOL_MIN can't be more than DB_POOL_MAX, which is 4, and it is 5",
    ],
    [
      { DB_POOL_MIN: "21" },
      "DB_POOL_MIN can't be more than DB_POOL_MAX, which is 20, and it is 21",
    ],
  ])("%j", (env, sentence) => {
    expect(problem(env)).toBe(sentence);
  });

  it("reads the process's variables by itself", () => {
    vi.stubEnv("DB_POOL_MAX", "none");
    expect(problem()).toContain("DB_POOL_MAX");
  });

  it("goes by the options before the variables, and checks them as well", () => {
    expect(openDatabase(make, { max: 3 }).problem({ DB_POOL_MAX: "none" })).toBeNull();
    // pg takes 0 for no limit, and would wait for ever
    expect(openDatabase(make, { limitMs: 0 }).problem({})).toContain("limitMs");
    expect(openDatabase(make, { connectMs: 0 }).problem({})).toContain("connectMs");
    expect(openDatabase(make, { limitMs: Number.NaN }).problem({})).toContain("limitMs");
  });

  it("is what the first use says", () => {
    vi.stubEnv("DATABASE_URL", NOWHERE);
    vi.stubEnv("DB_QUERY_TIMEOUT_MS", "20s");
    expect(() => openDatabase(make).prisma.user).toThrow(`${LIMIT}, not "20s"`);
  });
});

describe("opening", () => {
  it("opens nothing before the first use, and then says that DATABASE_URL is missing", () => {
    const { db, prisma } = openDatabase(make);
    expect(make).not.toHaveBeenCalled();
    expect(() => prisma.user).toThrow("DATABASE_URL environment variable is not set");
    expect(() => db.user).toThrow("DATABASE_URL environment variable is not set");
    expect(make).not.toHaveBeenCalled();
  });

  it("makes one client for both, the one tracked and the other one not", async () => {
    const { db, prisma, close } = openDatabase(make, { url: NOWHERE });
    expect(storageOf(db)).toBeDefined();
    expect(storageOf(prisma)).toBeUndefined();
    expect(make).toHaveBeenCalledTimes(1);
    await close();
  });

  it("opens anew with the first use after close(), at the address that counts then", async () => {
    vi.stubEnv("DATABASE_URL", NOWHERE);
    const { prisma, close } = openDatabase(make);
    await close(); // nothing is open yet
    expect(make).not.toHaveBeenCalled();
    const before = prisma.user;
    await Promise.all([close(), close()]);
    expect(make).toHaveBeenCalledTimes(1);
    expect(prisma.user).not.toBe(before);
    expect(make).toHaveBeenCalledTimes(2);
    await close();
  });

  it("hands on what the client needs, and the app's own options beside it", async () => {
    const { prisma, close } = openDatabase(make, { url: NOWHERE });
    expect(prisma.user).toBeDefined();
    expect(make.mock.calls[0]?.[0]).toMatchObject({
      queryPlanCacheMaxSize: 256,
      log: [{ emit: "event", level: "error" }],
    });
    await close();
  });

  it.each([
    ["development", undefined, ["error", "warn"]],
    ["development", "true", ["error", "query", "warn"]],
    ["production", "true", ["error"]],
  ])("under NODE_ENV=%s with PRISMA_LOG_QUERIES=%s it logs %j", async (mode, queries, levels) => {
    vi.stubEnv("NODE_ENV", mode);
    vi.stubEnv("PRISMA_LOG_QUERIES", queries);
    const { prisma, close } = openDatabase(make, { url: NOWHERE });
    expect(prisma.user).toBeDefined();
    // As events: what Prisma writes by itself goes to stdout, where an MCP server speaks
    expect(make.mock.calls[0]?.[0]).toMatchObject({
      log: levels.map((level) => ({ emit: "event", level })),
    });
    await close();
  });
});

describe("the copy of pg", () => {
  const settings = { limitMs: 1_000, connectMs: 1_000, max: 1, min: 0 };

  it("refuses one that is older than 8.21 before anything is sent", () => {
    const { getTransactionStatus } = Client.prototype as { getTransactionStatus?: unknown };
    expect(getTransactionStatus).toBeTypeOf("function");
    Reflect.deleteProperty(Client.prototype, "getTransactionStatus");
    try {
      expect(() => connect(NOWHERE, settings, make)).toThrow("openDatabase needs pg 8.21 or newer");
      expect(make).not.toHaveBeenCalled();
    } finally {
      Object.assign(Client.prototype, { getTransactionStatus });
    }
  });

  it("refuses to go on when Prisma's adapter has another one, whose pool would have no limit", async () => {
    // To another copy, our pool is no pool
    const known = vi.spyOn(Pool, Symbol.hasInstance as never) as unknown as {
      mockReturnValue(value: boolean): void;
    };
    known.mockReturnValue(false);
    const { client, pool } = connect(NOWHERE, settings, make);
    await expect(client.user.count()).rejects.toThrow("needs one copy of pg");
    await client.$disconnect();
    await pool.end();
  });
});
