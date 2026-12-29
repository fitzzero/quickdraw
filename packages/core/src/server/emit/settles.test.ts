// A subscribe answers with what holds when it answers: access that changes
// while it runs is settled before the page hears (`subscribe.ts`,
// `../collections/subscribe.ts`, `../realtime/streamSubscribe.ts`), through a
// real server against PGlite. A test says what happens at each of the
// subscribe's own reads: after the read, and before the subscribe has it.
//
//                    owner   members                 its rows
//   P1               ada     bo: Moderate, cy: Read  T1, T3, the label L on T1
//   P2               ed      bo: Read                -

import { AsyncLocalStorage } from "node:async_hooks";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { applyEntityFrame, applyEntityResult, type EntityEntry } from "../../client/live/entities";
import { defineContract, via, type EntityFrame, type EntityResult } from "../../index";
import { createHarness, type Harness } from "../../prisma/__tests__/harness";
import { createTestApp, emitWithAck, type TestApp } from "../../testing/index";
import { deferred, type Deferred } from "../__tests__/fixtures";
import { as, seedBoard, type Board } from "../access/__tests__/board";
import { inherit } from "../index";
import { settle } from "../realtime/__tests__/fixture";
import {
  isTaskRowRead,
  projectContract,
  projectService,
  qd,
  recordingStorage,
} from "./__tests__/live";

const labelContract = defineContract("labelService", {
  entity: z.object({ id: z.string(), projectId: z.string(), name: z.string() }),
});

const labelService = qd.defineService(labelContract, {
  model: "label",
  access: inherit({ from: projectContract, via: "projectId" }),
  methods: {},
});

const deskContract = defineContract("deskService", {
  entity: z.object({ id: z.string(), title: z.string(), notes: z.string().nullable() }),
  fields: { notes: "Admin" },
  collections: {
    byLabel: {
      scope: via({ model: "taskLabel", entry: "taskId", scope: "labelId" }),
      item: "entity",
      order: [["id", "asc"]],
    },
  },
  streams: {
    feed: { item: z.string(), scope: "labelId", access: { scope: "Read", of: labelContract } },
  },
});

type Step = () => Promise<unknown>;

let h: Harness;
let board: Board;
let label: string;
let t3: string;
/** What happens at each own read of the subscribe under test, in order: of the members, or of rows. */
let steps: (Step | undefined)[];
/** What the subscribe read, in order. */
let own: ("members" | "rows")[];
/** What happens while the stream's service computes a seed. */
let atSeed: Step | undefined;
const apps: TestApp[] = [];

/** Set while a change runs: its reads are not the subscribe's, and wait for the gate when it has one. */
const change = new AsyncLocalStorage<{ readonly gate?: Deferred<void> }>();

const deskService = qd.defineService(deskContract, {
  model: "task",
  access: inherit({ from: projectContract, via: "projectId" }),
  collections: { byLabel: { anchor: labelContract } },
  streams: {
    feed: {
      seed: async () => {
        await atSeed?.();
        return ["now"];
      },
    },
  },
  methods: {},
});

beforeAll(async () => {
  h = await createHarness();
}, 60_000);

afterAll(async () => {
  await h.close();
});

beforeEach(async () => {
  await h.database.reset();
  board = await seedBoard(h.prisma);
  await h.prisma.projectMember.create({
    data: { projectId: board.p2, userId: board.bo, role: "Read" },
  });
  label = (await h.prisma.label.create({ data: { projectId: board.p1, name: "L" } })).id;
  await h.prisma.taskLabel.create({ data: { taskId: board.t1, labelId: label } });
  t3 = (await h.prisma.task.create({ data: { projectId: board.p1, title: "T3" } })).id;
  steps = [];
  own = [];
  atSeed = undefined;
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map(async (app) => await app.close()));
});

async function serve() {
  const { storage } = recordingStorage(h.storage, async (read) => {
    const members = read.model === "projectMember";
    if (!members && !isTaskRowRead(read)) {
      return;
    }
    const running = change.getStore();
    if (running !== undefined) {
      await (members ? running.gate?.promise : undefined);
      return;
    }
    own.push(members ? "members" : "rows");
    await steps.shift()?.();
  });
  const app = await createTestApp({
    services: [projectService, labelService, deskService],
    db: h.db,
    storage,
  });
  apps.push(app as unknown as TestApp);
  /** A tracked write, through with all it does to subscriptions, unless its checks wait for `gate`. */
  const write =
    (fn: () => Promise<unknown>, gate?: Deferred<void>): Step =>
    async () =>
      await change.run({ gate }, async () => await app.server.dispatcher.run(fn));
  const member = (projectId: string, userId = board.bo) => ({
    where: { projectId_userId: { projectId, userId } },
  });
  return {
    app,
    write,
    role: (role: string, userId?: string, gate?: Deferred<void>) =>
      write(() => h.db.projectMember.update({ ...member(board.p1, userId), data: { role } }), gate),
    leaves: (projectId: string, gate?: Deferred<void>) =>
      write(() => h.db.projectMember.delete(member(projectId)), gate),
    moves: (projectId: string) =>
      write(() => h.db.task.update({ where: { id: board.t1 }, data: { projectId } })),
    titled: (title: string) =>
      write(() => h.db.task.update({ where: { id: board.t1 }, data: { title } })),
  };
}

type Served = Awaited<ReturnType<typeof serve>>;

interface Row {
  readonly title?: string;
  readonly notes?: string | null;
}

/** Bo's page: what it hears, and what it shows of T1 by the client's own rules. */
async function openPage({ app }: Served) {
  const { socket } = await app.connect(as(board.bo));
  const heard: (readonly [string, unknown])[] = [];
  for (const event of ["qd:e", "qd:c", "qd:stream", "qd:revoked"]) {
    socket.on(event, (frame: unknown) => heard.push([event, frame]));
  }
  let entry: EntityEntry<Row> | undefined;
  socket.on("qd:e", (frame: EntityFrame<Row>) => {
    ({ entry } = applyEntityFrame(entry, frame));
  });
  return {
    socket,
    heard,
    shows: () => entry?.data,
    rooms: () =>
      [...(app.server.io.sockets.sockets.get(socket.id ?? "")?.rooms ?? [])].filter((room) =>
        room.startsWith("qd:"),
      ),
    /** Asks for the rows, T1 first; resolves with whether each is given, or why not. */
    async sub(ids = [board.t1]): Promise<(string | undefined)[]> {
      const reply = (await emitWithAck(socket, "qd:sub", { s: "deskService", ids })) as {
        readonly r: readonly EntityResult<Row>[];
      };
      const [first] = reply.r;
      if (first !== undefined) {
        ({ entry } = applyEntityResult(entry, first, undefined));
      }
      return reply.r.map((result) => (result.ok ? "given" : result.e.code));
    },
    unsub: () => emitWithAck(socket, "qd:unsub", { s: "deskService", ids: [board.t1] }),
  };
}

describe("a subscribe to rows answers with what holds when it answers", () => {
  it("a row that moved, and was lost where it went", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    steps = [
      undefined,
      // Written once it was read: it is read again, in its room already.
      desk.titled("New"),
      // Somebody else's role: access is checked again.
      desk.role("Moderate", board.cy),
      // T1 moves to P2, where bo reads: the change records it there.
      desk.moves(board.p2),
      desk.leaves(board.p2),
    ];
    expect(await page.sub([board.t1, t3])).toEqual(["FORBIDDEN", "given"]);
    expect(steps).toEqual([]);
    expect(page.shows()).toBeUndefined();
    expect(page.rooms()).toEqual([`qd:e:deskService:${t3}@Moderate`]);
  });

  it("a row it finds lost before the change that took it has checked", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    const gate = deferred();
    let left: Promise<unknown> | undefined;
    steps = [
      undefined,
      desk.titled("New"),
      desk.role("Moderate", board.cy),
      desk.moves(board.p2),
      async () => {
        left = desk.leaves(board.p2, gate)();
        await vi.waitFor(async () => {
          expect(await h.prisma.projectMember.count({ where: { userId: board.bo } })).toBe(1);
        });
        // Its flush has begun: it is heard, and its check waits.
        await settle(page);
      },
    ];
    expect(await page.sub([board.t1, t3])).toEqual(["FORBIDDEN", "given"]);
    expect(page.rooms()).toEqual([`qd:e:deskService:${t3}@Moderate`]);
    gate.resolve();
    await left;
    await settle(page);
    expect(page.heard.filter(([event]) => event === "qd:revoked")).toEqual([]);
  });

  it("the fields of its level, when a frame for the level before came first", async () => {
    const desk = await serve();
    await desk.role("Admin")();
    const page = await openPage(desk);
    await page.sub();
    expect(page.shows()).toHaveProperty("notes");
    const gate = deferred();
    let lowered: Promise<unknown> | undefined;
    steps = [
      undefined,
      desk.titled("New"),
      async () => {
        await desk.titled("Newer")();
        lowered = desk.role("Read", undefined, gate)();
        await vi.waitFor(async () => {
          const { role } = await h.prisma.projectMember.findFirstOrThrow({
            where: { projectId: board.p1, userId: board.bo },
          });
          expect(role).toBe("Read");
        });
        await settle(page);
      },
    ];
    expect(await page.sub()).toEqual(["given"]);
    gate.resolve();
    await lowered;
    await settle(page);
    expect(page.rooms()).toEqual([`qd:e:deskService:${board.t1}@Read`]);
    expect(page.shows()).toMatchObject({ title: "Newer" });
    expect(page.shows()).not.toHaveProperty("notes");
  });

  it("the fields of its level, for a page that had the row and was sent it for another", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    await page.sub();
    const gate = deferred();
    let lowered: Promise<unknown> | undefined;
    steps = [
      undefined,
      async () => {
        await desk.role("Admin")();
        lowered = desk.role("Read", undefined, gate)();
        await vi.waitFor(async () => {
          expect(await h.prisma.projectMember.count({ where: { role: "Admin" } })).toBe(0);
        });
        await settle(page);
        expect(page.shows()).toHaveProperty("notes");
      },
    ];
    expect(await page.sub()).toEqual(["given"]);
    gate.resolve();
    await lowered;
    await settle(page);
    expect(page.rooms()).toEqual([`qd:e:deskService:${board.t1}@Read`]);
    expect(page.shows()).toMatchObject({ title: "T1" });
    expect(page.shows()).not.toHaveProperty("notes");
  });

  it("a row the page let go of meanwhile", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    steps = [
      undefined,
      async () => {
        await page.unsub();
        await desk.leaves(board.p1)();
      },
    ];
    expect(await page.sub()).toEqual(["FORBIDDEN"]);
    expect(page.rooms()).toEqual([]);
  });

  it("and sends no frame for a level it lost while the row was read", async () => {
    const desk = await serve();
    await desk.role("Admin")();
    const page = await openPage(desk);
    const noted = desk.write(() =>
      h.db.task.update({ where: { id: board.t1 }, data: { notes: "for Admins" } }),
    );
    steps = [undefined, desk.role("Read"), noted];
    expect(await page.sub()).toEqual(["given"]);
    await settle(page);
    expect(own.slice(0, 3)).toEqual(["members", "rows", "members"]);
    expect(page.heard).toEqual([]);
    expect(page.shows()).not.toHaveProperty("notes");
  });
});

describe("a subscribe to a list answers with what holds when it answers", () => {
  const list = async (page: Awaited<ReturnType<typeof openPage>>) =>
    await emitWithAck(page.socket, "qd:col:sub", { s: "deskService", c: "byLabel", scope: label });

  it("a list that was recorded anew, and lost while its page was read again", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    // Whoever cy is meanwhile, access is checked again.
    const other = (role: string) => desk.role(role, board.cy);
    steps = [
      undefined,
      other("Moderate"),
      other("Read"),
      other("Moderate"),
      other("Read"),
      async () => {
        await desk.titled("New")();
        await desk.write(() =>
          h.db.label.update({ where: { id: label }, data: { projectId: board.p2 } }),
        )();
      },
      desk.leaves(board.p2),
    ];
    expect(await list(page)).toMatchObject({ ok: false, e: { code: "FORBIDDEN" } });
    expect(steps).toEqual([]);
    expect(page.rooms()).toEqual([]);
  });

  it("and sends no frame of a list it lost while the page was read", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    steps = [undefined, desk.leaves(board.p1), desk.titled("New")];
    expect(await list(page)).toMatchObject({ ok: false, e: { code: "FORBIDDEN" } });
    await settle(page);
    expect(steps).toEqual([]);
    expect(page.heard).toEqual([]);
  });
});

describe("a subscribe to a stream answers with what holds when it answers", () => {
  const feed = async (page: Awaited<ReturnType<typeof openPage>>) =>
    await emitWithAck(page.socket, "qd:stream:sub", {
      s: "deskService",
      stream: "feed",
      scope: label,
    });

  it("a feed lost while the service computed its seed", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    atSeed = desk.leaves(board.p1);
    expect(await feed(page)).toMatchObject({ ok: false, e: { code: "FORBIDDEN" } });
    expect(page.rooms()).toEqual([]);
  });

  it("one that changed while the seed was computed, and stays", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    atSeed = desk.role("Read");
    expect(await feed(page)).toEqual({ ok: true, seed: ["now"] });
    expect(page.rooms()).toHaveLength(1);
  });
});
