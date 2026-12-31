// `testDatabase` on PGlite, and with QD_PG_URL on a real PostgreSQL too.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, PrismaClient } from "../../test/prisma/setup";
import { storageOf } from "../server/storage";
import { testDatabase } from "./prisma";
import { folderOf } from "./testDatabase";

const { QD_PG_URL: server } = process.env;
const migrations = new URL("../../test/prisma/migrations", import.meta.url);
const ada = { email: "ada@example.com", name: "Ada" };
const cacheDir = mkdtempSync(join(tmpdir(), "quickdraw-test-database-"));
const make = (options: ConstructorParameters<typeof PrismaClient>[0]) => new PrismaClient(options);

afterAll(() => {
  rmSync(cacheDir, { recursive: true, force: true });
});
beforeEach(() => {
  vi.stubEnv("TEST_DATABASE_URL", undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** Waits by the real clock, also while the timers are fake. */
const { setTimeout: realSetTimeout } = globalThis;
const realTime = (ms: number) =>
  new Promise<void>((done) => {
    realSetTimeout(done, ms);
  });

const modes = [["PGlite", undefined] as const, ["PostgreSQL (QD_PG_URL)", server] as const];

describe.each(modes)("testDatabase on %s", (mode, address) => {
  const isAway = mode !== "PGlite" && address === undefined;
  const test = testDatabase(make, { migrations, name: "Core's own", cacheDir, workers: 1 });

  beforeAll(async () => {
    if (isAway) {
      return;
    }
    vi.stubEnv("TEST_DATABASE_URL", address);
    vi.stubEnv("VITEST_POOL_ID", "1");
    await test.setup();
  }, 60_000);
  afterAll(async () => {
    if (address === undefined) {
      return;
    }
    const client = new Client({ connectionString: address });
    await client.connect();
    for (const name of ["_worker_0", "_worker_1", ""]) {
      await client.query(`DROP DATABASE IF EXISTS test_core_s_own${name} WITH (FORCE)`);
    }
    await client.end();
  });
  beforeEach(() => {
    vi.stubEnv("TEST_DATABASE_URL", address);
    vi.stubEnv("VITEST_POOL_ID", "1");
  });
  afterEach(async () => {
    await test.close();
  });

  it.skipIf(isAway)(
    "has the app's tables, tracks one client, and empties them",
    async () => {
      await test.open();
      expect(storageOf(test.db)).toBeDefined();
      expect(storageOf(test.prisma)).toBeUndefined();
      await test.prisma.user.create({ data: ada });
      expect(await test.db.user.count()).toBe(1);
      await test.reset();
      expect(await test.prisma.user.count()).toBe(0);
    },
    60_000,
  );

  it.skipIf(isAway)(
    "runs a transaction in a transaction",
    async () => {
      await test.open();
      await test.prisma.$transaction(async (tx) => {
        await tx.user.create({ data: ada });
        await tx
          .$transaction(async (inner) => {
            await inner.user.create({ data: { email: "bo@example.com", name: "Bo" } });
            throw new Error("take it back");
          })
          .catch(() => undefined);
      });
      expect(await test.prisma.user.findMany({ select: { name: true } })).toEqual([
        { name: "Ada" },
      ]);
    },
    60_000,
  );

  it.skipIf(isAway)(
    "keeps waiting for an answer when a test moves its clock on",
    async () => {
      await test.open();
      // Also opens the connection, so that the clock moves during the query alone
      await test.reset();
      await test.prisma.user.create({ data: ada });
      vi.useFakeTimers();
      try {
        const { prisma } = test;
        // PGlite answers without a line, and can't sleep
        const asked =
          address === undefined
            ? prisma.user.count()
            : prisma.$queryRaw<{ n: number }[]>`SELECT 1 AS n FROM pg_sleep(0.5)`.then(
                (rows) => rows.length,
              );
        // It may fail while the clock still moves
        const answer = Promise.allSettled([asked]);
        // A query is on its way after some turns of the real event loop
        await realTime(100);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(await answer).toEqual([{ status: "fulfilled", value: 1 }]);
      } finally {
        vi.useRealTimers();
      }
    },
    60_000,
  );

  it.skipIf(isAway)("says where this worker's database is", () => {
    const name = address === undefined ? undefined : new URL(test.url ?? "").pathname;
    expect(name).toBe(address === undefined ? undefined : "/test_core_s_own_worker_1");
  });
});

describe("testDatabase", () => {
  const options = { migrations, name: "core", cacheDir };

  it("never empties a database that nobody gave it, also when DATABASE_URL is set", async () => {
    const asked = vi.fn(make);
    vi.stubEnv("DATABASE_URL", "postgresql://nobody:nothing@127.0.0.1:1/work");
    const { reset, prisma, db } = testDatabase(asked, options);
    await expect(reset()).rejects.toThrow("no database is open");
    expect(() => prisma.user).toThrow("no database is open");
    expect(() => db.user).toThrow("no database is open");
    expect(asked).not.toHaveBeenCalled();
  });

  it("takes another client, leaves it open, and finds the way back", async () => {
    const other = await createTestDatabase();
    const test = testDatabase(make, options);
    await test.open();
    await test.prisma.user.create({ data: ada });
    test.use(other.prisma);
    expect(await test.db.user.count()).toBe(0);
    await other.prisma.user.create({ data: { ...ada, name: "Other" } });
    await test.reset();
    expect(await other.prisma.user.count()).toBe(0);
    await test.open();
    expect(await test.db.user.count()).toBe(1);
    expect(() => {
      test.use(test.prisma);
    }).toThrow("takes another client");
    test.use(other.prisma);
    await test.close();
    await expect(test.reset()).rejects.toThrow("no database is open");
    expect(await other.prisma.user.count()).toBe(0);
    await other.close();
  }, 60_000);

  it("gives the hooks what they need", async () => {
    const test = testDatabase(make, options);
    const hooks = { beforeAll: vi.fn(), beforeEach: vi.fn(), afterAll: vi.fn() };
    test.eachTest(hooks);
    await hooks.beforeAll.mock.calls[0]?.[0]();
    await test.prisma.user.create({ data: ada });
    await hooks.beforeEach.mock.calls[0]?.[0]();
    expect(await test.prisma.user.count()).toBe(0);
    await hooks.afterAll.mock.calls[0]?.[0]();
    expect(() => test.prisma.user).toThrow("no database is open");
  }, 60_000);

  it("takes vitest's own hooks", () => {
    const test = testDatabase(make, options);
    expect(() => {
      // Only its types: a test can't add hooks
      if (test.url !== undefined) {
        test.eachTest({ beforeAll, beforeEach, afterAll });
      }
    }).not.toThrow();
  });

  it.each([
    ["Node's address", "file:///srv/my%20app/prisma/migrations", "/srv/my app/prisma/migrations"],
    ["a path", "/srv/app/prisma/migrations", "/srv/app/prisma/migrations"],
    [
      "what Vite makes of a folder beside its root, under jsdom",
      "http://localhost:3000/@fs/srv/my%20app/prisma/migrations",
      "/srv/my app/prisma/migrations",
    ],
    [
      "and of one in it",
      "http://localhost:3000/prisma/migrations",
      join(process.cwd(), "prisma/migrations"),
    ],
  ])("finds the migrations by %s", (_what, place, folder) => {
    expect(folderOf(place)).toBe(folder);
  });

  it("refuses a name that no database can have", () => {
    expect(() => testDatabase(make, { ...options, name: "…" })).toThrow("a letter or a digit");
  });
});
