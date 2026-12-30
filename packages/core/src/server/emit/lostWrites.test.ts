// A write reaches every open page, and what it has taken from somebody stays
// taken, also when the database's answer to it gets lost
// (`../uow/lostWrites.ts`): through a real server, real
// sockets and PGlite behind a line that loses answers
// (`test/prisma/lossyLine.ts`). In the cluster projects the page is on another
// server than the one that wrote. When the server looks, and how often, is in
// `../uow/lostWrites.test.ts`.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { LossyLine, noAnswer, notStored, stored, type Fate } from "../../../test/prisma/lossyLine";
import type { PrismaClient } from "../../../test/prisma/setup";
import * as client from "../../client/core";
import { defineContract, mutation, query } from "../../index";
import { createHarness, type Harness } from "../../prisma/__tests__/harness";
import { QuickdrawError } from "../../protocol/errors";
import { createTestApp, emitWithAck, type TestApp } from "../../testing/index";
import { as, findTask, seedBoard, type Board } from "../access/__tests__/board";
import { inherit, owner, type ServiceGrants } from "../index";
import { peeredCluster } from "../transports/__tests__/harness";
import { projectContract, projectService, qd, recordingStorage } from "./__tests__/live";

const line = new LossyLine();
let h: Harness;
let board: Board;
const apps: TestApp[] = [];
const connections: client.QuickdrawConnection[] = [];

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
  for (const connection of connections.splice(0)) {
    connection.close();
  }
  await Promise.all(apps.splice(0).map(async (app) => await app.close()));
});

const order = [["id", "asc"]] as const;

/** A project's tasks: `board` for whoever may read them, `review` for whoever may change them. */
const taskContract = defineContract("taskService", {
  entity: z.object({
    id: z.string(),
    projectId: z.string(),
    title: z.string(),
    ordinal: z.number(),
    details: z.object({ size: z.number() }).nullable(),
  }),
  methods: {
    get: query({ input: z.object({ id: z.string() }), output: "entity" }),
    /** Into the project's room, as the app lets a member in. */
    enter: mutation({ input: z.object({ projectId: z.string() }), output: z.null() }),
  },
  events: { rang: { payload: z.object({ bell: z.string() }) } },
  collections: {
    board: { scope: "projectId", item: "entity", order },
    review: { scope: "projectId", item: "entity", order, access: "Moderate" },
  },
});

const taskService = qd.defineService(taskContract, {
  model: "task",
  access: inherit({ from: projectContract, via: "projectId" }),
  collections: { board: { anchor: projectContract }, review: { anchor: projectContract } },
  methods: {
    get: { access: { entry: "Read" }, handler: ({ input, db }) => findTask(db, input.id) },
    enter: {
      access: { scope: "Read", of: projectContract, id: "projectId" },
      handler: ({ input, ctx }) => {
        ctx.rooms.join(`project:${input.projectId}`);
        return null;
      },
    },
  },
});

/** Who is in a project. The other key of such a row holds the project, so it says which list the row is in. */
const memberContract = defineContract("memberService", {
  entity: z.object({
    id: z.string(),
    projectId: z.string(),
    userId: z.string(),
    role: z.string(),
  }),
  methods: {},
  collections: {
    team: { scope: "projectId", item: "entity", order },
    /** The key doesn't say whether a row is in this one, only in which it would be. */
    leads: { scope: "projectId", where: { role: "Moderate" }, item: "entity", order },
  },
});

const memberService = qd.defineService(memberContract, {
  model: "projectMember",
  access: inherit({ from: projectContract, via: "projectId" }),
  collections: { team: { anchor: projectContract }, leads: { anchor: projectContract } },
  methods: {},
});

/** Guests: `name` holds the id of whoever has invited them. An email doesn't say whose list a guest is in. */
const guestContract = defineContract("guestService", {
  entity: z.object({ id: z.string(), name: z.string() }),
  methods: {},
  collections: { mine: { scope: "name", item: "entity", order } },
});

const guestService = qd.defineService(guestContract, {
  model: "user",
  access: owner("name"),
  collections: { mine: { scopeAccess: "self" } },
  methods: {},
});

type List = keyof (typeof taskContract)["collections"] & string;

interface StartOptions {
  /** Several servers in one process: `peeredCluster`. */
  readonly adapter?: ReturnType<typeof peeredCluster>["adapter"];
  /** The server keeps what the policies have read, and hears of a write as one in a process of its own does. */
  readonly keeps?: "with its writes" | "without its writes";
}

async function start({ adapter, keeps }: StartOptions = {}) {
  const app = await createTestApp({
    services: [projectService, taskService],
    db: h.db,
    storage:
      keeps === "without its writes" ? { ...h.storage, onWrite: () => () => undefined } : h.storage,
    ...(keeps === undefined ? {} : { access: { cacheMs: 60_000 } }),
    ...(adapter === undefined ? {} : { socket: { adapter } }),
    auth: {
      // Nobody gets in without an account.
      authenticate: async ({ auth }) => {
        const { userId } = (auth as { readonly principal: { readonly userId: string } }).principal;
        if ((await h.prisma.user.findUnique({ where: { id: userId } })) === null) {
          throw new QuickdrawError("UNAUTHENTICATED", "No such user");
        }
        return userId;
      },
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

/** Bo is out of P1, by a transaction. */
const takeBoOut = () =>
  h.db.$transaction(
    async (tx) =>
      await tx.projectMember.deleteMany({ where: { projectId: board.p1, userId: board.bo } }),
  );

const rename = (title: string) => (db: PrismaClient) =>
  db.task.update({ where: { id: board.t1 }, data: { title } });

/** The COMMIT gets no answer, and neither does whatever comes after it, until the test has the database go on. */
const silentAfter =
  (isStored: boolean): Fate =>
  async (commit, drop) => {
    await (isStored ? commit() : drop());
    line.goSilent();
    throw noAnswer();
  };

/** Waits for something that takes a moment, or more than a second when the database is silent. */
const eventually = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 4_000 });

/** Makes a call that the silent database holds back, and has the database go on once it's there. */
async function heldBack<T>(call: () => Promise<T>): Promise<T> {
  const before = line.waiting;
  const answer = call();
  answer.catch(() => undefined);
  // It reads whether it may, unless the server has kept that. Then it reads the row.
  await eventually(() => expect(line.waiting).toBeGreaterThan(before));
  line.goOn();
  return await answer;
}

/** A page of `userId` as a browser has it, not open yet. */
function visit(app: { readonly url: string }, userId: string): client.QuickdrawConnection {
  const connection = client.createQuickdrawConnection({
    url: app.url,
    auth: { principal: as(userId) },
    transports: ["websocket"],
    socketOptions: { reconnectionDelay: 20, reconnectionDelayMax: 50 },
  });
  connections.push(connection);
  return connection;
}

/** A page with P1's tasks: it comes back by itself when its connection is lost. */
function browse(app: { readonly url: string }, userId: string) {
  const connection = visit(app, userId);
  const sockets = new Set<string | undefined>();
  connection.subscribe(() => {
    if (connection.getState().status === "connected") {
      sockets.add(connection.socket.id);
    }
  });
  const tasks = client.holdCollection(
    client.liveStoreOf(connection),
    { contract: taskContract, collection: "board", scope: board.p1 },
    () => undefined,
  );
  connection.open();
  return {
    status: () => connection.getState().status,
    /** How many times it has connected. */
    connected: () => sockets.size,
    titles: () => tasks.current().items.map(({ title }) => title),
    items: () => tasks.current().items,
    /** Its line breaks, and it comes back by itself. */
    drop: () => connection.socket.io.engine.close(),
    error: () => tasks.current().error?.code,
  };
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

  it("a member who is taken out, by one write that spares an Admin", async () => {
    await check({ who: () => board.bo, take: () => Promise.resolve() }, "write", () =>
      h.db.projectMember.delete({ where: { ...gone().where, role: { not: "Admin" } } }),
    );
  });

  it("somebody whose grants are taken away, by one write that names them by their address", async () => {
    const { email } = await h.prisma.user.findUniqueOrThrow({ where: { id: board.ed } });
    await check({ who: () => board.ed, take: () => Promise.resolve() }, "write", () =>
      h.db.user.update({ where: { email }, data: { serviceAccess: {} } }),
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

/** What is done to P1's tasks, and how a page shows it. */
const changes = {
  "a task is created": {
    write: (db: Tx) => db.task.create({ data: { id: "new", projectId: board.p1, title: "New" } }),
    shows: () => [{ id: "new", title: "New" }, { title: "T1" }],
  },
  "a task is renamed": {
    write: (db: Tx) => db.task.update({ where: { id: board.t1 }, data: { title: "Renamed" } }),
    shows: () => [{ title: "Renamed" }],
  },
  "a task is deleted": {
    write: (db: Tx) => db.task.delete({ where: { id: board.t1 } }),
    shows: () => [],
  },
  "a number counts up": {
    write: (db: Tx) =>
      db.task.update({ where: { id: board.t1 }, data: { ordinal: { increment: 1 } } }),
    shows: () => [{ ordinal: 1 }],
  },
  "JSON changes": {
    write: (db: Tx) => db.task.update({ where: { id: board.t1 }, data: { details: { size: 7 } } }),
    shows: () => [{ details: { size: 7 } }],
  },
} as const;
type Tx = Pick<PrismaClient, "task">;

/** Both ways to write, and what gets no answer then. */
const ways = [
  ["a transaction", "COMMIT", (write) => h.db.$transaction(async (tx) => await write(tx))],
  ["one write", "write", (write) => write(h.db)],
] as const satisfies readonly (readonly [
  string,
  "COMMIT" | "write",
  (write: (db: Tx) => Promise<unknown>) => Promise<unknown>,
])[];

describe("everybody who has the list open gets what is stored, when the answer got lost", () => {
  const byId = (items: readonly { readonly id: string }[]) =>
    [...items].sort((one, other) => Number(other.id === "new") - Number(one.id === "new"));
  const each = Object.entries(changes).flatMap(([what, change]) =>
    ways.map(([way, picked, send]) => ({ what, way, picked, send, ...change })),
  );

  it.each(each)("$what, by $way", async ({ picked, send, write, shows }) => {
    const { app, run } = await start();
    const bosPage = browse(app, board.bo);
    await eventually(() => expect(bosPage.titles()).toEqual(["T1"]));
    line.next(picked, stored());
    await expect(run(() => send(write))).rejects.toMatchObject({ code: "TIMEOUT" });
    await eventually(() => expect(byId(bosPage.items())).toMatchObject(shows()));
    // Nobody lost anything, so nobody's connection was closed.
    expect(bosPage.connected()).toBe(1);
  });

  it.each(each)(
    "$what, by $way, and the page connects anew before the server knows",
    async ({ picked, send, write, shows }) => {
      const { app, run } = await start();
      const bosPage = browse(app, board.bo);
      await eventually(() => expect(bosPage.titles()).toEqual(["T1"]));
      line.next(picked, silentAfter(true));
      await expect(run(() => send(write))).rejects.toMatchObject({ code: "TIMEOUT" });
      bosPage.drop();
      await eventually(() => expect(bosPage.connected()).toBe(2));
      line.goOn();
      await eventually(() => expect(byId(bosPage.items())).toMatchObject(shows()));
    },
  );

  it("a form with all of its fields arrives late, and its title is the same", async () => {
    const { app, run } = await start();
    const bosPage = browse(app, board.bo);
    await eventually(() => expect(bosPage.titles()).toEqual(["T1"]));
    const where = { id: board.t1 };
    // The look sees the title that the row had before. The number is what comes late.
    const write = { title: "T1", ordinal: { increment: 1 } };
    line.next("write", notStored());
    await expect(run((db) => db.task.update({ where, data: write }))).rejects.toMatchObject({
      code: "TIMEOUT",
    });
    await app.frames.waitFor({ event: "qd:c", userId: board.bo });
    expect(bosPage.items()).toMatchObject([{ ordinal: 0 }]);
    await h.prisma.task.update({ where, data: write });
    await eventually(() => expect(bosPage.items()).toMatchObject([{ ordinal: 1 }]));
  });

  it.each(ways)("nobody hears anything when it isn't stored: %s", async (_way, picked, send) => {
    const { app, run, open, heard } = await start();
    await open(board.bo);
    for (const what of ["a task is created", "a task is renamed", "a task is deleted"] as const) {
      app.frames.clear();
      line.next(picked, notStored());
      await expect(run(() => send(changes[what].write))).rejects.toMatchObject({
        code: "TIMEOUT",
      });
      // It leaves after the look.
      await run(rename(`After: ${what}`));
      await app.frames.waitFor({ event: "qd:c", userId: board.bo });
      expect(heard(board.bo)).toHaveLength(1);
      expect(JSON.stringify(heard(board.bo))).toContain(`After: ${what}`);
    }
  });

  it.each(ways)(
    "nobody in another project hears anything, however long the database is away: %s",
    async (_way, picked, send) => {
      const { app, run, open } = await start();
      await open(board.bo);
      const edsPage = await app.connect(as(board.ed));
      expect(
        await emitWithAck(edsPage.socket, "qd:col:sub", {
          s: "taskService",
          c: "board",
          scope: board.p2,
        }),
      ).toMatchObject({ ok: true });
      app.frames.clear();
      line.next(picked, silentAfter(true));
      await expect(run(() => send(changes["a task is renamed"].write))).rejects.toMatchObject({
        code: "TIMEOUT",
      });
      // The first look has given up by then.
      await new Promise((go) => {
        setTimeout(go, 1_200);
      });
      expect(app.frames()).toEqual([]);
      line.goOn();
      await app.frames.waitFor({ event: "qd:c", userId: board.bo });
      expect(app.frames({ userId: board.ed })).toEqual([]);
      expect(edsPage.socket.connected).toBe(true);
    },
  );
});

describe("the page of whoever is out", () => {
  it("leaves the rooms, too, that the app has let it join", async () => {
    const { app, run, open } = await start();
    const [bosPage, cysPage] = [await open(board.bo), await open(board.cy)];
    for (const page of [bosPage, cysPage]) {
      await page.call.taskService.enter({ projectId: board.p1 });
    }
    line.next("COMMIT", stored());
    // What the app does once somebody is out never runs: `rooms.leave`.
    await expect(run(takeBoOut)).rejects.toMatchObject({ code: "TIMEOUT" });
    await eventually(() => expect(bosPage.socket.connected).toBe(false));
    app.server.rooms.emit(`project:${board.p1}`, taskContract, "rang", { bell: "door" });
    await app.frames.waitFor({ event: "qd:event", userId: board.cy });
    expect(app.frames({ event: "qd:event", userId: board.bo })).toEqual([]);
    expect(cysPage.socket.connected).toBe(true);
  });

  it("comes back by itself, and isn't let in", async () => {
    const { app, run } = await start();
    const bosPage = browse(app, board.bo);
    await eventually(() => expect(bosPage.titles()).toEqual(["T1"]));
    line.next("COMMIT", stored());
    await expect(run(takeBoOut)).rejects.toMatchObject({ code: "TIMEOUT" });
    await eventually(() => {
      expect(bosPage.connected()).toBe(2);
      expect(bosPage.error()).toBe("FORBIDDEN");
    });
    expect(bosPage.titles()).toEqual([]);
  });

  it("doesn't come back at all when the account is gone, though the app says nothing of it", async () => {
    const { app, run } = await start();
    const bosPage = browse(app, board.bo);
    await eventually(() => expect(bosPage.titles()).toEqual(["T1"]));
    line.next("COMMIT", stored());
    const goAway = () =>
      h.db.$transaction(async (tx) => await tx.user.delete({ where: { id: board.bo } }));
    await expect(run(goAway)).rejects.toMatchObject({ code: "TIMEOUT" });
    await eventually(() => expect(bosPage.status()).toBe("refused"));
    expect(bosPage.connected()).toBe(1);
  });

  it("isn't let in from what the server has kept", async () => {
    const { app, run } = await start({ keeps: "with its writes" });
    const calls = app.as(as(board.bo)).taskService;
    await expect(calls.get({ id: board.t1 })).resolves.toMatchObject({ title: "T1" });
    line.next("COMMIT", silentAfter(true));
    await expect(run(takeBoOut)).rejects.toMatchObject({ code: "TIMEOUT" });
    await expect(heldBack(() => calls.get({ id: board.t1 }))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("while nobody knows whether it's stored", () => {
  it.each([
    ["it was", true],
    ["it wasn't", false],
  ])("only the page of whoever is named connects anew: %s", async (_name, isStored) => {
    const others = Array.from({ length: 20 }, (_, k) => `other-${k}`);
    await h.prisma.user.createMany({
      data: others.map((id) => ({ id, name: id, email: `${id}@example.com` })),
    });
    await h.prisma.projectMember.createMany({
      data: others.map((userId) => ({ projectId: board.p1, userId, role: "Read" })),
    });
    const { app, run, open } = await start();
    const pages = await Promise.all(others.map(async (id) => await open(id)));
    const bosPage = browse(app, board.bo);
    await eventually(() => expect(bosPage.titles()).toEqual(["T1"]));
    app.frames.clear();

    line.next("COMMIT", silentAfter(isStored));
    await expect(run(takeBoOut)).rejects.toMatchObject({ code: "TIMEOUT" });
    await eventually(() => expect(bosPage.connected()).toBe(2));
    // It shows what it had, and says that it's reconnecting.
    expect(bosPage.titles()).toEqual(["T1"]);

    line.goOn();
    await eventually(() => expect(bosPage.error()).toBe(isStored ? "FORBIDDEN" : undefined));
    await run(rename("Later"));
    await app.frames.waitFor({ event: "qd:c", userId: others[0] });
    await eventually(() => expect(bosPage.titles()).toEqual(isStored ? [] : ["Later"]));
    // Nobody else noticed anything before that.
    const heard = app.frames().filter(({ userId }) => others.includes(userId ?? ""));
    expect(heard.every(({ data }) => JSON.stringify(data).includes("Later"))).toBe(true);
    expect(pages.every(({ socket }) => socket.connected)).toBe(true);
  });

  it("goes on looking: a COMMIT that arrives late takes them out as well", async () => {
    const { app, run, open, heard } = await start();
    await open(board.bo);
    await open(board.cy);
    line.next("COMMIT", notStored());
    await expect(run(takeBoOut)).rejects.toMatchObject({ code: "TIMEOUT" });
    // Until it arrives, bo is a member.
    await run(rename("Before"));
    await app.frames.waitFor({ event: "qd:c", userId: board.bo });
    await h.prisma.projectMember.deleteMany({
      where: { projectId: board.p1, userId: board.bo },
    });
    await app.frames.waitFor({ event: "qd:revoked", userId: board.bo });
    app.frames.clear();
    await run(rename("After"));
    await app.frames.waitFor({ event: "qd:c", userId: board.cy });
    expect(heard(board.bo)).toEqual([]);
  });
});

describe("when it isn't stored", () => {
  it.each(["COMMIT", "write"] as const)(
    "they go on reading, and nobody's page connects anew, after a lost %s",
    async (picked) => {
      const { app, run, open } = await start();
      const pages = [await open(board.bo), await open(board.cy)];
      line.next(picked, notStored());
      const write =
        picked === "COMMIT"
          ? takeBoOut
          : () =>
              h.db.projectMember.deleteMany({
                where: { projectId: board.p1, userId: board.bo },
              });
      await expect(run(write)).rejects.toMatchObject({ code: "TIMEOUT" });
      // It leaves after the look.
      await run(rename("They hear this"));
      for (const userId of [board.bo, board.cy]) {
        await app.frames.waitFor({ event: "qd:c", userId });
      }
      expect(app.frames({ event: "qd:revoked" })).toEqual([]);
      expect(pages.every(({ socket }) => socket.connected)).toBe(true);
    },
  );
});

describe("on another server", () => {
  /** The server that writes, and the one that has bo's page. */
  async function startTwo() {
    const cluster = peeredCluster();
    const writer = await start({ adapter: cluster.adapter, keeps: "with its writes" });
    const holder = await start({ adapter: cluster.adapter, keeps: "without its writes" });
    cluster.servers.push(writer.app.server.io, holder.app.server.io);
    return { writer, holder };
  }

  it("the page connects anew without an answer, and that server forgets what it has kept", async () => {
    const { writer, holder } = await startTwo();
    const bosPage = await holder.open(board.bo);
    const cysPage = await holder.open(board.cy);
    const call = holder.app.as(as(board.bo)).taskService;
    await expect(call.get({ id: board.t1 })).resolves.toMatchObject({ title: "T1" });
    line.next("COMMIT", silentAfter(true));
    await expect(writer.run(takeBoOut)).rejects.toMatchObject({ code: "TIMEOUT" });
    await eventually(() => expect(bosPage.socket.connected).toBe(false));
    expect(cysPage.socket.connected).toBe(true);
    await expect(heldBack(() => call.get({ id: board.t1 }))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("the page connects anew when the server that wrote closes before it knows", async () => {
    const { writer, holder } = await startTwo();
    const bosPage = await holder.open(board.bo);
    line.next("COMMIT", silentAfter(true));
    await expect(writer.run(takeBoOut)).rejects.toMatchObject({ code: "TIMEOUT" });
    // Its second isn't over, and nobody else looks.
    await writer.app.close();
    await eventually(() => expect(bosPage.socket.connected).toBe(false));
  });

  it("a message that makes no sense closes nothing", async () => {
    const { writer, holder } = await startTwo();
    const bosPage = await holder.open(board.bo);
    const say = (message: unknown): void => {
      writer.app.server.io.serverSideEmit("quickdraw:reconnect", message);
    };
    for (const message of [undefined, null, 7, {}, { users: board.bo }, { users: [7, "", null] }]) {
      say(message);
    }
    say({ users: [], changes: [null, {}, { service: 7 }, "projectService"] });
    await holder.run(rename("Still here"));
    await holder.app.frames.waitFor({ event: "qd:c", userId: board.bo });
    expect(bosPage.socket.connected).toBe(true);
    say({ users: [board.bo] });
    await eventually(() => expect(bosPage.socket.connected).toBe(false));
  });
});

describe("a row that is deleted by another key, so nobody knows its id", () => {
  const email = "guest@example.com";
  const deleteGuest = (db: PrismaClient) => db.user.delete({ where: { email } });
  const deleteBo = (db: PrismaClient) =>
    db.projectMember.delete({
      where: { projectId_userId: { projectId: board.p1, userId: board.bo } },
    });

  /** The server with these lists, what it has read, and whose grants it has asked for. */
  async function startLists(adapter?: ReturnType<typeof peeredCluster>["adapter"]) {
    const asked: string[] = [];
    const { storage, reads } = recordingStorage(h.storage);
    const app = await createTestApp({
      services: [projectService, memberService, guestService],
      db: h.db,
      storage,
      ...(adapter === undefined ? {} : { socket: { adapter } }),
      auth: {
        loadServiceAccess: (userId) => {
          asked.push(userId);
          return {};
        },
        serviceAccessSource: { model: "user", column: "serviceAccess" },
      },
    });
    apps.push(app as unknown as TestApp);
    const lose = async (write: (db: PrismaClient) => Promise<unknown>): Promise<void> => {
      line.next("write", stored());
      await expect(app.server.dispatcher.run(async () => await write(h.db))).rejects.toMatchObject({
        code: "TIMEOUT",
      });
    };
    return { app, reads, asked, lose };
  }

  type App = Awaited<ReturnType<typeof startLists>>["app"];

  /** Whoever is in P1, as the page of `userId` shows it. */
  function team(app: App, userId: string) {
    const connection = visit(app, userId);
    const list = client.holdCollection(
      client.liveStoreOf(connection),
      { contract: memberContract, collection: "team", scope: board.p1 },
      () => undefined,
    );
    connection.open();
    return () => list.current().items.map((row) => row.userId);
  }

  /** The guests of `userId`, as their page shows them: `undefined` until it knows. */
  function guests(app: App, userId: string) {
    const connection = visit(app, userId);
    const list = client.holdCollection(
      client.liveStoreOf(connection),
      { contract: guestContract, collection: "mine", scope: userId },
      () => undefined,
    );
    connection.open();
    return () => (list.current().isLoading ? undefined : list.current().items.map(({ id }) => id));
  }

  /** What the lists of `userId` heard. */
  const deltas = (app: App, userId: string): unknown[] =>
    app
      .frames({ event: "qd:c", userId })
      .flatMap(({ data }) => (data as { readonly deltas: readonly unknown[] }).deltas);

  it("the list that the key names is loaded again, and nobody sees the key", async () => {
    const { app, lose } = await startLists();
    const people = team(app, board.cy);
    await eventually(() => expect(people().sort()).toEqual([board.bo, board.cy].sort()));
    app.frames.clear();
    await lose(deleteBo);
    await app.frames.waitFor({ event: "qd:c", userId: board.cy });
    expect(JSON.stringify(app.frames())).not.toContain("?{");
    expect(deltas(app, board.cy)).toEqual([{ t: "reset" }]);
    await eventually(() => expect(people()).toEqual([board.cy]));
  });

  it("no other list hears of it, and whoever watches that one reads it again", async () => {
    const { app, lose } = await startLists();
    const [cysPage, edsPage] = [await app.connect(as(board.cy)), await app.connect(as(board.ed))];
    const s = "memberService";
    for (const [{ socket }, scope] of [
      [cysPage, board.p1] as const,
      [edsPage, board.p2] as const,
    ]) {
      for (const c of ["team", "leads"]) {
        expect(await emitWithAck(socket, "qd:col:sub", { s, c, scope })).toMatchObject({
          ok: true,
        });
        const topic = `${c}:${scope}`;
        expect(await emitWithAck(socket, "qd:watch", { s, topic })).toEqual({ ok: true });
      }
    }
    app.frames.clear();
    await lose(deleteBo);
    // The second list leaves out whoever has another role. It may have had the row.
    for (const c of ["team", "leads"]) {
      const topic = `${c}:${board.p1}`;
      const isIt = ({ data }: { readonly data: unknown }) =>
        (data as { topic?: string }).topic === topic;
      await app.frames.waitFor({ event: "qd:changed", userId: board.cy, where: isIt });
    }
    expect(app.frames({ event: "qd:c" }).map(({ data }) => data)).toEqual([
      { s, c: "team", scope: board.p1, rev: expect.any(Number), deltas: [{ t: "reset" }] },
      { s, c: "leads", scope: board.p1, rev: expect.any(Number), deltas: [{ t: "reset" }] },
    ]);
    expect(app.frames({ userId: board.ed })).toEqual([]);
  });

  it("every open list of these rows is loaded again when the key doesn't say which one it was in", async () => {
    const guest = await h.prisma.user.create({ data: { email, name: board.ada } });
    const { app, asked, lose } = await startLists();
    const [adas, eds] = [guests(app, board.ada), guests(app, board.ed)];
    await eventually(() => {
      expect(adas()).toEqual([guest.id]);
      expect(eds()).toEqual([]);
    });
    app.frames.clear();
    await lose(deleteGuest);
    // Ed has nothing to do with it, and doesn't get to know whose account is gone.
    await app.frames.waitFor({ event: "qd:c", userId: board.ed });
    expect(JSON.stringify(app.frames())).not.toContain(email);
    for (const userId of [board.ada, board.ed]) {
      const said = deltas(app, userId).map((delta) => JSON.stringify(delta));
      expect(new Set(said)).toEqual(new Set(['{"t":"reset"}']));
    }
    await eventually(() => expect(adas()).toEqual([]));
    // Nor is the app asked for the grants of a user who doesn't exist.
    expect(asked.filter((userId) => userId.includes(email))).toEqual([]);
  });

  it("a page that shows the row itself loses it, and another row stays", async () => {
    const rows = await h.prisma.projectMember.findMany({ where: { projectId: board.p1 } });
    const { app, lose } = await startLists();
    const page = await app.connect(as(board.ada));
    const ids = rows.map(({ id }) => id);
    expect(await emitWithAck(page.socket, "qd:sub", { s: "memberService", ids })).toMatchObject({
      ok: true,
      r: [{ ok: true }, { ok: true }],
    });
    await lose(deleteBo);
    await app.frames.waitFor({ event: "qd:revoked", userId: board.ada });
    expect(app.frames({ event: "qd:revoked" }).map(({ data }) => data)).toEqual([
      {
        kind: "entity",
        reason: "access",
        s: "memberService",
        id: rows.find(({ userId }) => userId === board.bo)?.id,
      },
    ]);
  });

  it("another server has its lists loaded again, too, and doesn't get to see the key", async () => {
    await h.prisma.user.create({ data: { email, name: board.ada } });
    const cluster = peeredCluster();
    const writer = await startLists(cluster.adapter);
    const holder = await startLists(cluster.adapter);
    cluster.servers.push(writer.app.server.io, holder.app.server.io);
    const { adapter } = writer.app.server.io.sockets;
    const [toServers, toRooms] = [
      vi.spyOn(adapter, "serverSideEmit"),
      vi.spyOn(adapter, "broadcast"),
    ];
    const adas = guests(holder.app, board.ada);
    await eventually(() => expect(adas()).toHaveLength(1));
    await writer.lose(deleteGuest);
    await writer.lose(deleteBo);
    // Lists hang on this one: which of them have to close, nobody knows either.
    await writer.app.server.dispatcher.run(() =>
      Promise.resolve(h.storage.unitOfWork.touch?.("project", ['?{"slug":1}'], { removed: true })),
    );
    await holder.app.frames.waitFor({ event: "qd:c", userId: board.ada });
    // An adapter sends the names of the rooms, too, which are in a set.
    const said = JSON.stringify(
      [toServers.mock.calls, toRooms.mock.calls],
      (_key, value: unknown) => (value instanceof Set ? [...value] : value),
    );
    expect(said).toContain("quickdraw:access-changed");
    expect(said).toContain("quickdraw:collection-unnamed");
    expect(said).not.toContain(email);
    expect(said).not.toContain("?{");
    expect(JSON.stringify(holder.app.frames())).not.toContain(email);
    await eventually(() => expect(adas()).toEqual([]));
    // No row has such a name, and a table of UUIDs would refuse to look for it.
    expect(JSON.stringify([writer.reads, holder.reads])).not.toContain("?{");
  });
});
