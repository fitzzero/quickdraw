// Projections and entity subscriptions (RFC 0003 sections 4.3, 5.3, 6 and 9)
// through a real server against PGlite, asserting the exact replies and
// frames real socket clients receive, and what the framework reads.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { defineContract, entityRoom, nullable, query, type EntityFrame } from "../../index";
import { createHarness, pauseNext, type Harness } from "../../prisma/__tests__/harness";
import { createTestApp, emitWithAck, type TestApp } from "../../testing/index";
import { deferred } from "../__tests__/fixtures";
import { as, seedBoard, type Board } from "../access/__tests__/board";
import { inherit, MAX_ENTITY_IDS_PER_SOCKET, type Principal, type StorageAdapter } from "../index";
import { versionTime } from "../rev";
import {
  cardService,
  defineOpenTaskService,
  defineTaskService,
  projectContract,
  projectService,
  qd,
  receive,
  recordingStorage,
  sub,
  TASK_KEYS,
  taskEntity,
  type Gate,
} from "./__tests__/live";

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

/** The board's services on a test app: projects, tasks (with `options`) and cards. */
async function start(
  options: {
    readonly versionColumn?: "updatedAt";
    readonly gate?: Gate;
    readonly changeLog?: false;
  } = {},
) {
  const recorded = recordingStorage(h.storage);
  const { changeLog, ...task } = options;
  const app = await createTestApp({
    services: [projectService, defineTaskService(task), defineOpenTaskService(task), cardService],
    db: h.db,
    storage: recorded.storage,
    ...(changeLog === undefined ? {} : { changeLog }),
  });
  apps.push(app as unknown as TestApp);
  return { app, reads: recorded.reads };
}

type App = Awaited<ReturnType<typeof start>>["app"];

async function connect(app: App, principal: Principal) {
  const connection = await app.connect(principal);
  return { connection, frames: receive(connection) };
}

/** The tier rooms of a row that hold sockets on the server. */
function roomsOf(app: App, service: string, id: string): string[] {
  const levels = ["Read", "Moderate", "Admin"] as const;
  return levels
    .map((level) => entityRoom(service, id, level))
    .filter((room) => (app.server.io.sockets.adapter.rooms.get(room)?.size ?? 0) > 0);
}

describe("projections in method results", () => {
  it("sends only the projection's keys, with dates as ISO strings", async () => {
    const { app } = await start();
    const task = await app.as(as(board.ada)).taskService.get({ id: board.t1 });
    expect(Object.keys(task)).toEqual(TASK_KEYS);
    expect(task.updatedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(task).not.toHaveProperty("createdAt");
  });

  it("strips a field above the caller's level on the row", async () => {
    const { app } = await start();
    await h.prisma.task.update({ where: { id: board.t1 }, data: { notes: "secret" } });
    expect(await app.as(as(board.ada)).taskService.get({ id: board.t1 })).toMatchObject({
      notes: "secret",
    });
    expect(await app.as(as(board.cy)).taskService.get({ id: board.t1 })).not.toHaveProperty(
      "notes",
    );
    const admin = as(board.ed, { taskService: "Admin" });
    expect(await app.as(admin).taskService.get({ id: board.t1 })).toMatchObject({
      notes: "secret",
    });
  });

  it("strips each caller's copy after a share: all run, never inside it", async () => {
    const opened = deferred();
    const gate: Gate = { wait: opened.promise, runs: 0 };
    const { app } = await start({ gate });
    await h.prisma.task.update({ where: { id: board.t1 }, data: { notes: "secret" } });
    const admin = app.as(as(board.ada)).taskService.getShared({ id: board.t1 });
    const reader = app.as(as(board.cy)).taskService.getShared({ id: board.t1 });
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    opened.resolve();
    const [adminCopy, readerCopy] = await Promise.all([admin, reader]);
    expect(gate.runs).toBe(1);
    expect(adminCopy.notes).toBe("secret");
    expect(readerCopy).not.toHaveProperty("notes");
    expect(Object.keys(readerCopy)).toEqual(TASK_KEYS.filter((key) => key !== "notes"));
  });

  it("projects a mapped projection from the row its select reads", async () => {
    const { app } = await start();
    expect(await app.as(as(board.cy)).cardService.get({ id: board.t1 })).toEqual({
      id: board.t1,
      title: "T1",
      label: "open: T1",
    });
  });
});

describe("the per-socket cap (COLL-4)", () => {
  it(`holds at most ${MAX_ENTITY_IDS_PER_SOCKET} rows per socket`, async () => {
    await h.prisma.task.createMany({
      data: Array.from({ length: MAX_ENTITY_IDS_PER_SOCKET + 1 }, (_, n) => ({
        projectId: board.p2,
        title: `Cap ${n}`,
      })),
    });
    const tasks = await h.prisma.task.findMany({
      where: { title: { startsWith: "Cap " } },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    const ids = tasks.map((task) => task.id);
    const [last, ...rest] = [ids.pop() ?? "", ...ids];
    const { app } = await start();
    // A service-wide Admin reads every row without a policy read.
    const { connection } = await connect(app, as(board.ed, { taskService: "Admin" }));
    // In runs that fit the socket's lane (8 running, 64 waiting).
    for (let first = 0; first < rest.length; first += 4_000) {
      const batches = [];
      for (let at = first; at < Math.min(first + 4_000, rest.length); at += 500) {
        batches.push(sub(connection, "taskService", rest.slice(at, at + 500)));
      }
      for (const reply of await Promise.all(batches)) {
        expect(reply).toMatchObject({ ok: true });
        expect((reply as { r: { ok: boolean }[] }).r.every((result) => result.ok)).toBe(true);
      }
    }
    expect(await sub(connection, "taskService", [last])).toMatchObject({
      ok: false,
      e: { code: "CONFLICT" },
    });
    // A row held already is no more; one unsubscribed makes room.
    expect(await sub(connection, "taskService", [rest[0] ?? ""])).toMatchObject({
      ok: true,
      r: [{ ok: true }],
    });
    await connection.socket.emitWithAck("qd:unsub", { s: "taskService", ids: [rest[0]] });
    expect(await sub(connection, "taskService", [last])).toMatchObject({
      ok: true,
      r: [{ ok: true }],
    });
  }, 120_000);

  it("answers CONFLICT for each row batches running at once left no room for", async () => {
    await h.prisma.task.createMany({
      data: Array.from({ length: MAX_ENTITY_IDS_PER_SOCKET + 200 }, (_, n) => ({
        projectId: board.p2,
        title: `Cap ${n}`,
      })),
    });
    const tasks = await h.prisma.task.findMany({
      where: { title: { startsWith: "Cap " } },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    const ids = tasks.map((task) => task.id);
    const fill = ids.slice(0, MAX_ENTITY_IDS_PER_SOCKET - 400);
    const first = ids.slice(fill.length, fill.length + 300);
    const second = ids.slice(fill.length + 300);
    const { app } = await start();
    const { connection } = await connect(app, as(board.ed, { taskService: "Admin" }));
    for (let at = 0; at < fill.length; at += 4_000) {
      const batches = [];
      for (let from = at; from < Math.min(at + 4_000, fill.length); from += 500) {
        batches.push(sub(connection, "taskService", fill.slice(from, from + 500)));
      }
      await Promise.all(batches);
    }
    // Each batch passes the check before its read: the first is held at its read
    // while the second takes 300 of the 400 rows left.
    const pause = pauseNext(h.database, /^\s*SELECT\b[\s\S]*FROM\s+"public"\."Task"/iu);
    try {
      const firstReply = sub(connection, "taskService", first);
      await pause.reached;
      const secondReply = (await sub(connection, "taskService", second)) as {
        r: { ok: boolean }[];
      };
      expect(secondReply.r.every((result) => result.ok)).toBe(true);
      pause.release();
      const results = ((await firstReply) as { r: { ok: boolean; e?: { code: string } }[] }).r;
      expect(results.filter((result) => result.ok)).toHaveLength(100);
      const refused = first.filter((_, n) => results[n]?.e?.code === "CONFLICT");
      expect(refused).toHaveLength(200);
      expect(refused.flatMap((id) => roomsOf(app, "taskService", id))).toEqual([]);
    } finally {
      pause.restore();
    }
    const socket = app.server.io.sockets.sockets.get(connection.socket.id ?? "");
    expect(Object.keys(socket?.data.entities?.taskService ?? {})).toHaveLength(
      MAX_ENTITY_IDS_PER_SOCKET,
    );
  }, 120_000);
});

describe("qd:sub", () => {
  it("reads the row with a select of the projection's keys only", async () => {
    const { app, reads } = await start();
    const { connection } = await connect(app, as(board.ada));
    reads.length = 0;
    const reply = await sub(connection, "taskService", [board.t1]);
    expect(reply).toMatchObject({ ok: true, r: [{ ok: true, d: { id: board.t1, title: "T1" } }] });
    const fetch = reads.at(-1);
    expect(fetch?.model).toBe("task");
    expect(fetch?.args).toEqual({
      where: { id: { in: [board.t1] } },
      select: Object.fromEntries(TASK_KEYS.map((key) => [key, true])),
    });
  });

  it("authorizes, reads only the allowed rows, then joins: no room for a row it cannot read or that is missing", async () => {
    const { app, reads } = await start();
    const { connection } = await connect(app, as(board.cy));
    reads.length = 0;
    const reply = await sub(connection, "taskService", [board.t1, board.t2, "missing", board.t1]);
    expect(reply).toEqual({
      ok: true,
      r: [
        { ok: true, d: expect.objectContaining({ id: board.t1 }), rev: expect.any(Number) },
        { ok: false, e: { code: "FORBIDDEN", message: "Insufficient permissions" } },
        { ok: false, e: { code: "FORBIDDEN", message: "Insufficient permissions" } },
        { ok: true, d: expect.objectContaining({ id: board.t1 }), rev: expect.any(Number) },
      ],
    });
    // The access reads come first; the one row read asks for the allowed id only.
    const fetches = reads.filter(
      (read) => read.args.select !== undefined && "title" in (read.args.select as object),
    );
    expect(fetches).toEqual([
      { model: "task", args: expect.objectContaining({ where: { id: { in: [board.t1] } } }) },
    ]);
    expect(reads.indexOf(fetches[0] as (typeof reads)[number])).toBe(reads.length - 1);
    expect(roomsOf(app, "taskService", board.t1)).toEqual([
      entityRoom("taskService", board.t1, "Read"),
    ]);
    expect(roomsOf(app, "taskService", board.t2)).toEqual([]);
    expect(roomsOf(app, "taskService", "missing")).toEqual([]);
  });

  it("answers a missing row NOT_FOUND and joins no room, even for a service Admin", async () => {
    const { app } = await start();
    const { connection } = await connect(app, as(board.ed, { taskService: "Admin" }));
    expect(await sub(connection, "taskService", ["missing", board.t1])).toEqual({
      ok: true,
      r: [
        { ok: false, e: { code: "NOT_FOUND", message: "No such row" } },
        { ok: true, d: expect.objectContaining({ id: board.t1 }), rev: expect.any(Number) },
      ],
    });
    expect(roomsOf(app, "taskService", "missing")).toEqual([]);
    expect(roomsOf(app, "taskService", board.t1)).toEqual([
      entityRoom("taskService", board.t1, "Admin"),
    ]);
  });

  it("sends each subscriber the row for its tier, with dates as ISO strings", async () => {
    const { app } = await start();
    await h.prisma.task.update({ where: { id: board.t1 }, data: { notes: "secret" } });
    const admin = await connect(app, as(board.ada));
    const reader = await connect(app, as(board.cy));
    const forAdmin = (await sub(admin.connection, "taskService", [board.t1])) as {
      r: [{ d: Record<string, unknown>; rev: number }];
    };
    const forReader = (await sub(reader.connection, "taskService", [board.t1])) as {
      r: [{ d: Record<string, unknown>; rev: number }];
    };
    expect(Object.keys(forAdmin.r[0].d)).toEqual(TASK_KEYS);
    expect(forAdmin.r[0].d.notes).toBe("secret");
    expect(forAdmin.r[0].d.updatedAt).toEqual(expect.stringMatching(/Z$/));
    expect(Object.keys(forReader.r[0].d)).toEqual(TASK_KEYS.filter((key) => key !== "notes"));
    // A read claims the last revision rather than taking one: no flush ran in between.
    expect(forReader.r[0].rev).toBe(forAdmin.r[0].rev);
  });

  it("refuses a batch of more than 500 ids, a malformed frame, an anonymous socket and an unknown service", async () => {
    const { app } = await start();
    const { connection } = await connect(app, as(board.ada));
    const ids = Array.from({ length: 501 }, (_, index) => `t${index}`);
    expect(await sub(connection, "taskService", ids)).toEqual({
      ok: false,
      e: {
        code: "VALIDATION",
        message: "A qd:sub frame names at most 500 ids",
        data: { issues: [{ path: ["ids"], message: "A qd:sub frame names at most 500 ids" }] },
      },
    });
    expect(await sub(connection, "taskService", ids.slice(0, 500))).toMatchObject({ ok: true });
    expect(await sub(connection, "taskService", [board.t1], [1, 2])).toMatchObject({
      ok: false,
      e: { code: "VALIDATION", data: { issues: [{ path: ["revs"] }] } },
    });
    expect(await sub(connection, "nothingService", [board.t1])).toMatchObject({
      ok: false,
      e: { code: "NOT_FOUND" },
    });
    const anonymous = await app.connect(null);
    expect(await sub(anonymous, "taskService", [board.t1])).toMatchObject({
      ok: false,
      e: { code: "UNAUTHENTICATED" },
    });
  });
});

describe("frames after a flush", () => {
  it("sends a raw db.task.update as a patch of the changed fields only", async () => {
    const { app } = await start();
    const { connection, frames } = await connect(app, as(board.ada));
    await sub(connection, "taskService", [board.t1]);
    await app.as(as(board.ada)).taskService.rename({ id: board.t1, title: "Renamed" });
    await frames.settle();
    expect(frames.entity).toEqual([
      { t: "p", s: "taskService", id: board.t1, rev: expect.any(Number), d: { title: "Renamed" } },
    ]);
  });

  it("adds the version column to a patch, since tracked writes do not report it", async () => {
    const { app } = await start({ versionColumn: "updatedAt" });
    const { connection, frames } = await connect(app, as(board.ada));
    await sub(connection, "taskService", [board.t1]);
    await app.as(as(board.ada)).taskService.rename({ id: board.t1, title: "Renamed" });
    await frames.settle();
    const updated = await h.prisma.task.findUniqueOrThrow({ where: { id: board.t1 } });
    expect(frames.entity).toEqual([
      {
        t: "p",
        s: "taskService",
        id: board.t1,
        rev: expect.any(Number),
        d: { title: "Renamed", updatedAt: updated.updatedAt.toISOString() },
      },
    ]);
  });

  it("sends concurrent flushes in revision order, so a client merging newer patches keeps both", async () => {
    // The title patch's read is slow, as a pool's slower connection would be.
    const slow: StorageAdapter = Object.freeze({
      ...h.storage,
      findMany: async (model: string, args?: Readonly<Record<string, unknown>>) => {
        const select = (args?.select ?? {}) as Record<string, unknown>;
        if (model === "task" && select.title === true && select.status === undefined) {
          await new Promise((resolve) => {
            setTimeout(resolve, 50);
          });
        }
        return await h.storage.findMany(model, args);
      },
    });
    const app = await createTestApp({
      services: [projectService, defineTaskService(), cardService],
      db: h.db,
      storage: slow,
    });
    apps.push(app as unknown as TestApp);
    const { connection, frames } = await connect(app as unknown as App, as(board.ada));
    await sub(connection, "taskService", [board.t1]);
    const caller = app.as(as(board.ada)).taskService;
    await Promise.all([
      caller.rename({ id: board.t1, title: "New title" }),
      new Promise((resolve) => {
        setTimeout(resolve, 5);
      }).then(() => caller.setStatus({ id: board.t1, status: "done" })),
    ]);
    await frames.settle();
    const revs = frames.entity.map((frame) => frame.rev);
    expect(revs).toEqual([...revs].sort((a, b) => a - b));
    let held: Record<string, unknown> & { rev: number } = { rev: 0, title: "T1", status: "open" };
    for (const frame of frames.entity) {
      if (frame.t === "p" && frame.rev > held.rev) {
        held = { ...held, ...(frame.d as object), rev: frame.rev };
      }
    }
    expect(held).toMatchObject({ title: "New title", status: "done" });
  });

  it("sends ten updates in one call as one frame", async () => {
    const { app } = await start();
    const { connection, frames } = await connect(app, as(board.ada));
    await sub(connection, "taskService", [board.t1]);
    await app.as(as(board.ada)).taskService.renameTenTimes({ id: board.t1 });
    await frames.settle();
    expect(frames.entity).toEqual([
      expect.objectContaining({ t: "p", id: board.t1, d: { title: "Round 10" } }),
    ]);
  });

  it("sends a row created again as u, never a patch, and a delete as r", async () => {
    const { app } = await start();
    const { connection, frames } = await connect(app, as(board.ada));
    await sub(connection, "taskService", [board.t1]);
    await app.as(as(board.ada)).taskService.recreate({ id: board.t1 });
    await app.as(as(board.ada)).taskService.touch({ id: board.t1 });
    await app.as(as(board.ada)).taskService.remove({ id: board.t1 });
    await frames.settle();
    const [created, touched, removed] = frames.entity;
    expect(created).toMatchObject({ t: "u", id: board.t1, d: { title: "Recreated" } });
    expect(Object.keys(created?.t === "u" ? (created.d as object) : {})).toEqual(TASK_KEYS);
    expect(touched).toMatchObject({ t: "u", id: board.t1 });
    expect(removed).toEqual({ t: "r", s: "taskService", id: board.t1, rev: expect.any(Number) });
    expect(frames.entity).toHaveLength(3);
    expect(
      (removed?.rev ?? 0) > (touched?.rev ?? 0) && (touched?.rev ?? 0) > (created?.rev ?? 0),
    ).toBe(true);
  });

  it("sends a change to a mapped projection as u, and the same write as p to a plain one", async () => {
    const { app } = await start();
    const { connection, frames } = await connect(app, as(board.cy));
    await sub(connection, "taskService", [board.t1]);
    await sub(connection, "cardService", [board.t1]);
    await app.as(as(board.ada)).taskService.setStatus({ id: board.t1, status: "done" });
    await frames.settle();
    expect(frames.entity).toEqual(
      expect.arrayContaining([
        { t: "p", s: "taskService", id: board.t1, rev: expect.any(Number), d: { status: "done" } },
        {
          t: "u",
          s: "cardService",
          id: board.t1,
          rev: expect.any(Number),
          d: { id: board.t1, title: "T1", label: "done: T1" },
        },
      ]),
    );
    expect(frames.entity).toHaveLength(2);
  });

  it("sends the parent row again when a child declares affects", async () => {
    const { app } = await start();
    const { connection, frames } = await connect(app, as(board.ada));
    await sub(connection, "taskService", [board.t1]);
    const child = await app.as(as(board.ada)).taskService.addChild({ parentTaskId: board.t1 });
    await frames.settle();
    expect(frames.entity).toEqual([
      expect.objectContaining({ t: "u", s: "taskService", id: board.t1 }),
    ]);
    frames.clear();
    await sub(connection, "taskService", [child]);
    await app.as(as(board.ada)).taskService.rename({ id: child, title: "Renamed child" });
    await frames.settle();
    expect(frames.entity).toEqual([
      expect.objectContaining({ t: "p", id: child, d: { title: "Renamed child" } }),
      expect.objectContaining({ t: "u", id: board.t1 }),
    ]);
  });

  it("strips frames per tier: a field above a subscriber's level never reaches it", async () => {
    const { app } = await start();
    const admin = await connect(app, as(board.ada));
    const reader = await connect(app, as(board.cy));
    await sub(admin.connection, "taskService", [board.t1]);
    await sub(reader.connection, "taskService", [board.t1]);
    await app.as(as(board.ada)).taskService.setNotes({ id: board.t1, notes: "secret" });
    await app.as(as(board.ada)).taskService.touch({ id: board.t1 });
    await Promise.all([admin.frames.settle(), reader.frames.settle()]);
    expect(admin.frames.entity).toEqual([
      expect.objectContaining({ t: "p", d: { notes: "secret" } }),
      expect.objectContaining({ t: "u", d: expect.objectContaining({ notes: "secret" }) }),
    ]);
    // The patch held only notes, so the reader gets nothing for it.
    expect(reader.frames.entity).toEqual([expect.objectContaining({ t: "u" })]);
    expect(reader.frames.entity[0]).not.toHaveProperty("d.notes");
  });

  it("stops sending after qd:unsub", async () => {
    const { app } = await start();
    const { connection, frames } = await connect(app, as(board.ada));
    await sub(connection, "taskService", [board.t1]);
    expect(
      await connection.socket.emitWithAck("qd:unsub", { s: "taskService", ids: [board.t1] }),
    ).toEqual({ ok: true });
    await app.as(as(board.ada)).taskService.rename({ id: board.t1, title: "Unseen" });
    await frames.settle();
    expect(frames.entity).toEqual([]);
    expect(roomsOf(app, "taskService", board.t1)).toEqual([]);
  });
});

describe("statements", () => {
  it("reads nothing for a flush without subscribers, and once per service with them", async () => {
    const { app, reads } = await start();
    reads.length = 0;
    await app.as(as(board.ada)).taskService.renameTenTimes({ id: board.t1 });
    expect(reads).toEqual([]);
    const { connection } = await connect(app, as(board.ada));
    await sub(connection, "taskService", [board.t1, board.t2]);
    await sub(connection, "cardService", [board.t1]);
    reads.length = 0;
    await app.as(as(board.ada)).taskService.renameTenTimes({ id: board.t1 });
    expect(reads.map((read) => read.model)).toEqual(["task", "task"]);
    reads.length = 0;
    await app.as(as(board.ada)).taskService.remove({ id: board.t2 });
    expect(reads).toEqual([]);
  });

  it("counts the statements of a subscribe batch", async () => {
    const { app, reads } = await start({ versionColumn: "updatedAt" });
    const { connection } = await connect(app, as(board.cy));
    for (const service of ["openTaskService", "taskService"]) {
      reads.length = 0;
      const first = (await sub(connection, service, [board.t1, board.t2])) as {
        r: [{ rev: number }];
      };
      // Task rows (projectId), project rows (acl, owner), memberships, then the one row read.
      const models = ["task", "project", "projectMember", "task"];
      expect(reads.map((read) => read.model)).toEqual(models);
      const whole = reads.at(-1)?.args.select;
      reads.length = 0;
      await sub(connection, service, [board.t1], [first.r[0].rev]);
      // The same access reads, then one narrow read of the version column and no row read, or,
      // when the row's fields depend on the level, the row alone.
      expect(reads.map((read) => read.model)).toEqual(models);
      const narrow = { id: true, updatedAt: true };
      expect(reads.at(-1)?.args.select).toEqual(service === "openTaskService" ? narrow : whole);
    }
  });
});

describe("not modified", () => {
  it("answers a held revision from the change log, until a flush touches the row", async () => {
    const { app } = await start();
    const { connection } = await connect(app, as(board.ada));
    const first = (await sub(connection, "openTaskService", [board.t1])) as {
      r: [{ rev: number }];
    };
    const held = first.r[0].rev;
    expect(await sub(connection, "openTaskService", [board.t1], [held])).toEqual({
      ok: true,
      r: [{ ok: true, nm: true, rev: expect.any(Number) }],
    });
    expect(await sub(connection, "openTaskService", [board.t1], [held - 60_000])).toMatchObject({
      r: [{ ok: true, d: { id: board.t1 } }],
    });
    await app.as(as(board.ada)).taskService.rename({ id: board.t1, title: "Changed" });
    expect(await sub(connection, "openTaskService", [board.t1], [held])).toMatchObject({
      r: [{ ok: true, d: { title: "Changed" } }],
    });
  });

  it("sends a write that sets a value back after a concurrent change, and never answers its holder nm", async () => {
    const { app } = await start();
    const { connection, frames } = await connect(app, as(board.cy));
    const first = (await sub(connection, "openTaskService", [board.t1])) as {
      r: [{ rev: number; d: { status: string } }];
    };
    expect(first.r[0].d.status).toBe("open");
    // The re-ensuring write reads "open" first; its UPDATE waits while another unit sets "done".
    const pause = pauseNext(h.database, /^\s*UPDATE\s+"public"\."Task"/iu);
    try {
      const reEnsure = app.server.dispatcher.run(() =>
        h.db.task.update({ where: { id: board.t1 }, data: { status: "open" } }),
      );
      await pause.reached;
      await app.server.dispatcher.run(() =>
        h.db.task.update({ where: { id: board.t1 }, data: { status: "done" } }),
      );
      pause.release();
      await reEnsure;
    } finally {
      pause.restore();
    }
    await frames.settle();
    expect((await h.prisma.task.findUniqueOrThrow({ where: { id: board.t1 } })).status).toBe(
      "open",
    );
    const statusOf = (frame: EntityFrame): unknown =>
      frame.t === "r" ? undefined : (frame.d as { readonly status?: unknown }).status;
    // The subscriber ends where the database does: "done", then "open" again.
    expect(frames.entity.map(statusOf)).toEqual(["done", "open"]);
    const [done, open] = frames.entity;
    const again = await connect(app, as(board.cy));
    expect(
      await sub(again.connection, "openTaskService", [board.t1], [open?.rev ?? null]),
    ).toMatchObject({ r: [{ ok: true, nm: true }] });
    // A holder of the "done" frame alone is sent the row the database holds.
    expect(
      await sub(again.connection, "openTaskService", [board.t1], [done?.rev ?? null]),
    ).toMatchObject({ r: [{ ok: true, d: { status: "open" } }] });
  });

  it("answers from the version column when the service declares one", async () => {
    const { app } = await start({ versionColumn: "updatedAt", changeLog: false });
    const { connection } = await connect(app, as(board.ada));
    const row = await h.prisma.task.findUniqueOrThrow({ where: { id: board.t1 } });
    // A version column's time compares with revisions in microseconds.
    const at = row.updatedAt.getTime() * 1000;
    expect(await sub(connection, "openTaskService", [board.t1], [at])).toMatchObject({
      r: [{ ok: true, nm: true }],
    });
    expect(await sub(connection, "openTaskService", [board.t1], [at - 1])).toMatchObject({
      r: [{ ok: true, d: { id: board.t1 } }],
    });
  });

  it("answers a query returning one projection row nm while the row's version is current", async () => {
    const { app } = await start();
    const call = (v?: number) =>
      app.server.dispatcher.call({
        service: "openTaskService",
        method: "get",
        input: { id: board.t1 },
        principal: as(board.ada),
        transport: "internal",
        ...(v === undefined ? {} : { v }),
      });
    const first = await call();
    expect(first).toMatchObject({ ok: true, data: { id: board.t1 }, version: expect.any(Number) });
    const version = first.ok && first.notModified !== true ? (first.version as number) : 0;
    expect(await call(version)).toEqual({ ok: true, notModified: true, version });
    await app.as(as(board.ada)).taskService.rename({ id: board.t1, title: "Changed" });
    expect(await call(version)).toMatchObject({ ok: true, data: { title: "Changed" } });
  });

  it("gives no version to a query that returns another row than its input's id", async () => {
    // The latest task of project `id`: keyed by a project, it returns a task.
    const latestContract = defineContract("latestService", {
      entity: taskEntity,
      methods: {
        latestIn: query({ input: z.object({ id: z.string() }), output: nullable("entity") }),
        task: query({ input: z.object({ id: z.string() }), output: nullable("entity") }),
      },
    });
    const latestService = qd.defineService(latestContract, {
      model: "task",
      access: inherit({ from: projectContract, via: "projectId" }),
      methods: {
        latestIn: {
          access: { scope: "Read", of: projectContract, id: "id" },
          // id names a project, which the scope form checks, not a task
          rowless: true,
          handler: ({ input, db }) =>
            db.task.findFirst({ where: { projectId: input.id }, orderBy: { createdAt: "desc" } }),
        },
        task: {
          access: { entry: "Read" },
          handler: ({ input, db }) => db.task.findUnique({ where: { id: input.id } }),
        },
      },
    });
    const app = await createTestApp({
      services: [projectService, defineTaskService(), latestService],
      db: h.db,
    });
    apps.push(app as unknown as TestApp);
    const call = (method: "latestIn" | "task", id: string, v?: number) =>
      app.server.dispatcher.call({
        service: "latestService",
        method,
        input: { id },
        principal: as(board.ada),
        transport: "internal",
        ...(v === undefined ? {} : { v }),
      });
    const first = await call("latestIn", board.p1);
    expect(first).toEqual({ ok: true, data: expect.objectContaining({ title: "T1" }) });
    await app.server.dispatcher.run(() =>
      h.db.task.create({
        data: { projectId: board.p1, title: "Newer", createdAt: new Date(Date.now() + 60_000) },
      }),
    );
    expect(await call("latestIn", board.p1)).toMatchObject({ data: { title: "Newer" } });
    // A query returning row `id` itself still gets its version, and "not modified".
    const own = await call("task", board.t1);
    expect(own).toMatchObject({ ok: true, version: expect.any(Number) });
    const version = own.ok && own.notModified !== true ? (own.version as number) : 0;
    expect(await call("task", board.t1, version)).toEqual({ ok: true, notModified: true, version });
  });

  it("answers not modified only for a row the method's form checked (ACCESS-6)", async () => {
    // A policy-less service: the rowless check needs a policy, so a scope
    // form keyed by projectId can still take a task's id.
    const scopedContract = defineContract("scopedTaskService", {
      entity: taskEntity,
      methods: {
        inProject: query({
          input: z.object({ projectId: z.string(), id: z.string() }),
          output: nullable("entity"),
        }),
        anyTask: query({ input: z.object({ id: z.string() }), output: nullable("entity") }),
      },
    });
    const scopedService = qd.defineService(scopedContract, {
      model: "task",
      versionColumn: "updatedAt",
      methods: {
        inProject: {
          access: { scope: "Read", of: projectContract, id: "projectId" },
          handler: ({ input, db }) =>
            db.task.findFirst({ where: { id: input.id, projectId: input.projectId } }),
        },
        anyTask: {
          access: "authenticated",
          rowless: true,
          handler: ({ input, db }) => db.task.findUnique({ where: { id: input.id } }),
        },
      },
    });
    const app = await createTestApp({ services: [projectService, scopedService], db: h.db });
    apps.push(app as unknown as TestApp);
    const v = versionTime(
      (await h.prisma.task.findUniqueOrThrow({ where: { id: board.t1 } })).updatedAt,
    );
    const call = (principal: Principal, method: "inProject" | "anyTask", input: object) =>
      app.server.dispatcher.call({
        service: "scopedTaskService",
        method,
        input,
        principal,
        transport: "internal",
        v,
      });
    // ed reads P2: T1 is not in it, and its version says nothing of T1.
    expect(await call(as(board.ed), "inProject", { projectId: board.p2, id: board.t1 })).toEqual({
      ok: true,
      data: null,
    });
    const ada = await call(as(board.ada), "inProject", { projectId: board.p1, id: board.t1 });
    expect(ada).toEqual({ ok: true, data: expect.objectContaining({ id: board.t1 }) });
    // A rowless method keeps it, and so does a service-wide Admin.
    expect(await call(as(board.ed), "anyTask", { id: board.t1 })).toEqual({
      ok: true,
      notModified: true,
      version: v,
    });
    expect(
      await call(as(board.ed, { scopedTaskService: "Admin" }), "inProject", {
        projectId: board.p2,
        id: board.t1,
      }),
    ).toEqual({ ok: true, notModified: true, version: v });
  });

  it("keeps not modified for rowless only under a form that checks no row (ACCESS-6)", async () => {
    // On a service with a policy, the scope form keyed by projectId must say
    // rowless: it narrows in its handler, so a version would still tell ed of T1.
    const policedContract = defineContract("policedTaskService", {
      entity: taskEntity,
      methods: {
        inProject: query({
          input: z.object({ projectId: z.string(), id: z.string() }),
          output: nullable("entity"),
        }),
        own: query({ input: z.object({ id: z.string() }), output: nullable("entity") }),
      },
    });
    const policedService = qd.defineService(policedContract, {
      model: "task",
      access: inherit({ from: projectContract, via: "projectId" }),
      versionColumn: "updatedAt",
      methods: {
        inProject: {
          access: { scope: "Read", of: projectContract, id: "projectId" },
          rowless: true,
          handler: ({ input, db }) =>
            db.task.findFirst({ where: { id: input.id, projectId: input.projectId } }),
        },
        // A scope form on the service's own rows by id checks the row id names.
        own: {
          access: { scope: "Read", of: policedContract, id: "id" },
          handler: ({ input, db }) => db.task.findUnique({ where: { id: input.id } }),
        },
      },
    });
    const app = await createTestApp({ services: [projectService, policedService], db: h.db });
    apps.push(app as unknown as TestApp);
    const v = versionTime(
      (await h.prisma.task.findUniqueOrThrow({ where: { id: board.t1 } })).updatedAt,
    );
    const call = (principal: Principal, method: "inProject" | "own", input: object) =>
      app.server.dispatcher.call({
        service: "policedTaskService",
        method,
        input,
        principal,
        transport: "internal",
        v,
      });
    expect(await call(as(board.ed), "inProject", { projectId: board.p2, id: board.t1 })).toEqual({
      ok: true,
      data: null,
    });
    expect(await call(as(board.ada), "own", { id: board.t1 })).toEqual({
      ok: true,
      notModified: true,
      version: v,
    });
  });

  it("gives no version without a change log or version column", async () => {
    const { app } = await start({ changeLog: false });
    const result = await app.server.dispatcher.call({
      service: "openTaskService",
      method: "get",
      input: { id: board.t1 },
      principal: as(board.ada),
      transport: "internal",
    });
    expect(result).toEqual({ ok: true, data: expect.objectContaining({ id: board.t1 }) });
  });
});

describe("a row whose fields depend on the level, asked for again", () => {
  const roleOf = async (app: App, role: string) =>
    await app
      .as(as(board.ada))
      .projectService.setRole({ projectId: board.p1, userId: board.cy, role });

  it.each([
    { from: "Admin", to: "Read", versionColumn: undefined },
    { from: "Read", to: "Admin", versionColumn: undefined },
    { from: "Admin", to: "Read", versionColumn: "updatedAt" },
    { from: "Read", to: "Admin", versionColumn: "updatedAt" },
  ] as const)(
    "has the fields of the level it has now: $from, then $to, versions from $versionColumn",
    async ({ from, to, versionColumn }) => {
      const { app } = await start({ versionColumn });
      await roleOf(app, from);
      const { connection } = await connect(app, as(board.cy));
      const read = (reply: unknown) => (reply as { r: [{ rev: number; d: object }] }).r[0];
      const first = read(await sub(connection, "taskService", [board.t1]));
      expect("notes" in first.d).toBe(from === "Admin");
      await emitWithAck(connection.socket, "qd:unsub", { s: "taskService", ids: [board.t1] });
      await roleOf(app, to);

      const again = read(await sub(connection, "taskService", [board.t1], [first.rev]));
      expect("notes" in again.d).toBe(to === "Admin");
      // The same after a lost connection, with nothing said meanwhile.
      connection.close();
      await roleOf(app, from);
      const back = await connect(app, as(board.cy));
      const late = read(await sub(back.connection, "taskService", [board.t1], [again.rev]));
      expect("notes" in late.d).toBe(from === "Admin");
    },
  );

  it("comes whole from a query too, which gives it no version", async () => {
    const { app } = await start();
    const get = (v?: number) =>
      app.server.dispatcher.call({
        service: "taskService",
        method: "get",
        input: { id: board.t1 },
        principal: as(board.cy),
        transport: "internal",
        ...(v === undefined ? {} : { v }),
      });
    await roleOf(app, "Admin");
    expect(await get()).toEqual({ ok: true, data: expect.objectContaining({ notes: null }) });
    await roleOf(app, "Read");
    // Whatever version the caller names.
    const { version } = (await app.server.dispatcher.call({
      service: "openTaskService",
      method: "get",
      input: { id: board.t1 },
      principal: as(board.cy),
      transport: "internal",
    })) as { version: number };
    const now = await get(version);
    expect(now).toEqual({ ok: true, data: expect.objectContaining({ title: "T1" }) });
    expect(now).not.toHaveProperty("data.notes");
  });
});
