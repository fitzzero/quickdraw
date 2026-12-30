// What a write has taken from somebody stays taken, also when the database's
// answer to it gets lost (`../uow/lostWrites.ts`): through a real server, real
// sockets and PGlite behind a line that loses answers
// (`test/prisma/lossyLine.ts`). In the cluster projects the page is on another
// server than the one that wrote.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { LossyLine, stored } from "../../../test/prisma/lossyLine";
import type { PrismaClient } from "../../../test/prisma/setup";
import { defineContract } from "../../index";
import { createHarness, type Harness } from "../../prisma/__tests__/harness";
import { createTestApp, emitWithAck, type TestApp } from "../../testing/index";
import { as, seedBoard, type Board } from "../access/__tests__/board";
import { inherit, type ServiceGrants } from "../index";
import { projectContract, projectService, qd } from "./__tests__/live";

const line = new LossyLine();
let h: Harness;
let board: Board;
const apps: TestApp[] = [];

beforeAll(async () => {
  h = await createHarness({ line });
}, 60_000);

afterAll(async () => {
  await h.close();
});

beforeEach(async () => {
  await h.database.reset();
  board = await seedBoard(h.prisma);
});

afterEach(async () => {
  line.reset();
  await Promise.all(apps.splice(0).map(async (app) => await app.close()));
});

const order = [["id", "asc"]] as const;

/** A project's tasks: `board` for whoever may read them, `review` for whoever may change them. */
const taskContract = defineContract("taskService", {
  entity: z.object({ id: z.string(), projectId: z.string(), title: z.string() }),
  methods: {},
  collections: {
    board: { scope: "projectId", item: "entity", order },
    review: { scope: "projectId", item: "entity", order, access: "Moderate" },
  },
});

const taskService = qd.defineService(taskContract, {
  model: "task",
  access: inherit({ from: projectContract, via: "projectId" }),
  collections: { board: { anchor: projectContract }, review: { anchor: projectContract } },
  methods: {},
});

type List = keyof (typeof taskContract)["collections"] & string;

async function start() {
  const app = await createTestApp({
    services: [projectService, taskService],
    db: h.db,
    storage: h.storage,
    auth: {
      loadServiceAccess: async (userId) => {
        const user = await h.prisma.user.findUnique({ where: { id: userId } });
        return (user?.serviceAccess ?? {}) as ServiceGrants;
      },
      serviceAccessSource: { model: "user", column: "serviceAccess" },
    },
  });
  apps.push(app as unknown as TestApp);
  /** Runs `fn` as a job does: what it writes sends frames. */
  const run = <T>(fn: (db: PrismaClient) => Promise<T>): Promise<T> =>
    app.server.dispatcher.run(async () => await fn(h.db));
  /** A page of `userId` that has a list of P1's tasks open. */
  const open = async (userId: string, list: List = "board") => {
    const page = await app.connect(as(userId));
    expect(
      await emitWithAck(page.socket, "qd:col:sub", { s: "taskService", c: list, scope: board.p1 }),
    ).toMatchObject({ ok: true, items: [{ id: board.t1 }] });
    return page;
  };
  /** What the pages of `userId` got of P1's tasks. */
  const heard = (userId: string): unknown[] =>
    app
      .frames({ userId })
      .filter(({ event }) => event === "qd:c" || event === "qd:e")
      .map(({ data }) => data);
  return { app, run, open, heard };
}

/** Somebody who loses something, by a write whose answer gets lost. */
interface Case {
  readonly who: () => string;
  /** What they have open, and may not read any more. */
  readonly list?: List;
  readonly take: (tx: Pick<PrismaClient, "project" | "projectMember" | "user">) => Promise<unknown>;
}

const cases: Readonly<Record<string, Case>> = {
  "a member who is taken out": {
    who: () => board.bo,
    take: (tx) => tx.projectMember.deleteMany({ where: { projectId: board.p1, userId: board.bo } }),
  },
  "a member whose level sinks below what the list needs": {
    who: () => board.bo,
    list: "review",
    take: (tx) =>
      tx.projectMember.updateMany({
        where: { projectId: board.p1, userId: board.bo },
        data: { role: "Read" },
      }),
  },
  "a name that comes off the access list": {
    who: () => board.di,
    take: (tx) => tx.project.update({ where: { id: board.p1 }, data: { acl: [] } }),
  },
  "an owner whose project gets another one": {
    who: () => board.ada,
    take: (tx) => tx.project.update({ where: { id: board.p1 }, data: { ownerId: board.ed } }),
  },
  "somebody whose grants are taken away": {
    who: () => board.ed,
    take: (tx) => tx.user.update({ where: { id: board.ed }, data: { serviceAccess: {} } }),
  },
};

describe("whoever is out hears nothing that is written afterwards, when the answer got lost", () => {
  const later = "Now that they are gone";

  /** Loses the answer to `write`, then writes for those who are left: `who` must not hear of it. */
  async function check(one: Case, picked: "COMMIT" | "write", write: () => Promise<unknown>) {
    const { app, run, open, heard } = await start();
    await open(one.who(), one.list);
    await open(board.cy);
    app.frames.clear();
    line.next(picked, stored());
    await expect(run(write)).rejects.toMatchObject({ code: "TIMEOUT" });
    await run((db) => db.task.update({ where: { id: board.t1 }, data: { title: later } }));
    await app.frames.waitFor({ event: "qd:c", userId: board.cy });
    expect(JSON.stringify(heard(board.cy))).toContain(later);
    expect(heard(one.who())).toEqual([]);
  }

  beforeEach(async () => {
    // Only this grant lets ed read P1's tasks.
    await h.prisma.user.update({
      where: { id: board.ed },
      data: { serviceAccess: { taskService: "Admin" } },
    });
  });

  it.each(Object.entries(cases))("%s, in a transaction", async (_name, one) => {
    await check(one, "COMMIT", () => h.db.$transaction(async (tx) => await one.take(tx)));
  });

  const gone = () => ({
    where: { projectId_userId: { projectId: board.p1, userId: board.bo } },
  });

  it("a member who is taken out, by one write", async () => {
    await check({ who: () => board.bo, take: () => Promise.resolve() }, "write", () =>
      h.db.projectMember.delete(gone()),
    );
  });

  it("a member who is taken out, by a batch", async () => {
    await check({ who: () => board.bo, take: () => Promise.resolve() }, "COMMIT", () =>
      // Prisma sends a batch of one as a write without a COMMIT
      h.db.$transaction([
        h.db.user.update({ where: { id: board.ada }, data: { name: "Ada, alone" } }),
        h.db.projectMember.delete(gone()),
      ]),
    );
  });
});
