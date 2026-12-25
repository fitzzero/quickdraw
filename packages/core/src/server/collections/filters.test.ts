// Collections whose `where` names several values (`in`) or leaves several
// out (`notIn`). The database picks a page's rows and `matchesWhere` decides
// a delta's, so both must hold the same rows, null included; and a write
// moves a row in and out of a scope as its status passes the filter, by a
// scope column and `via` a junction.
//
//            owner   access list    members
//   P1       ada     di: Read       bo: Moderate, cy: Read

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { inCluster } from "../../../test/cluster/mode";
import type { Prisma } from "../../../test/prisma/generated/client";
import type { PrismaClient } from "../../../test/prisma/setup";
import { defineContract, via, type CollectionDelta, type CollectionWhere } from "../../index";
import { createHarness, type Harness } from "../../prisma/__tests__/harness";
import { createTestApp, emitWithAck, type TestApp } from "../../testing/index";
import { as, seedBoard, type Board } from "../access/__tests__/board";
import { projectContract, projectService, qd } from "../emit/__tests__/live";
import { inherit } from "../index";
import { labelContract, labelService, receiveScopes } from "./__tests__/fixture";
import { matchesWhere } from "./items";
import { membersWhere } from "./snapshot";

let h: Harness;
let board: Board;
const apps: TestApp[] = [];

beforeAll(async () => {
  h = await createHarness();
}, 60_000);

afterAll(async () => {
  await h.close();
});

beforeEach(async () => {
  await h.database.reset();
  board = await seedBoard(h.prisma);
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map(async (app) => await app.close()));
});

describe("the database and matchesWhere", () => {
  const NOTES = ["a", "b", "", null];
  const ORDINALS = [0, 1, 2];
  const filters: readonly CollectionWhere[] = [
    { notes: "a" },
    { notes: "" },
    { notes: null },
    { notes: { in: ["a"] } },
    { notes: { in: ["a", "b"] } },
    { notes: { in: [""] } },
    { notes: { in: ["missing"] } },
    { notes: { notIn: ["a"] } },
    { notes: { notIn: ["a", "b"] } },
    { notes: { notIn: [""] } },
    { notes: { notIn: ["missing"] } },
    { ordinal: { in: [0, 2] } },
    { ordinal: { notIn: [0] } },
    { ordinal: { notIn: [0, 2] }, notes: { notIn: ["a"] } },
    { ordinal: 1, notes: { in: ["a", ""] }, pinned: false },
  ];

  it.each(filters)("pick the same rows for %j", async (where) => {
    await h.prisma.task.createMany({
      data: NOTES.flatMap((notes) =>
        ORDINALS.map((ordinal) => ({ projectId: board.p1, title: "Task", notes, ordinal })),
      ),
    });
    const collection = { scope: { kind: "column", column: "projectId" }, where } as const;
    const read = await h.storage.findMany("task", {
      where: await membersWhere(h.storage, collection, board.p1),
    });
    const rows = await h.storage.findMany("task", { where: { projectId: board.p1 } });
    const matched = rows.filter((row) => matchesWhere(collection, row));
    const ids = (found: typeof rows) => found.map(({ id }) => String(id)).sort();
    expect(rows.length).toBeGreaterThan(NOTES.length * ORDINALS.length);
    expect(ids(matched)).toEqual(ids(read));
  });
});

const active = { status: { notIn: ["closed", "cancelled"] } } as const;

const filteredContract = defineContract("filteredTaskService", {
  entity: z.object({
    id: z.string(),
    projectId: z.string(),
    status: z.string(),
    notes: z.string().nullable(),
  }),
  methods: {},
  collections: {
    active: { scope: "projectId", item: "entity", where: active, order: [["id", "asc"]] },
    started: {
      scope: "projectId",
      item: "entity",
      where: { status: { in: ["doing", "review"] } },
      order: [["id", "asc"]],
    },
    /** `notes` may be null, which `notIn` leaves out. */
    noted: {
      scope: "projectId",
      item: "entity",
      where: { notes: { notIn: ["hidden"] } },
      order: [["id", "asc"]],
    },
    activeByLabel: {
      scope: via({ model: "taskLabel", entry: "taskId", scope: "labelId" }),
      item: "entity",
      where: active,
      order: [["id", "asc"]],
    },
  },
});

const filteredService = qd.defineService(filteredContract, {
  model: "task",
  access: inherit({ from: projectContract, via: "projectId" }),
  collections: {
    active: { anchor: projectContract },
    started: { anchor: projectContract },
    noted: { anchor: projectContract },
    activeByLabel: { anchor: labelContract },
  },
  methods: {},
});

/**
 * Ada subscribed to one scope of one collection: the ids of its first page,
 * and `after(write)`, the deltas a write sends it.
 */
async function open(collection: string, scope: string) {
  const app = await createTestApp({
    services: [projectService, labelService, filteredService],
    db: h.db,
  });
  apps.push(app as unknown as TestApp);
  const connection = await app.connect(as(board.ada));
  const scopes = receiveScopes(connection);
  const page = await emitWithAck(connection.socket, "qd:col:sub", {
    s: "filteredTaskService",
    c: collection,
    scope,
  });
  return {
    ids: (page as { readonly items: readonly { readonly id: string }[] }).items.map(({ id }) => id),
    after: async (write: (db: PrismaClient) => Promise<unknown>): Promise<CollectionDelta[]> => {
      scopes.clear();
      await app.server.dispatcher.run(async () => await write(h.db));
      await scopes.settle();
      return scopes.frames.flatMap(({ deltas }) => deltas);
    },
  };
}

const set = (data: Prisma.TaskUncheckedUpdateInput) => (db: PrismaClient) =>
  db.task.update({ where: { id: board.t1 }, data });

/** A change in place; behind a cluster adapter it goes out whole. */
function patched(d: Readonly<Record<string, unknown>>) {
  return inCluster()
    ? { t: "updated", item: expect.objectContaining({ id: board.t1, ...d }) }
    : { t: "patched", id: board.t1, d };
}

const added = (values: Readonly<Record<string, unknown>>) => ({
  t: "added",
  item: expect.objectContaining({ id: board.t1, ...values }),
});

const removed = () => ({ t: "removed", id: board.t1 });

describe("a status write and a filter of several values", () => {
  it("moves a row of a notIn list", async () => {
    const list = await open("active", board.p1);
    expect(list.ids).toEqual([board.t1]);
    expect(await list.after(set({ status: "doing" }))).toEqual([patched({ status: "doing" })]);
    expect(await list.after(set({ status: "closed" }))).toEqual([removed()]);
    expect(await list.after(set({ status: "cancelled" }))).toEqual([]);
    expect(await list.after(set({ status: "open" }))).toEqual([added({ status: "open" })]);
  });

  it("moves a row of an in list", async () => {
    const list = await open("started", board.p1);
    expect(list.ids).toEqual([]);
    expect(await list.after(set({ status: "doing" }))).toEqual([added({ status: "doing" })]);
    expect(await list.after(set({ status: "review" }))).toEqual([patched({ status: "review" })]);
    expect(await list.after(set({ status: "closed" }))).toEqual([removed()]);
  });

  it("moves a row of a via list, and tells it of a delete only while the row is in it", async () => {
    const label = await h.prisma.label.create({ data: { projectId: board.p1, name: "Bug" } });
    const closed = await h.prisma.task.create({
      data: { projectId: board.p1, title: "Closed", status: "closed" },
    });
    await h.prisma.taskLabel.createMany({
      data: [board.t1, closed.id].map((taskId) => ({ taskId, labelId: label.id })),
    });
    const list = await open("activeByLabel", label.id);
    expect(list.ids).toEqual([board.t1]);
    expect(await list.after(set({ status: "doing" }))).toEqual([patched({ status: "doing" })]);
    expect(await list.after(set({ status: "closed" }))).toEqual([removed()]);
    expect(await list.after(set({ status: "open" }))).toEqual([added({ status: "open" })]);
    expect(await list.after((db) => db.task.delete({ where: { id: closed.id } }))).toEqual([]);
    expect(await list.after((db) => db.task.delete({ where: { id: board.t1 } }))).toEqual([
      removed(),
    ]);
  });

  it("holds no row whose column is null, as the page does", async () => {
    await h.prisma.task.update({ where: { id: board.t1 }, data: { notes: null } });
    const list = await open("noted", board.p1);
    expect(list.ids).toEqual([]);
    expect(await list.after(set({ notes: "hidden" }))).toEqual([]);
    expect(await list.after(set({ notes: "" }))).toEqual([added({ notes: "" })]);
    expect(await list.after(set({ notes: null }))).toEqual([removed()]);
  });
});
