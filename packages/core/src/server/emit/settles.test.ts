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
import {
  defineContract,
  via,
  type CollectionSnapshot,
  type EntityFrame,
  type EntityResult,
} from "../../index";
import { createHarness, type Harness } from "../../prisma/__tests__/harness";
import { createTestApp, emitWithAck, type TestApp } from "../../testing/index";
import { deferred, type Deferred } from "../__tests__/fixtures";
import { as, seedBoard, type Board } from "../access/__tests__/board";
import { inherit } from "../index";
import { nextRev } from "../rev";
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
  entity: z.object({
    id: z.string(),
    title: z.string(),
    assigneeId: z.string().nullable(),
    notes: z.string().nullable(),
  }),
  fields: { notes: "Admin" },
  collections: {
    byLabel: {
      scope: via({ model: "taskLabel", entry: "taskId", scope: "labelId" }),
      item: "entity",
      order: [["id", "asc"]],
    },
    mine: { scope: "assigneeId", item: "entity", order: [["id", "asc"]] },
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
/** How many checks of changes have read, and waited for their gate. */
let waiting: number;
/** What happens while the stream's service computes a seed. */
let atSeed: Step | undefined;
const apps: TestApp[] = [];

/** Set while a change runs: its reads are not the subscribe's, and wait for the gate when it has one. */
const change = new AsyncLocalStorage<{ readonly gate?: Deferred<void> }>();

const deskService = qd.defineService(deskContract, {
  model: "task",
  access: inherit({ from: projectContract, via: "projectId" }),
  collections: { byLabel: { anchor: labelContract }, mine: { scopeAccess: "self" } },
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
  waiting = 0;
  atSeed = undefined;
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map(async (app) => await app.close()));
});

async function serve(limits?: { readonly maxInFlight: number }) {
  const { storage } = recordingStorage(h.storage, async (read) => {
    const members = read.model === "projectMember";
    if (!members && !isTaskRowRead(read)) {
      return;
    }
    const running = change.getStore();
    if (running !== undefined) {
      const gate = members ? running.gate : undefined;
      waiting += gate === undefined ? 0 : 1;
      await gate?.promise;
      return;
    }
    own.push(members ? "members" : "rows");
    await steps.shift()?.();
  });
  const app = await createTestApp({
    services: [projectService, labelService, deskService],
    db: h.db,
    storage,
    auth: { loadServiceAccess: () => ({}) },
    ...(limits === undefined ? {} : { limits: { subscriptions: limits } }),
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
    joins: (projectId: string) =>
      write(() =>
        h.db.projectMember.create({ data: { projectId, userId: board.bo, role: "Read" } }),
      ),
    titled: (title: string) =>
      write(() => h.db.task.update({ where: { id: board.t1 }, data: { title } })),
  };
}

/** Resolves once `count` checks have read, and wait for their gate. */
async function held(count: number): Promise<void> {
  await vi.waitFor(() => {
    expect(waiting).toBe(count);
  });
}

type Served = Awaited<ReturnType<typeof serve>>;

interface Row {
  readonly title?: string;
  readonly notes?: string | null;
}

/** Bo's page: what it hears, and what it shows of T1 by the client's own rules, `had` from before. */
async function openPage({ app }: Served, had?: EntityEntry<Row>) {
  const { socket } = await app.connect(as(board.bo));
  const heard: (readonly [string, unknown])[] = [];
  for (const event of ["qd:e", "qd:c", "qd:changed", "qd:stream", "qd:revoked"]) {
    socket.on(event, (frame: unknown) => heard.push([event, frame]));
  }
  let entry = had;
  socket.on("qd:e", (frame: EntityFrame<Row>) => {
    ({ entry } = applyEntityFrame(entry, frame));
  });
  return {
    socket,
    heard,
    entry: () => entry,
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

  it.each([
    ["the fields of its level", "Read", ["id", "title", "assigneeId"]],
    ["what was written while the page was away", "Admin", ["id", "title", "assigneeId", "notes"]],
  ])("%s, when the row is written again before the answer", async (_what, role, fields) => {
    const desk = await serve();
    await desk.role("Admin")();
    const away = await openPage(desk);
    await away.sub();
    away.socket.close();
    await desk.role(role)();
    await desk.write(() =>
      h.db.task.update({ where: { id: board.t1 }, data: { notes: "Written while away" } }),
    )();
    const page = await openPage(desk, away.entry());
    // The first is read again, in the row's room; the second reaches the page before that answer.
    steps = [undefined, desk.titled("One"), desk.titled("Two")];
    expect(await page.sub()).toEqual(["given"]);
    await settle(page);
    expect(steps).toEqual([]);
    expect(Object.keys(page.shows() ?? {}).sort()).toEqual([...fields].sort());
    expect(page.shows()).toMatchObject({
      title: "Two",
      ...(role === "Admin" ? { notes: "Written while away" } : {}),
    });
  });

  it("the fields of its level, when a check that began before it answers meanwhile", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    await page.sub();
    const [older, newer] = [deferred(), deferred()];
    const raised = desk.role("Admin", undefined, older)();
    await held(1);
    // Back at Read, which only a reload of the grants tells: its check is out as well.
    await h.prisma.projectMember.updateMany({
      where: { projectId: board.p1, userId: board.bo },
      data: { role: "Read" },
    });
    const reloaded = change.run({ gate: newer }, () => desk.app.server.access.refresh(board.bo));
    await held(2);
    steps = [
      undefined,
      async () => {
        // Any other change takes a revision; then the older check sends the row for Admins.
        nextRev();
        older.resolve();
        await vi.waitFor(() => {
          expect(page.shows()).toHaveProperty("notes");
        });
      },
    ];
    expect(await page.sub()).toEqual(["given"]);
    newer.resolve();
    await Promise.all([raised, reloaded]);
    await settle(page);
    expect(page.rooms()).toEqual([`qd:e:deskService:${board.t1}@Read`]);
    expect(page.shows()).not.toHaveProperty("notes");
  });

  it("a row that was lost after its last look", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    let role = "Read";
    // Whoever cy is meanwhile, access is checked again: until no look is left.
    const other: Step = async () => {
      role = role === "Read" ? "Moderate" : "Read";
      await desk.role(role, board.cy)();
    };
    steps = [other, undefined, other, other, other, desk.titled("New"), desk.leaves(board.p1)];
    expect(await page.sub()).toEqual(["FORBIDDEN"]);
    expect(own).toEqual(["members", "rows", "members", "members", "members", "members", "rows"]);
    expect(page.rooms()).toEqual([]);
  });

  it("and leaves a later subscribe of the page its subscription", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    let role = "Read";
    const other: Step = async () => {
      role = role === "Read" ? "Moderate" : "Read";
      await desk.role(role, board.cy)();
    };
    let later: (string | undefined)[] = [];
    steps = [
      other,
      undefined,
      other,
      other,
      // Heard after this look has read: the next one, in the room, finds another level.
      desk.role("Admin"),
      undefined,
      // The row is read again for it. Access moves once more, and the page asks anew.
      async () => {
        await other();
        await page.unsub();
        later = await page.sub();
      },
    ];
    await page.sub();
    expect(later).toEqual(["given"]);
    expect(page.rooms()).toEqual([`qd:e:deskService:${board.t1}@Admin`]);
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

  it.each([
    ["it had before", true],
    ["it asks for the first time", false],
  ])("a row %s, that one change took and another gives back meanwhile", async (_what, had) => {
    const desk = await serve();
    const page = await openPage(desk);
    if (had) {
      await page.sub();
      own = [];
    }
    // Saved, and not heard yet.
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    steps = [desk.joins(board.p1)];
    expect(await page.sub()).toEqual(["given"]);
    expect(own).toEqual(["members", "members", "rows"]);
    await settle(page);
    expect(page.rooms()).toEqual([`qd:e:deskService:${board.t1}@Read`]);
    expect(page.shows()).toMatchObject({ title: "T1" });
  });

  it("a row that comes back while the others are in their rooms already", async () => {
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p2, userId: board.bo },
    });
    const desk = await serve();
    const page = await openPage(desk);
    // T1 is read again, in its room; then bo joins P2, and T2 is written.
    steps = [undefined, desk.titled("New"), desk.joins(board.p2)];
    expect(await page.sub([board.t1, board.t2])).toEqual(["given", "given"]);
    expect(steps).toEqual([]);
    expect(page.rooms().sort()).toEqual(
      [`qd:e:deskService:${board.t1}@Moderate`, `qd:e:deskService:${board.t2}@Read`].sort(),
    );
  });

  describe("a row that its last look finds back", () => {
    /** Bo's page, which may read T1; T2 is back once every look but the last has read. */
    const backAtLast = async (then: (desk: Served) => (Step | undefined)[]) => {
      await h.prisma.projectMember.deleteMany({
        where: { projectId: board.p2, userId: board.bo },
      });
      const desk = await serve();
      const page = await openPage(desk);
      // Whoever cy is meanwhile, access is checked again.
      const other = (role: string) => desk.role(role, board.cy);
      steps = [
        other("Moderate"),
        undefined,
        other("Read"),
        other("Moderate"),
        desk.joins(board.p2),
        ...then(desk),
      ];
      const answers = await page.sub([board.t1, board.t2]);
      expect(steps).toEqual([]);
      await settle(page);
      return { page, answers };
    };

    it("and that is lost again before it is in its room", async () => {
      const { page, answers } = await backAtLast((desk) => [desk.leaves(board.p2)]);
      expect(answers).toEqual(["given", "FORBIDDEN"]);
      expect(page.rooms()).toEqual([`qd:e:deskService:${board.t1}@Moderate`]);
    });

    it("and that is written before the answer: whole", async () => {
      const { page, answers } = await backAtLast((desk) => [
        undefined,
        desk.write(() => h.db.task.update({ where: { id: board.t2 }, data: { title: "New" } })),
      ]);
      expect(answers).toEqual(["given", "given"]);
      expect(page.heard).toMatchObject([
        ["qd:e", { t: "u", id: board.t2, d: { id: board.t2, title: "New" } }],
      ]);
    });
  });

  it("a row that comes back, but not for a page that let go of it", async () => {
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    const desk = await serve();
    const page = await openPage(desk);
    steps = [
      async () => {
        await page.unsub();
        await desk.joins(board.p1)();
      },
    ];
    expect(await page.sub()).toEqual(["given"]);
    expect(page.rooms()).toEqual([]);
  });

  it("and sends a row it refused, when the change that took it is heard and it is back by then", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    await page.sub();
    // Saved, and not heard yet.
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    expect(await page.sub()).toEqual(["FORBIDDEN"]);
    expect(page.shows()).toBeUndefined();
    await desk.joins(board.p1)();
    await settle(page);
    expect(page.rooms()).toEqual([`qd:e:deskService:${board.t1}@Read`]);
    expect(page.shows()).toMatchObject({ title: "T1" });
    // Once: the next check that keeps it sends nothing.
    const heard = page.heard.length;
    await desk.role("Moderate")();
    await settle(page);
    expect(page.heard).toHaveLength(heard);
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
  const list = async (
    page: Awaited<ReturnType<typeof openPage>>,
    request: { readonly c?: string; readonly cursor?: string | null } = {},
  ) =>
    (await emitWithAck(page.socket, "qd:col:sub", {
      s: "deskService",
      c: "byLabel",
      scope: request.c === "mine" ? board.bo : label,
      limit: 1,
      ...request,
    })) as CollectionSnapshot;

  /** T1 and T3 on the label's list, and on bo's own: in pages of one, two pages. */
  const twoPages = async (): Promise<void> => {
    await h.prisma.taskLabel.create({ data: { taskId: t3, labelId: label } });
    await h.prisma.task.updateMany({
      where: { id: { in: [board.t1, t3] } },
      data: { assigneeId: board.bo },
    });
  };

  it("a page after the first, of a list lost while it was read", async () => {
    await twoPages();
    const desk = await serve();
    const page = await openPage(desk);
    const { cursor } = await list(page);
    own = [];
    steps = [undefined, desk.leaves(board.p1)];
    expect(await list(page, { cursor })).toMatchObject({ ok: false, e: { code: "FORBIDDEN" } });
    expect(own).toEqual(["members", "rows", "members"]);
  });

  it("a page after the first of somebody's own list, with the rows they may see by then", async () => {
    await twoPages();
    const desk = await serve();
    const page = await openPage(desk);
    const { cursor, items } = await list(page, { c: "mine" });
    expect(items).toHaveLength(1);
    expect((await list(page, { c: "mine", cursor })).items).toHaveLength(1);
    own = [];
    steps = [undefined, desk.leaves(board.p1)];
    expect(await list(page, { c: "mine", cursor })).toMatchObject({ ok: true, items: [] });
    expect(own.slice(0, 2)).toEqual(["members", "rows"]);
  });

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

  it("a list that one change took and another gives back meanwhile", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    steps = [desk.joins(board.p1)];
    expect(await list(page)).toMatchObject({
      ok: true,
      items: [expect.objectContaining({ id: board.t1 })],
    });
    expect(page.rooms()).toHaveLength(1);
    await desk.titled("New")();
    await settle(page);
    expect(page.heard.some(([event]) => event === "qd:c")).toBe(true);
  });

  it("a list whose first look is refused stays refused when another user's access moves", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    steps = [desk.role("Moderate", board.cy)];
    expect(await list(page)).toMatchObject({ ok: false, e: { code: "FORBIDDEN" } });
    expect(page.rooms()).toEqual([]);
  });

  it("a list whose first look is refused stays refused when the socket switches user", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    const serverSocket = desk.app.server.io.sockets.sockets.get(page.socket.id ?? "");
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    steps = [
      async () => {
        if (serverSocket !== undefined) {
          serverSocket.data.principal = as(board.ada);
        }
      },
    ];
    expect(await list(page)).toMatchObject({ ok: false, e: { code: "FORBIDDEN" } });
    expect(page.rooms()).toEqual([]);
  });

  it("a cursor page readmitted on its last look fails closed when access is lost while reading", async () => {
    await twoPages();
    const desk = await serve();
    const page = await openPage(desk);
    const { cursor } = await list(page);
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    const other = (role: string) => desk.role(role, board.cy);
    steps = [
      other("Moderate"),
      other("Read"),
      desk.joins(board.p1),
      undefined,
      desk.leaves(board.p1),
    ];
    expect(await list(page, { cursor })).toMatchObject({ ok: false, e: { code: "FORBIDDEN" } });
    expect(steps).toEqual([]);
  });

  it("a list readmitted on its last look fails closed before joining when access is lost while reading", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    const other = (role: string) => desk.role(role, board.cy);
    steps = [
      other("Moderate"),
      other("Read"),
      desk.joins(board.p1),
      undefined,
      async () => {
        await desk.leaves(board.p1)();
        await desk.titled("New")();
      },
    ];
    expect(await list(page)).toMatchObject({ ok: false, e: { code: "FORBIDDEN" } });
    await settle(page);
    expect(steps).toEqual([]);
    expect(page.rooms()).toEqual([]);
    expect(page.heard).toEqual([]);
  });

  it("a list readmitted on its last look stays joined when another user's access moves during a post-join reread", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    const other = (role: string) => desk.role(role, board.cy);
    steps = [
      other("Moderate"),
      other("Read"),
      desk.joins(board.p1),
      undefined,
      desk.titled("One"),
      other("Moderate"),
    ];
    expect(await list(page)).toMatchObject({
      ok: true,
      items: [expect.objectContaining({ id: board.t1, title: "One" })],
    });
    expect(steps).toEqual([]);
    expect(page.rooms()).toHaveLength(1);
  });
});

describe("a subscribe to a topic answers with what holds when it answers", () => {
  const watch = async (page: Awaited<ReturnType<typeof openPage>>) =>
    await emitWithAck(page.socket, "qd:watch", {
      s: "deskService",
      topic: `byLabel:${label}`,
    });

  it("a topic that one change took and another gives back meanwhile", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    steps = [desk.joins(board.p1)];
    expect(await watch(page)).toEqual({ ok: true });
    expect(page.rooms()).toEqual([`qd:t:deskService:byLabel:${label}`]);
    await desk.titled("New")();
    await settle(page);
    expect(page.heard).toContainEqual([
      "qd:changed",
      expect.objectContaining({ s: "deskService", topic: `byLabel:${label}` }),
    ]);
  });

  it("a topic that its last look finds back, and that is lost again before it joins", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    const other = (role: string) => desk.role(role, board.cy);
    steps = [other("Moderate"), other("Read"), desk.joins(board.p1), desk.leaves(board.p1)];
    expect(await watch(page)).toMatchObject({ ok: false, e: { code: "FORBIDDEN" } });
    expect(steps).toEqual([]);
    expect(page.rooms()).toEqual([]);
  });

  it("a topic whose first look is refused stays refused when another user's access moves", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    steps = [desk.role("Moderate", board.cy)];
    expect(await watch(page)).toMatchObject({ ok: false, e: { code: "FORBIDDEN" } });
    expect(page.rooms()).toEqual([]);
  });

  it("a topic whose first look is refused stays refused when the socket switches user", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    const serverSocket = desk.app.server.io.sockets.sockets.get(page.socket.id ?? "");
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    steps = [
      async () => {
        if (serverSocket !== undefined) {
          serverSocket.data.principal = as(board.ada);
        }
      },
    ];
    expect(await watch(page)).toMatchObject({ ok: false, e: { code: "FORBIDDEN" } });
    expect(page.rooms()).toEqual([]);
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

  it("a feed that one change took and another gives back meanwhile", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    steps = [desk.joins(board.p1)];
    expect(await feed(page)).toEqual({ ok: true, seed: ["now"] });
    expect(page.rooms()).toHaveLength(1);
    desk.app.server.stream(deskContract, "feed").push(label, "after");
    await settle(page);
    expect(page.heard).toContainEqual(["qd:stream", ["deskService", "feed", label, "after"]]);
  });

  it("a feed that its last look finds back, and that is lost again before it joins", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    const other = (role: string) => desk.role(role, board.cy);
    steps = [
      other("Moderate"),
      other("Read"),
      desk.joins(board.p1),
      undefined,
      desk.leaves(board.p1),
    ];
    expect(await feed(page)).toMatchObject({ ok: false, e: { code: "FORBIDDEN" } });
    expect(steps).toEqual([]);
    expect(page.rooms()).toEqual([]);
  });

  it("a feed whose first look is refused stays refused when another user's access moves", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    steps = [desk.role("Moderate", board.cy)];
    expect(await feed(page)).toMatchObject({ ok: false, e: { code: "FORBIDDEN" } });
    expect(page.rooms()).toEqual([]);
  });

  it("a feed whose first look is refused stays refused when the socket switches user", async () => {
    const desk = await serve();
    const page = await openPage(desk);
    const serverSocket = desk.app.server.io.sockets.sockets.get(page.socket.id ?? "");
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    steps = [
      async () => {
        if (serverSocket !== undefined) {
          serverSocket.data.principal = as(board.ada);
        }
      },
    ];
    expect(await feed(page)).toMatchObject({ ok: false, e: { code: "FORBIDDEN" } });
    expect(page.rooms()).toEqual([]);
  });
});

describe("a subscribe that waits for its turn hears that the page let go", () => {
  /** What T1's page asks for and lets go of, and the room it is in between. */
  const asks = () =>
    [
      ["qd:sub", "qd:unsub", { ids: [board.t1] }, `qd:e:deskService:${board.t1}@Moderate`],
      ["qd:col:sub", "qd:col:unsub", { c: "byLabel", scope: label }, "qd:c:"],
      ["qd:watch", "qd:unwatch", { topic: `byLabel:${label}` }, "qd:t:"],
      ["qd:stream:sub", "qd:stream:unsub", { stream: "feed", scope: label }, "qd:s:"],
    ] as const;

  it.each([
    ["a row", 0],
    ["a list", 1],
    ["a topic", 2],
    ["a feed", 3],
  ])("of %s", async (_what, index) => {
    const [ask, letGo, rest, room] = asks()[index] ?? asks()[0];
    const frame = { s: "deskService", ...rest };
    const desk = await serve({ maxInFlight: 1 });
    const page = await openPage(desk);
    const gate = deferred();
    steps = [() => gate.promise];
    // T3's read has the only turn; the others wait for theirs.
    const first = page.sub([t3]);
    await vi.waitFor(() => {
      expect(own).toHaveLength(1);
    });
    const second = emitWithAck(page.socket, ask, frame);
    expect(await emitWithAck(page.socket, letGo, frame)).toEqual({ ok: true });
    gate.resolve();
    expect(await first).toEqual(["given"]);
    expect(await second).toMatchObject({ ok: true });
    const others = () => page.rooms().filter((name) => !name.includes(t3));
    expect(others()).toEqual([]);
    // In one tick, with nothing before it: the last of the three counts.
    const again = [ask, letGo, ask].map((event) => emitWithAck(page.socket, event, frame));
    expect(await Promise.all(again)).toMatchObject([{ ok: true }, { ok: true }, { ok: true }]);
    expect(others()).toEqual([expect.stringContaining(room)]);
    const gone = [ask, letGo].map((event) => emitWithAck(page.socket, event, frame));
    await Promise.all(gone);
    expect(others()).toEqual([]);
  });
});
