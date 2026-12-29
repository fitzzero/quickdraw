// Access changes of one user that overlap (`recheck` in `revocation.ts`),
// through a real server against PGlite. Each change has the user's
// subscriptions checked, and the checks may answer in another order than they
// began in: a row, a list, a topic and a stream each end with what is stored,
// whichever answers first. A test starts a few changes and lets their checks
// answer when it wants. A held check has read the database already, so the
// one that began first can hold what a later change made old.
//
//                    owner   members                 its rows
//   P1               ada     bo: Moderate, cy: Read  T1, the label L on T1
//   P2               ed      -

import { AsyncLocalStorage } from "node:async_hooks";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { applyEntityFrame, applyEntityResult, type EntityEntry } from "../../client/live/entities";
import { defineContract, via, type EntityFrame, type EntityResult } from "../../index";
import { createHarness, type Harness } from "../../prisma/__tests__/harness";
import { createTestApp, emitWithAck, type TestApp, type TestConnection } from "../../testing/index";
import { captureLogger, deferred, type Deferred } from "../__tests__/fixtures";
import { as, seedBoard, type Board } from "../access/__tests__/board";
import { inherit, type ServiceGrants } from "../index";
import { settle } from "../realtime/__tests__/fixture";
import { peeredCluster } from "../transports/__tests__/harness";
import {
  isTaskRowRead,
  projectContract,
  projectService,
  qd,
  recordingStorage,
  type Read,
} from "./__tests__/live";

const labelContract = defineContract("labelService", {
  entity: z.object({ id: z.string(), projectId: z.string(), name: z.string() }),
});

const labelService = qd.defineService(labelContract, {
  model: "label",
  access: inherit({ from: projectContract, via: "projectId" }),
  methods: {},
});

/** Tasks, with a field for Admins, and what hangs on a label: a list, its topic and a stream. */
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

const deskService = qd.defineService(deskContract, {
  model: "task",
  access: inherit({ from: projectContract, via: "projectId" }),
  collections: { byLabel: { anchor: labelContract } },
  methods: {},
});

let h: Harness;
let board: Board;
/** The label L. */
let label: string;
/** What `loadServiceAccess` answers. */
let grants: ServiceGrants;
let held: Held;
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
  label = (await h.prisma.label.create({ data: { projectId: board.p1, name: "L" } })).id;
  await h.prisma.taskLabel.create({ data: { taskId: board.t1, labelId: label } });
  grants = {};
  held = new Held();
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map(async (app) => await app.close()));
});

/** Which change of a test the running code belongs to: its checks read in the change's context. */
const cause = new AsyncLocalStorage<string>();

const DOWN = new Error("the database is down");

/** The changes a test started, whose checks answer when it says so. */
class Held {
  readonly #changes = new Map<string, { gate: Deferred<void>; done: Promise<unknown> }>();
  /** The changes whose checks have read, and wait; "row" when a row itself was read since `holdRows`. */
  readonly #read = new Set<string>();
  #rows: Deferred<void> | undefined;

  /** Starts `change`: a check it begins reads, then waits for `release(name)`. Resolves once the change is through. */
  async start(name: string, change: () => Promise<unknown>): Promise<void> {
    const own = { gate: deferred(), done: Promise.resolve() as Promise<unknown> };
    this.#changes.set(name, own);
    own.done = cause.run(name, change);
    await own.done;
  }

  /** Resolves once a check of the change has read. */
  async read(name: string): Promise<void> {
    await vi.waitFor(() => {
      expect([...this.#read]).toContain(name);
    });
  }

  /** Lets the checks of a change answer, or fail. */
  release(name: string, failure?: Error): void {
    const gate = this.#changes.get(name)?.gate;
    if (failure === undefined) {
      gate?.resolve();
    } else {
      gate?.reject(failure);
    }
  }

  /** Lets the checks that wait answer; those the change begins after them wait again. */
  step(name: string): void {
    const change = this.#changes.get(name);
    if (change !== undefined) {
      const { gate } = change;
      change.gate = deferred();
      this.#read.delete(name);
      gate.resolve();
    }
  }

  /** Resolves once the change is through: its checks have answered, on every server. */
  async through(name: string): Promise<void> {
    await this.#changes.get(name)?.done;
  }

  /** Lets them answer, or fail, and resolves once the change is through. */
  async finish(name: string, failure?: Error): Promise<void> {
    this.release(name, failure);
    await this.through(name);
  }

  /** From now on a read of a row itself, to send it again for one, waits for `gate`, or for nothing. */
  holdRows(gate?: Deferred<void>): void {
    this.#read.delete("row");
    this.#rows = gate;
  }

  /** Runs after each read a server makes: one of the members' table is a check's last. */
  async after(read: Read): Promise<void> {
    if (isTaskRowRead(read)) {
      this.#read.add("row");
      await this.#rows?.promise;
    }
    const name = cause.getStore();
    const change = name === undefined ? undefined : this.#changes.get(name);
    if (name !== undefined && change !== undefined && read.model === "projectMember") {
      this.#read.add(name);
      await change.gate.promise;
    }
  }
}

type Order = "older" | "newer";

/** Starts a change, and resolves once a check of it has read. */
async function begin(name: Order | "newest", change: () => Promise<unknown>): Promise<void> {
  void held.start(name, change);
  await held.read(name);
}

/** Starts two changes, the second once the first one's check has read, and lets `first` answer first. */
async function overlap(
  first: Order,
  changes: { readonly older: () => Promise<unknown>; readonly newer: () => Promise<unknown> },
): Promise<void> {
  await begin("older", changes.older);
  await begin("newer", changes.newer);
  await held.finish(first);
  await held.finish(first === "older" ? "newer" : "older");
}

/** A server; one of several, with a cluster's adapter. */
async function serve(cluster?: ReturnType<typeof peeredCluster>) {
  const { storage, reads } = recordingStorage(h.storage, async (read) => {
    await held.after(read);
  });
  const app = await createTestApp({
    services: [projectService, labelService, deskService],
    db: h.db,
    storage,
    // A lookup that fails is logged, as it should be.
    logger: captureLogger(),
    auth: { loadServiceAccess: () => grants },
    ...(cluster === undefined
      ? {}
      : { socket: { adapter: cluster.adapter }, cluster: { timeoutMs: 10_000 } }),
  });
  cluster?.servers.push(app.server.io);
  apps.push(app as unknown as TestApp);
  return { ...app, reads };
}

type App = Awaited<ReturnType<typeof serve>>;

/** Three servers: `here` holds the socket. */
async function serveThree() {
  const cluster = peeredCluster();
  return {
    here: await serve(cluster),
    there: await serve(cluster),
    elsewhere: await serve(cluster),
  };
}

type Connected = Pick<TestConnection, "socket">;

/** The four kinds of subscription: how each is opened, and what its page is told when it ends. */
const KINDS = {
  row: {
    open: (page: Connected) =>
      emitWithAck(page.socket, "qd:sub", { s: "deskService", ids: [board.t1] }),
    ended: () => ["qd:revoked", { kind: "entity", s: "deskService", id: board.t1 }],
  },
  list: {
    open: (page: Connected) =>
      emitWithAck(page.socket, "qd:col:sub", { s: "deskService", c: "byLabel", scope: label }),
    ended: () => [
      "qd:revoked",
      { kind: "collection", s: "deskService", c: "byLabel", scope: label },
    ],
  },
  topic: {
    open: (page: Connected) =>
      emitWithAck(page.socket, "qd:watch", { s: "deskService", topic: `byLabel:${label}` }),
    // A watch has no frame for its end: it gets one last `qd:changed`.
    ended: () => ["qd:changed", { s: "deskService", topic: `byLabel:${label}` }],
  },
  stream: {
    open: (page: Connected) =>
      emitWithAck(page.socket, "qd:stream:sub", { s: "deskService", stream: "feed", scope: label }),
    ended: () => ["qd:revoked", { kind: "stream", s: "deskService", stream: "feed", scope: label }],
  },
};

type Kind = keyof typeof KINDS;

/** What a page holds of T1. */
interface Row {
  readonly title?: string;
  readonly notes?: string | null;
}

const kinds = Object.keys(KINDS) as Kind[];

const FIRST = [
  ["the older check answers first", "older"],
  ["the newer check answers first", "newer"],
] as const;

/** Every kind with every order. */
const kindsByOrder = kinds.flatMap((kind) =>
  FIRST.map(([when, first]) => [kind, when, first] as const),
);

/**
 * Bo's page on `app`, with one subscription open: every live frame it gets,
 * the row it shows by the client's own rules, and the rooms its socket is in.
 */
async function open(app: App, kind: Kind) {
  const page = await app.connect(as(board.bo, grants));
  const reply = await KINDS[kind].open(page);
  expect(reply).toMatchObject({ ok: true });
  const [result] = (reply as { readonly r?: readonly EntityResult<Row>[] }).r ?? [];
  let entry: EntityEntry<Row> | undefined =
    result === undefined ? undefined : applyEntityResult<Row>(undefined, result, undefined).entry;
  page.socket.on("qd:e", (frame: EntityFrame<Row>) => {
    ({ entry } = applyEntityFrame(entry, frame));
  });
  const heard: (readonly [string, unknown])[] = [];
  for (const event of ["qd:e", "qd:c", "qd:changed", "qd:stream", "qd:revoked"]) {
    page.socket.on(event, (frame: unknown) => heard.push([event, frame]));
  }
  const socket = app.server.io.sockets.sockets.get(page.socket.id ?? "");
  return {
    page,
    heard,
    shows: () => entry?.data,
    rooms: () => [...(socket?.rooms ?? [])].filter((room) => room.startsWith("qd:")),
  };
}

/** Expects bo's subscription over: its page was told once, its socket left the room, and gets nothing new. */
async function expectEnded(app: App, kind: Kind, bo: Awaited<ReturnType<typeof open>>) {
  await settle(bo.page);
  const [event, frame] = KINDS[kind].ended();
  expect(bo.heard).toEqual([[event, expect.objectContaining(frame as object)]]);
  expect(bo.rooms()).toEqual([]);
  await app.server.dispatcher.run(() =>
    h.db.task.update({ where: { id: board.t1 }, data: { title: "New" } }),
  );
  app.server.stream(deskContract, "feed").push(label, "new");
  await settle(bo.page);
  expect(bo.heard).toHaveLength(1);
}

const member = (projectId: string) => ({
  projectId_userId: { projectId, userId: board.bo },
});

/** Loads bo's grants again, which has every subscription of bo's checked. */
const reload = (app: App) => () => app.server.access.refresh(board.bo);

/** Takes bo out of a project. */
const removal =
  (app: App, projectId = board.p1) =>
  () =>
    app.server.dispatcher.run(() => h.db.projectMember.delete({ where: member(projectId) }));

type Role = "Read" | "Moderate" | "Admin";

/** Gives bo another role in a project. */
const role =
  (app: App, to: Role, projectId = board.p1) =>
  () =>
    app.server.dispatcher.run(() =>
      h.db.projectMember.update({ where: member(projectId), data: { role: to } }),
    );

/** Changes the row T1. */
const write = (app: App, data: { title?: string; notes?: string; projectId?: string }) => () =>
  app.server.dispatcher.run(() => h.db.task.update({ where: { id: board.t1 }, data }));

/** Whether a frame bo's page got has the Admin's field. */
const hasNotes = (heard: readonly [string, unknown] | undefined): boolean =>
  "notes" in ((heard?.[1] as { readonly d?: object } | undefined)?.d ?? {});

describe("two changes at once, on one server", () => {
  it.each(kindsByOrder)("end a %s with what is stored: %s", async (kind, _when, first) => {
    const app = await serve();
    const bo = await open(app, kind);
    await overlap(first, { older: reload(app), newer: removal(app) });
    await expectEnded(app, kind, bo);
  });

  it("follow a removal from the project once the grant that covered it is gone", async () => {
    grants = { deskService: "Admin" };
    const app = await serve();
    const bo = await open(app, "row");
    grants = {};
    // Under the grant, the row was recorded under itself alone.
    await begin("older", reload(app));
    await removal(app)();
    await held.finish("older");
    await expectEnded(app, "row", bo);
  });

  it("follow a change that a listener makes of the one it hears of", async () => {
    const app = await serve();
    const bo = await open(app, "row");
    let heard = 0;
    app.server.dispatcher.access.onAccessChanged(async () => {
      heard += 1;
      // Its write flushes inside the flush that told it, beside that one's check.
      if (heard === 1) {
        await held.read("older");
        await held.start("newer", removal(app));
      }
    });
    await begin("older", role(app, "Read"));
    await held.read("newer");
    held.release("older");
    await vi.waitFor(() => {
      expect(bo.rooms()).toEqual([`qd:e:deskService:${board.t1}@Read`]);
    });
    await held.finish("newer");
    await held.finish("older");
    expect(bo.rooms()).toEqual([]);
  });
});

describe("two changes at once, on several servers", () => {
  const PLACES = [
    ["here", "there"],
    ["there", "here"],
    ["there", "elsewhere"],
  ] as const;
  const placesByOrder = PLACES.flatMap(([older, newer]) =>
    FIRST.map(([when, first]) => [older, newer, when, first] as const),
  );

  it.each(placesByOrder)(
    "end a row with what is stored: one made %s, one %s, and %s",
    async (older, newer, _when, first) => {
      const servers = await serveThree();
      const bo = await open(servers.here, "row");
      await overlap(first, {
        older: role(servers[older], "Read"),
        newer: removal(servers[newer]),
      });
      await expectEnded(servers.here, "row", bo);
    },
  );

  it.each(kinds)("end a %s that moved with what is stored of its new project", async (kind) => {
    await h.prisma.projectMember.create({
      data: { projectId: board.p2, userId: board.bo, role: "Read" },
    });
    const { here, there, elsewhere } = await serveThree();
    const bo = await open(here, kind);
    const data = { projectId: board.p2 };
    await begin("older", () =>
      there.server.dispatcher.run(async () => {
        await h.db.task.update({ where: { id: board.t1 }, data });
        await h.db.label.update({ where: { id: label }, data });
      }),
    );
    // Nothing here is recorded under P2 yet.
    await removal(elsewhere, board.p2)();
    await held.finish("older");
    // The move itself reaches the page too: only its end is looked at.
    bo.heard.splice(0, bo.heard.length, ...bo.heard.filter(([event]) => event === "qd:revoked"));
    expect(bo.rooms()).toEqual([]);
  });

  it("end a row that moved away and back with what is stored of the project it is in", async () => {
    await h.prisma.projectMember.create({
      data: { projectId: board.p2, userId: board.bo, role: "Read" },
    });
    const { here, there, elsewhere } = await serveThree();
    const bo = await open(here, "row");
    await begin("older", write(there, { projectId: board.p2 }));
    await begin("newer", write(elsewhere, { projectId: board.p1 }));
    await held.finish("older");
    // It is recorded under P2 now, and was under P1 when the newer check began.
    await removal(there)();
    await held.finish("newer");
    await expectEnded(here, "row", bo);
  });
});

describe("a row's level", () => {
  const LEVELS = [
    ["Admin", "Read"],
    ["Read", "Admin"],
  ] as const;
  const levelsByOrder = LEVELS.flatMap(([from, to]) =>
    FIRST.map(([when, first]) => [from, to, when, first] as const),
  );

  it.each(levelsByOrder)(
    "goes from %s to %s, and the row comes again once: %s",
    async (from, to, _when, first) => {
      await h.prisma.projectMember.update({ where: member(board.p1), data: { role: from } });
      const app = await serve();
      const bo = await open(app, "row");
      await overlap(first, { older: reload(app), newer: role(app, to) });
      await settle(bo.page);
      expect(bo.rooms()).toEqual([`qd:e:deskService:${board.t1}@${to}`]);
      expect(bo.heard).toEqual([["qd:e", expect.objectContaining({ t: "u", id: board.t1 })]]);
      const [, frame] = bo.heard[0] ?? [];
      expect("notes" in ((frame as EntityFrame & { d: object }).d ?? {})).toBe(to === "Admin");
    },
  );

  it.each(FIRST)("leaves the page the fields of the level it ends at: %s", async (_when, first) => {
    const { here, there, elsewhere } = await serveThree();
    const bo = await open(here, "row");
    // Bo moderates P1 before and after: only what an Admin sees comes and goes.
    await overlap(first, { older: role(there, "Admin"), newer: role(elsewhere, "Moderate") });
    await settle(bo.page);
    expect(bo.rooms()).toEqual([`qd:e:deskService:${board.t1}@Moderate`]);
    const [, frame] = bo.heard.at(-1) ?? [];
    expect((frame as { readonly d?: object } | undefined)?.d ?? {}).not.toHaveProperty("notes");
  });
});

describe("a row looked up again", () => {
  /**
   * Bo's page has the row as an Admin of P1. It moves to P2, where bo is a
   * reader (or with other roles), and `meanwhile` changes something of a
   * project before the move's check answers: that check looks again, and its
   * second look is held.
   */
  async function lookingAgain(
    meanwhile: (elsewhere: App, here: App) => Promise<unknown>,
    [p1, p2]: readonly [Role, Role] = ["Admin", "Read"],
  ) {
    await h.prisma.projectMember.update({ where: member(board.p1), data: { role: p1 } });
    await h.prisma.projectMember.create({
      data: { projectId: board.p2, userId: board.bo, role: p2 },
    });
    const { here, there, elsewhere } = await serveThree();
    const bo = await open(here, "row");
    await begin("older", write(there, { projectId: board.p2 }));
    await meanwhile(elsewhere, here);
    held.step("older");
    await held.read("older");
    await settle(bo.page);
    return { here, bo };
  }

  /** Somebody else's role: it could have been bo's in P2. */
  const unrelated = async (elsewhere: App): Promise<unknown> =>
    await elsewhere.server.dispatcher.run(() =>
      h.db.projectMember.updateMany({ where: { userId: board.cy }, data: { role: "Moderate" } }),
    );

  it("comes to its page with the next answer, whichever check gives it", async () => {
    const { here, bo } = await lookingAgain(unrelated);
    expect(bo.heard).toEqual([]);
    await begin("newer", reload(here));
    await held.finish("newer");
    await settle(bo.page);
    expect(bo.rooms()).toEqual([`qd:e:deskService:${board.t1}@Read`]);
    expect(bo.heard).toEqual([["qd:e", expect.objectContaining({ t: "u", id: board.t1 })]]);
    await held.finish("older");
  });

  it("holds up the change that moved it until the second look has answered", async () => {
    const { bo } = await lookingAgain(unrelated);
    let through = false;
    const moved = held.through("older").then(() => {
      through = true;
    });
    await settle(bo.page);
    expect(through).toBe(false);
    held.release("older");
    await moved;
  });

  it("is at its new level before a change beside it is answered", async () => {
    const { bo } = await lookingAgain((elsewhere) => begin("newer", removal(elsewhere)));
    await held.finish("newer");
    expect(bo.rooms()).toEqual([`qd:e:deskService:${board.t1}@Read`]);
    await held.finish("older");
  });

  it("is not sent by a check that began before the second look", async () => {
    const { here, bo } = await lookingAgain(async (elsewhere, app) => {
      await begin("newer", reload(app));
      await removal(elsewhere, board.p2)();
    });
    await held.finish("newer");
    await settle(bo.page);
    expect(bo.heard).toEqual([]);
    await held.finish("older");
    await expectEnded(here, "row", bo);
  });

  it("is not sent by an older answer either, which is still reading it", async () => {
    await h.prisma.projectMember.create({
      data: { projectId: board.p2, userId: board.bo, role: "Read" },
    });
    const { here, there, elsewhere } = await serveThree();
    const bo = await open(here, "row");
    const row = deferred();
    held.holdRows(row);
    // Bo is an Admin of P1 now, whose page is to get the row with the Admin's field.
    const raised = role(there, "Admin")();
    await held.read("row");
    await begin("older", write(elsewhere, { projectId: board.p2 }));
    await removal(here, board.p2)();
    held.step("older");
    await held.read("older");
    row.resolve();
    await raised;
    await settle(bo.page);
    expect(bo.heard).toEqual([]);
    await held.finish("older");
    await expectEnded(here, "row", bo);
  });

  it.each([
    ["Admin", "Read"],
    ["Read", "Admin"],
  ] as const)(
    "comes again when it is back at %s, after a frame it got at %s",
    async (level, between) => {
      const { here, bo } = await lookingAgain(
        async (elsewhere) => await role(elsewhere, level, board.p2)(),
        [level, between],
      );
      await write(here, { title: "New" })();
      await settle(bo.page);
      expect(bo.heard.map(hasNotes)).toEqual([between === "Admin"]);
      await held.finish("older");
      await settle(bo.page);
      expect(bo.rooms()).toEqual([`qd:e:deskService:${board.t1}@${level}`]);
      expect(bo.heard.slice(1).map(hasNotes)).toEqual([level === "Admin"]);
    },
  );

  it("comes again with what it missed at a level that does not see it", async () => {
    grants = { deskService: "Admin" };
    const app = await serve();
    const bo = await open(app, "row");
    grants = {};
    // Without the grant bo is a moderator of P1, and an Admin of it by the second look.
    await begin("older", reload(app));
    await role(app, "Admin")();
    held.step("older");
    await held.read("older");
    await write(app, { notes: "New" })();
    await settle(bo.page);
    expect(bo.heard).toEqual([]);
    await held.finish("older");
    await settle(bo.page);
    const d: unknown = expect.objectContaining({ notes: "New" });
    expect(bo.heard).toEqual([["qd:e", expect.objectContaining({ t: "u", id: board.t1, d })]]);
  });
});

describe("a row that is read to be sent again", () => {
  const toAdmin: ServiceGrants = { deskService: "Admin" };

  it.each([
    ["given", {}, toAdmin],
    ["taken", toAdmin, {}],
  ] as const)(
    "leaves the page the fields of its level when a write is there first: a grant is %s",
    async (_what, before, after) => {
      grants = before;
      const app = await serve();
      const bo = await open(app, "row");
      const row = deferred();
      held.holdRows(row);
      grants = after;
      const reloaded = reload(app)();
      await held.read("row");
      held.holdRows();
      await write(app, { title: "New" })();
      row.resolve();
      await reloaded;
      await settle(bo.page);
      expect(bo.shows()).toMatchObject({ title: "New" });
      expect("notes" in (bo.shows() ?? {})).toBe(after === toAdmin);
      // Nothing is on its way any more: a write sends what it changed, as ever.
      bo.heard.length = 0;
      await write(app, { title: "Newer" })();
      await settle(bo.page);
      expect(bo.heard).toEqual([["qd:e", expect.objectContaining({ t: "p" })]]);
    },
  );

  it("leaves the page the fields of its level when a later check reads it too, and a write is there first", async () => {
    await h.prisma.projectMember.update({ where: member(board.p1), data: { role: "Admin" } });
    const app = await serve();
    const bo = await open(app, "row");
    const [first, second] = [deferred(), deferred()];
    held.holdRows(first);
    const lowered = role(app, "Read")();
    await held.read("row");
    held.holdRows(second);
    const reloaded = reload(app)();
    await held.read("row");
    held.holdRows();
    first.resolve();
    await lowered;
    await write(app, { title: "New" })();
    second.resolve();
    await reloaded;
    await settle(bo.page);
    expect(bo.shows()).toMatchObject({ title: "New" });
    expect(bo.shows()).not.toHaveProperty("notes");
  });

  it("has the fields of the level now when it arrives after what a newer check sent", async () => {
    const app = await serve();
    const bo = await open(app, "row");
    const row = deferred();
    held.holdRows(row);
    grants = toAdmin;
    const given = reload(app)();
    await held.read("row");
    held.holdRows();
    grants = {};
    const taken = reload(app)();
    await vi.waitFor(() => {
      expect(bo.heard).toHaveLength(1);
    });
    // The newer check's row is with the page, and nothing is owed: this one was read for an Admin.
    row.resolve();
    await Promise.all([given, taken]);
    await settle(bo.page);
    expect(bo.rooms()).toEqual([`qd:e:deskService:${board.t1}@Moderate`]);
    expect(bo.heard.map(hasNotes)).toEqual([false, false]);
    expect(bo.shows()).not.toHaveProperty("notes");
  });

  it("holds back no patch once it was read, though its page has gone", async () => {
    const app = await serve();
    const bo = await open(app, "row");
    const cy = await app.connect(as(board.cy));
    await KINDS.row.open(cy);
    const heard: unknown[] = [];
    cy.socket.on("qd:e", (frame: unknown) => heard.push(frame));
    const row = deferred();
    held.holdRows(row);
    const raised = role(app, "Admin")();
    await held.read("row");
    held.holdRows();
    await bo.page.close();
    row.resolve();
    await raised;
    await write(app, { title: "New" })();
    await settle(cy);
    expect(heard).toEqual([expect.objectContaining({ t: "p", d: { title: "New" } })]);
  });
});

describe("a check that fails, or never answers", () => {
  it("leaves the row to the next one when it could not read it, which sends it once", async () => {
    const app = await serve();
    const bo = await open(app, "row");
    const row = deferred();
    held.holdRows(row);
    const raised = role(app, "Admin")();
    await held.read("row");
    row.reject(DOWN);
    await raised;
    held.holdRows();
    // A write sends what it changed again, not the whole row.
    await write(app, { title: "New" })();
    await settle(bo.page);
    expect(bo.rooms()).toEqual([`qd:e:deskService:${board.t1}@Admin`]);
    expect(bo.heard).toEqual([["qd:e", expect.objectContaining({ t: "p" })]]);
    bo.heard.length = 0;
    await reload(app)();
    await reload(app)();
    await settle(bo.page);
    expect(bo.heard.map(hasNotes)).toEqual([true]);
  });

  it.each(FIRST)("ends the row when it is the newer one, and %s", async (_when, first) => {
    const app = await serve();
    const bo = await open(app, "row");
    await begin("older", reload(app));
    await begin("newer", role(app, "Read"));
    if (first === "older") {
      await held.finish("older");
    }
    await held.finish("newer", DOWN);
    await held.finish("older");
    await expectEnded(app, "row", bo);
  });

  it.each(kinds)("holds up no newer one: a %s ends at once", async (kind) => {
    const app = await serve();
    const bo = await open(app, kind);
    await begin("older", reload(app));
    await begin("newer", removal(app));
    await held.finish("newer");
    await expectEnded(app, kind, bo);
    await held.finish("older");
  });

  it("holds up no older one: a new role shows, though the newer check is out", async () => {
    const app = await serve();
    const bo = await open(app, "row");
    await begin("older", role(app, "Admin"));
    await begin("newer", reload(app));
    await held.finish("older");
    await settle(bo.page);
    expect(bo.rooms()).toEqual([`qd:e:deskService:${board.t1}@Admin`]);
    expect(bo.heard).toHaveLength(1);
    await held.finish("newer");
  });

  it("lets no older one undo a newer one that answered before it", async () => {
    const { here, there, elsewhere } = await serveThree();
    const bo = await open(here, "row");
    await begin("older", role(there, "Read"));
    await begin("newer", role(elsewhere, "Admin"));
    await begin("newest", reload(here));
    await held.finish("newer");
    await held.finish("older");
    await settle(bo.page);
    expect(bo.rooms()).toEqual([`qd:e:deskService:${board.t1}@Admin`]);
    expect(bo.heard.map(hasNotes)).toEqual([true]);
    await held.finish("newest");
  });
});

describe("what overlapping changes leave as it was", () => {
  it("a subscription the client made anew meanwhile", async () => {
    const app = await serve();
    const bo = await open(app, "row");
    await begin("older", removal(app));
    // Bo is back before the removal's check answers, and the page asks again.
    await h.prisma.projectMember.create({
      data: { projectId: board.p1, userId: board.bo, role: "Read" },
    });
    await emitWithAck(bo.page.socket, "qd:unsub", { s: "deskService", ids: [board.t1] });
    expect(await KINDS.row.open(bo.page)).toMatchObject({ r: [{ ok: true }] });
    await held.finish("older");
    await settle(bo.page);
    expect(bo.rooms()).toEqual([`qd:e:deskService:${board.t1}@Read`]);
    expect(bo.heard).toEqual([]);
  });

  it("the row a page is to get, when it subscribes again meanwhile", async () => {
    const app = await serve();
    const bo = await open(app, "row");
    const row = deferred();
    held.holdRows(row);
    const raised = role(app, "Admin")();
    await held.read("row");
    const frame = { s: "deskService", ids: [board.t1], revs: [Number.MAX_SAFE_INTEGER] };
    const again = emitWithAck(bo.page.socket, "qd:sub", frame) as Promise<{ r: [{ d: Row }] }>;
    row.resolve();
    await raised;
    expect((await again).r[0].d).toHaveProperty("notes");
    await settle(bo.page);
    expect(bo.heard.map(hasNotes)).toEqual([true]);
  });

  it("the lookups: one for each change of a subscription, however many change at once", async () => {
    const app = await serve();
    await open(app, "row");
    const people = Array.from({ length: 1000 }, (_, n) => ({
      id: `person-${n}`,
      email: `${n}@example.com`,
      name: `${n}`,
    }));
    await h.prisma.user.createMany({ data: people });
    await h.prisma.projectMember.createMany({
      data: people.map(({ id }) => ({ projectId: board.p1, userId: id, role: "Read" })),
    });
    app.reads.length = 0;
    await app.server.dispatcher.run(() =>
      h.db.projectMember.updateMany({ where: { projectId: board.p1 }, data: { role: "Moderate" } }),
    );
    expect(app.reads.filter(({ model }) => model === "projectMember")).toHaveLength(1);
  });

  it("the lookups of rows that move to another project together", async () => {
    await h.prisma.projectMember.create({
      data: { projectId: board.p2, userId: board.bo, role: "Read" },
    });
    const ids = Array.from({ length: 100 }, (_, n) => `task-${n}`);
    await h.prisma.task.createMany({
      data: ids.map((id) => ({ id, projectId: board.p1, title: id })),
    });
    const app = await serve();
    const bo = await app.connect(as(board.bo));
    await emitWithAck(bo.socket, "qd:sub", { s: "deskService", ids });
    app.reads.length = 0;
    await app.server.dispatcher.run(() =>
      h.db.task.updateMany({ where: { id: { in: ids } }, data: { projectId: board.p2 } }),
    );
    expect(app.reads.filter(({ model }) => model === "projectMember")).toHaveLength(ids.length);
  });
});
