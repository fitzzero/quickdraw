// The kits' changes on a real PostgreSQL (RFC 0003 section 12), for what
// PGlite, which has one connection, cannot show: another connection writes in
// the middle of a change, the database refuses the change, and it goes
// through by itself, or is refused by what the other write left.
//
// Skipped unless QD_PG_URL names a server the test may create a database on
// (`src/prisma/postgres.test.ts` has how to start one).

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createPostgresTestDatabase,
  type PostgresTestDatabase,
  type PrismaClient,
} from "../../../test/prisma/setup";
import { INTEREST } from "../../prisma/__tests__/harness";
import { trackPrisma, type Tracked } from "../../prisma/index";
import { createTestApp, type TestApp } from "../../testing/index";
import { projectService } from "../emit/__tests__/live";
import { addTasks, defineTaskService } from "./crud/__tests__/fixture";
import {
  as,
  defineProjectService,
  seed,
  type ProjectServiceOptions,
  type SharingBoard,
} from "./sharing/__tests__/fixture";

const { QD_PG_URL: server } = process.env;

describe.skipIf(server === undefined)("the kits' changes on PostgreSQL (QD_PG_URL)", () => {
  let database: PostgresTestDatabase;
  let prisma: PrismaClient;
  let db: Tracked<PrismaClient>;
  let board: SharingBoard;
  const apps: TestApp[] = [];

  beforeAll(async () => {
    database = await createPostgresTestDatabase(server ?? "");
    ({ prisma } = database);
    db = trackPrisma(prisma, { interest: INTEREST, development: false });
  }, 60_000);
  afterAll(async () => {
    await database.close();
  });
  beforeEach(async () => {
    await database.reset();
    board = await seed(prisma);
  }, 30_000);
  afterEach(async () => {
    await Promise.all(apps.splice(0).map(async (app) => await app.close()));
  });

  /**
   * The tracked client, where another connection runs `write` in each of the first `times`
   * transactions, after it took its snapshot and before the kit reads in it.
   */
  function interrupted(times: number, write: (nth: number) => Promise<unknown>) {
    const seen = { transactions: 0 };
    const client = new Proxy(db, {
      get(target, key) {
        if (key !== "$transaction") {
          return Reflect.get(target, key) as unknown;
        }
        return async (fn: (tx: unknown) => Promise<unknown>, options?: object) =>
          await target.$transaction(async (tx) => {
            seen.transactions += 1;
            if (seen.transactions <= times) {
              await tx.project.count();
              await write(seen.transactions);
            }
            return await fn(tx);
          }, options);
      },
    });
    return { client, seen };
  }

  async function sharingApp(client: Tracked<PrismaClient>, options?: ProjectServiceOptions) {
    const app = await createTestApp({ services: [defineProjectService(options)], db: client });
    apps.push(app as unknown as TestApp);
    return app;
  }

  const rename = (nth: number) =>
    prisma.project.update({ where: { id: board.p1 }, data: { name: `Drawn ${nth}` } });

  it("shares a row that somebody else stores in the middle of it", async () => {
    const { client, seen } = interrupted(2, rename);
    const app = await sharingApp(client);
    const shares = await app
      .as(as(board.ada))
      .projectService.share({ id: board.p1, userId: board.gus, level: "Read" });
    expect(shares).toContainEqual({ userId: board.gus, level: "Read" });
    expect(seen.transactions).toBe(3);
    expect(await prisma.project.findUniqueOrThrow({ where: { id: board.p1 } })).toMatchObject({
      name: "Drawn 2",
      acl: shares,
    });
  });

  it("says CONFLICT when every try meets another write, and stores nothing", async () => {
    const { client, seen } = interrupted(3, rename);
    const app = await sharingApp(client);
    await expect(
      app
        .as(as(board.ada))
        .projectService.share({ id: board.p1, userId: board.gus, level: "Read" }),
    ).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("try again") });
    expect(seen.transactions).toBe(3);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: board.p1 } })).acl).toEqual([
      { userId: board.di, level: "Read" },
    ]);
  });

  it("lets one of two Admins who remove each other at once do it, and refuses the other", async () => {
    await prisma.projectMember.create({
      data: { projectId: board.p1, userId: board.gus, role: "Admin" },
    });
    // Both have read and written before either commits.
    let waiting = 0;
    let open = (): void => undefined;
    const both = new Promise<void>((resolve) => {
      open = resolve;
    });
    const app = await sharingApp(db, {
      onChange: async () => {
        waiting += 1;
        if (waiting === 2) {
          open();
        }
        await both;
      },
    });
    const removes = (caller: string, userId: string) =>
      app.as(as(caller)).projectService.remove({ entryId: board.p1, userId });
    const results = await Promise.allSettled([
      removes(board.fay, board.gus),
      removes(board.gus, board.fay),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: "FORBIDDEN" },
    });
    expect(
      await prisma.projectMember.count({ where: { projectId: board.p1, role: "Admin" } }),
    ).toBe(1);
  });

  it("moves a row that somebody else stores in the middle of it", async () => {
    const [a = "", b = "", c = ""] = await addTasks(prisma, board.p1, [1024, 2048, 3072]);
    const { client, seen } = interrupted(1, () =>
      prisma.task.update({ where: { id: c }, data: { title: "Renamed" } }),
    );
    const app = await createTestApp({
      services: [projectService, defineTaskService()],
      db: client,
    });
    apps.push(app as unknown as TestApp);
    expect(
      await app.as(as(board.bo)).taskService.reorder({ id: c, beforeId: a, afterId: b }),
    ).toMatchObject({ title: "Renamed", ordinal: 1536 });
    expect(seen.transactions).toBe(2);
  });
});
