// The order in which messages and reads about one user's grants may finish on
// a node (`grants.ts`, `grantReads.ts`, `grantState.ts`): whatever it is, the node ends with
// the grants that are stored, a message never gives any, and what a message
// lacks is gone at once, whether the node reads the grants slowly or not at
// all. The messages are handed to the node as another one's would be, and
// the test decides when each read finishes. The ways a message comes late
// behind a real Valkey are `test/cluster/grants.test.ts`'s. The passes that a
// change makes over the user's subscriptions have their own tests, without a
// server.

import { EventEmitter } from "node:events";
import { Manager } from "socket.io-client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineContract, type EntityFrame } from "../../index";
import { createHarness, type Harness } from "../../prisma/__tests__/harness";
import { createTestApp, type TestApp } from "../../testing/index";
import { captureLogger, deferred, tick, type Deferred } from "../__tests__/fixtures";
import { as, seedBoard, type Board } from "../access/__tests__/board";
import { defineTaskService, projectService, qd as liveQd, sub } from "../emit/__tests__/live";
import { resolver, type Principal, type ServiceGrants } from "../index";
import { entityRoom } from "../../contract/names";
import { PROTOCOL_VERSION } from "../../protocol/version";
import { frames, settle } from "../realtime/__tests__/fixture";
import { createGrantReads, lowerGrants, sameGrants } from "./grantReads";
import { createHandshakes, createPasses } from "./grantState";
import { GRANTS_EVENT } from "./pushes";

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

const NONE: ServiceGrants = {};
const ADMIN: ServiceGrants = { taskService: "Admin" };

/** Has `app` hear from another node that it reloaded di's grants and found `serviceAccess`; its answer. */
function hear(
  { server }: { readonly server: Pick<TestApp["server"], "io"> },
  serviceAccess: ServiceGrants,
): Promise<unknown> {
  const sockets = server.io.sockets as unknown as { _onServerSideEmit(args: unknown[]): void };
  return new Promise((resolve) => {
    const payload = { userId: board.di, serviceAccess, deployment: "quickdraw" };
    sockets._onServerSideEmit([GRANTS_EVENT, payload, resolve]);
  });
}

/** An in-process caller, as far as these tests call it. */
interface TaskCaller {
  readonly taskService: { get(input: { readonly id: string }): Promise<unknown> };
}

/** A node with a socket of di's that holds `held`, whose reads of the grants the test finishes. */
async function node(held: ServiceGrants, options: { readonly loads?: false } = {}) {
  /** The reads that are out, in the order they began. */
  const reads: Deferred<ServiceGrants>[] = [];
  const logger = captureLogger();
  const loadServiceAccess = (): Promise<ServiceGrants> => {
    const read = deferred<ServiceGrants>();
    reads.push(read);
    return read.promise;
  };
  const app = await createTestApp({
    services: [projectService, defineTaskService()],
    db: h.db,
    logger,
    auth: options.loads === false ? {} : { loadServiceAccess },
  });
  apps.push(app as unknown as TestApp);
  const di = await app.connect(as(board.di, held));
  const { io } = app.server;
  return {
    app,
    di,
    reads,
    logger,
    told: frames<{ serviceAccess: ServiceGrants }>(di, "qd:access"),
    revoked: frames(di, "qd:revoked"),
    holds: () => io.sockets.sockets.get(di.socket.id ?? "")?.data.principal?.serviceAccess,
    hears: (serviceAccess: ServiceGrants) => hear(app, serviceAccess),
  };
}

/** Whether `promise` settled within a few turns of the event loop. */
async function settledSoon(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  void promise.then(() => {
    settled = true;
  });
  await vi.waitFor(() => expect(settled).toBe(true), 500).catch(() => undefined);
  return settled;
}

describe("another node's message about a user's grants", () => {
  it("gives nothing itself: the grants it names come with this node's own read", async () => {
    const { hears, holds, reads } = await node(NONE);
    const answered = hears(ADMIN);
    await tick();
    expect(holds()).toEqual(NONE);
    reads[0]?.resolve(ADMIN);
    expect(await answered).toBe(true);
    expect(holds()).toEqual(ADMIN);
  });

  it("is followed by a notice to the client once this node gave its sockets the grants", async () => {
    const { hears, holds, reads, told, di } = await node(NONE);
    const answered = hears(ADMIN);
    await settle(di);
    // A page that heard now would load again and be refused here.
    expect(told).toEqual([]);
    reads[0]?.resolve(ADMIN);
    await answered;
    expect(holds()).toEqual(ADMIN);
    await settle(di);
    expect(told).toEqual([{ serviceAccess: ADMIN }]);
  });

  it("is told at once to a page that loses something, while the read is still out, and once", async () => {
    const { hears, holds, reads, told, di } = await node(ADMIN);
    const heldThen: unknown[] = [];
    di.socket.on("qd:access", () => heldThen.push(holds()));
    const removal = hears(NONE);
    await settle(di);
    expect(told).toEqual([{ serviceAccess: NONE }]);
    expect(heldThen).toEqual([NONE]);
    reads[0]?.resolve(NONE);
    await removal;
    await settle(di);
    expect(told).toHaveLength(1);
  });

  it("that changes nothing is told to each page at once, while the read is still out, and once", async () => {
    const { app, hears, reads, told, di } = await node(ADMIN);
    const other = await app.connect(as(board.di, ADMIN));
    const otherTold = frames<{ serviceAccess: ServiceGrants }>(other, "qd:access");
    await hears(ADMIN);
    await Promise.all([settle(di), settle(other)]);
    expect(told).toEqual([{ serviceAccess: ADMIN }]);
    expect(otherTold).toEqual([{ serviceAccess: ADMIN }]);
    reads[0]?.resolve(ADMIN);
    await tick();
    await Promise.all([settle(di), settle(other)]);
    expect(told).toHaveLength(1);
    expect(otherTold).toHaveLength(1);
  });

  it("that names a new grant is told to a page once when the read fails, with what its socket holds", async () => {
    const { hears, reads, told, di } = await node(NONE);
    const answered = hears(ADMIN);
    await settle(di);
    expect(told).toEqual([]);
    reads[0]?.reject(new Error("the database is down"));
    expect(await answered).toBe(false);
    await settle(di);
    expect(told).toEqual([{ serviceAccess: NONE }]);
  });

  it("is not told for a socket that left during the read, when its page is back on the same connection", async () => {
    const { app, hears, reads } = await node(NONE);
    const { io } = app.server;
    // Another namespace of the app keeps the connection open.
    io.of("/chat").on("connection", () => undefined);
    let brings = NONE;
    let knows: unknown;
    const manager = new Manager(app.url, { transports: ["websocket"], autoConnect: false });
    const chat = manager.socket("/chat");
    const page = manager.socket("/", {
      auth: (send) => {
        const qd = { protocol: PROTOCOL_VERSION, client: "test" };
        send({ principal: as(board.di, brings), qd });
      },
    });
    const learn = (frame: { readonly serviceAccess: ServiceGrants }): void => {
      knows = frame.serviceAccess;
    };
    page.on("qd:hello", learn);
    page.on("qd:access", learn);
    try {
      chat.connect();
      page.connect();
      await vi.waitFor(() => {
        expect(chat.connected).toBe(true);
        expect(knows).toEqual(NONE);
      });
      const left = page.id ?? "";
      const answered = hears(ADMIN);
      page.disconnect();
      await vi.waitFor(() => {
        expect(io.sockets.sockets.has(left)).toBe(false);
      });
      brings = ADMIN;
      page.connect();
      await vi.waitFor(() => {
        expect(knows).toEqual(ADMIN);
      });
      reads[0]?.resolve(ADMIN);
      await answered;
      // Whatever was sent on the connection before this answer is there with it.
      const answer = new Promise((resolve) => {
        page.once("test:last", resolve);
      });
      io.sockets.sockets.get(page.id ?? "")?.emit("test:last");
      await answer;
      expect(knows).toEqual(ADMIN);
    } finally {
      page.disconnect();
      chat.disconnect();
    }
  });

  it("that is older than what the sockets hold gives nothing back, not for a moment", async () => {
    const { hears, holds, reads, told, di } = await node(NONE);
    const late = hears(ADMIN);
    await tick();
    expect(holds()).toEqual(NONE);
    reads[0]?.resolve(NONE);
    await late;
    expect(holds()).toEqual(NONE);
    // The page hears what its socket holds, never what the message named.
    await settle(di);
    expect(told).toEqual([{ serviceAccess: NONE }]);
  });

  it("gives nothing back when the read fails, and says so", async () => {
    const { hears, holds, reads, logger } = await node({ taskService: "Read" });
    const late = hears({ taskService: "Admin", projectService: "Admin" });
    reads[0]?.reject(new Error("the database is down"));
    expect(await late).toBe(false);
    expect(holds()).toEqual({ taskService: "Read" });
    expect(logger.at("error").map(({ message }) => message)).toEqual([
      expect.stringContaining("Reading a user's changed grants failed"),
    ]);
  });

  it("takes away what it lacks at once, and is answered before a slow read", async () => {
    const { hears, holds, reads, di, revoked } = await node(ADMIN);
    // Only the service-wide grant lets di read T2.
    expect(await sub(di, "taskService", [board.t2])).toMatchObject({ r: [{ ok: true }] });
    const removal = hears(NONE);
    expect(holds()).toEqual(NONE);
    expect(await settledSoon(removal)).toBe(true);
    expect(reads).toHaveLength(1);
    await settle(di);
    expect(revoked).toHaveLength(1);
    reads[0]?.resolve(NONE);
    await tick();
    expect(holds()).toEqual(NONE);
  });

  it("takes away what it lacks when the read fails, and without a loader", async () => {
    const failing = await node(ADMIN);
    const removal = failing.hears({ taskService: "Read" });
    failing.reads[0]?.reject(new Error("the database is down"));
    expect(await removal).toBe(true);
    expect(failing.holds()).toEqual({ taskService: "Read" });
    const without = await node(ADMIN, { loads: false });
    expect(await without.hears(NONE)).toBe(true);
    expect(without.holds()).toEqual(NONE);
    expect(await without.hears(ADMIN)).toBe(false);
    expect(without.holds()).toEqual(NONE);
  });

  it("has the in-process callers of this node load their grants again", async () => {
    const { app, hears, reads } = await node(ADMIN);
    const caller = app.server.dispatcher.caller({ userId: board.di }) as unknown as TaskCaller;
    const before = caller.taskService.get({ id: board.t2 });
    reads[0]?.resolve(ADMIN);
    // Only the service-wide grant lets di read T2.
    expect(await before).toMatchObject({ id: board.t2 });
    const removal = hears(NONE);
    const after = caller.taskService.get({ id: board.t2 });
    for (const read of reads) {
      read.resolve(NONE);
    }
    await expect(after).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await removal).toBe(true);
  });

  it("reads nothing for a user without a socket on this node", async () => {
    const { hears, reads, di, app } = await node(NONE);
    di.close();
    await vi.waitFor(() => {
      expect(app.server.io.sockets.sockets.size).toBe(0);
    });
    expect(await hears(ADMIN)).toBe(true);
    expect(reads).toEqual([]);
  });
});

describe("reads of a user's grants that overlap", () => {
  it.each([
    ["in the order they began", [0, 1]],
    ["in reverse", [1, 0]],
  ])("end with what is stored when they finish %s", async (_name, order) => {
    for (const [older, newer] of [
      [ADMIN, NONE],
      [NONE, ADMIN],
    ] as const) {
      const { hears, holds, reads, told, di } = await node(NONE);
      const answers = [hears(older), hears(newer)];
      const found = [older, newer];
      for (const n of order) {
        reads[n]?.resolve(found[n] ?? {});
        await tick();
        if (newer === NONE) {
          expect(holds()).toEqual(NONE);
        }
      }
      await Promise.all(answers);
      expect(holds()).toEqual(newer);
      await settle(di);
      expect(told.at(-1)).toEqual({ serviceAccess: newer });
    }
  });

  it("give nothing from the older one when the newer failed, in either order", async () => {
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      const { hears, holds, reads } = await node(NONE);
      const answers = [hears(ADMIN), hears(NONE)];
      for (const n of order) {
        if (n === 0) {
          reads[0]?.resolve(ADMIN);
        } else {
          reads[1]?.reject(new Error("the database is down"));
        }
        await tick();
      }
      await Promise.all(answers);
      expect(holds()).toEqual(NONE);
    }
  });

  it("end with what is stored when access.refresh meets another node's message", async () => {
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      // The refresh read the grants before they were taken away; the message came meanwhile.
      const first = await node(NONE);
      const refreshed = first.app.server.access.refresh(board.di);
      const heard = first.hears(NONE);
      const found = [ADMIN, NONE];
      for (const n of order) {
        first.reads[n]?.resolve(found[n] ?? {});
        await tick();
        expect(first.holds()).toEqual(NONE);
      }
      await Promise.all([refreshed, heard]);
      expect(first.holds()).toEqual(NONE);
      await settle(first.di);
      expect(first.told.at(-1)).toEqual({ serviceAccess: NONE });

      // The message came first, and the refresh began while it was read.
      const second = await node(NONE);
      const older = second.hears(NONE);
      const newer = second.app.server.access.refresh(board.di);
      const then = [NONE, ADMIN];
      for (const n of order) {
        second.reads[n]?.resolve(then[n] ?? {});
        await tick();
      }
      expect(await newer).toEqual(ADMIN);
      await older;
      expect(second.holds()).toEqual(ADMIN);
    }
  });

  it("a refresh takes grants away at once, also while a read that began later is out or failed", async () => {
    const { app, hears, holds, reads } = await node(ADMIN);
    const refreshed = app.server.access.refresh(board.di);
    const heard = hears(ADMIN);
    reads[0]?.resolve(NONE);
    expect(await refreshed).toEqual(NONE);
    expect(holds()).toEqual(NONE);
    reads[1]?.reject(new Error("the database is down"));
    await heard;
    expect(holds()).toEqual(NONE);
  });

  it("two refreshes give nothing from the older one while the newer is out", async () => {
    const { app, holds, reads } = await node(NONE);
    const both = [app.server.access.refresh(board.di), app.server.access.refresh(board.di)];
    reads[0]?.resolve(ADMIN);
    await both[0];
    expect(holds()).toEqual(NONE);
    reads[1]?.resolve(NONE);
    expect(await both[1]).toEqual(NONE);
    expect(holds()).toEqual(NONE);
  });

  it("two refreshes resolve with the newer grants when the older finishes last", async () => {
    const { app, holds, reads } = await node(ADMIN);
    const both = [app.server.access.refresh(board.di), app.server.access.refresh(board.di)];
    reads[1]?.resolve(NONE);
    expect(await both[1]).toEqual(NONE);
    reads[0]?.resolve(ADMIN);
    expect(await both[0]).toEqual(NONE);
    expect(holds()).toEqual(NONE);
  });
});

describe("a removal, when a listener of the app throws as a page is told", () => {
  it.each(["another node's message", "access.refresh"])(
    "still reaches every socket and its open rows: %s",
    async (how) => {
      const { app, di, hears, reads, logger } = await node(ADMIN);
      const { io } = app.server;
      const tabs = [
        di,
        await app.connect(as(board.di, ADMIN)),
        await app.connect(as(board.di, ADMIN)),
      ];
      for (const tab of tabs) {
        // Only the service-wide grant lets di read T2.
        expect(await sub(tab, "taskService", [board.t2])).toMatchObject({ r: [{ ok: true }] });
      }
      const open = () =>
        [...io.sockets.adapter.rooms.keys()].filter((room) => room.includes(board.t2));
      expect(open()).not.toEqual([]);
      io.sockets.sockets.get(di.socket.id ?? "")?.onAnyOutgoing((event: string) => {
        if (event === "qd:access") {
          throw new Error("a listener of the app");
        }
      });
      const done = how === "access.refresh" ? app.server.access.refresh(board.di) : hears(NONE);
      reads[0]?.resolve(NONE);
      await done;
      expect(
        tabs.map(({ socket }) => io.sockets.sockets.get(socket.id ?? "")?.data.principal),
      ).toEqual(tabs.map(() => expect.objectContaining({ serviceAccess: NONE })));
      expect(open()).toEqual([]);
      expect(logger.at("error").map(({ message }) => message)).toEqual([
        expect.stringContaining("Telling a page"),
      ]);
    },
  );
});

describe("access.refresh on a node", () => {
  it.each([
    ["changes nothing", ADMIN],
    ["takes a grant away", NONE],
  ])("tells each page of the user once when it %s", async (_name, found) => {
    const { app, reads, told, di } = await node(ADMIN);
    const other = await app.connect(as(board.di, ADMIN));
    const otherTold = frames<{ serviceAccess: ServiceGrants }>(other, "qd:access");
    const refreshed = app.server.access.refresh(board.di);
    reads[0]?.resolve(found);
    await refreshed;
    await Promise.all([settle(di), settle(other)]);
    expect(told).toEqual([{ serviceAccess: found }]);
    expect(otherTold).toEqual([{ serviceAccess: found }]);
  });

  it("tells a page what its socket holds while a later read is still out", async () => {
    const { app, holds, reads, told, di } = await node(NONE);
    const both = [app.server.access.refresh(board.di), app.server.access.refresh(board.di)];
    // The older read may be out of date, so its grant is not given.
    reads[0]?.resolve(ADMIN);
    await both[0];
    await settle(di);
    expect(holds()).toEqual(NONE);
    expect(told).toEqual([{ serviceAccess: NONE }]);
    reads[1]?.resolve(ADMIN);
    await both[1];
    await settle(di);
    expect(told.slice(1)).toEqual([{ serviceAccess: ADMIN }]);
  });
});

/** A server whose sockets sign in as the principal they connect with, once the test lets each. */
async function handshaking(stored: (userId: string) => ServiceGrants | Promise<ServiceGrants>) {
  const entered: Deferred<void>[] = [];
  const reads: string[] = [];
  const app = await createTestApp({
    services: [projectService, defineTaskService()],
    db: h.db,
    auth: {
      authenticate: async ({ auth }) => {
        const gate = deferred();
        entered.push(gate);
        await gate.promise;
        return auth.principal as Principal;
      },
      loadServiceAccess: (userId) => {
        reads.push(userId);
        return stored(userId);
      },
    },
  });
  apps.push(app as unknown as TestApp);
  return {
    app,
    reads,
    entered,
    /** Begins a handshake; resolves once `authenticate` runs. */
    async begins(principal: Principal) {
      const count = entered.length;
      const connecting = app.connect(principal);
      await vi.waitFor(() => {
        expect(entered).toHaveLength(count + 1);
      });
      return { connecting, signIn: () => entered[count]?.resolve() };
    },
    holds: (connection: { readonly socket: { readonly id?: string | undefined } }) =>
      app.server.io.sockets.sockets.get(connection.socket.id ?? "")?.data.principal?.serviceAccess,
  };
}

describe("a socket that connects while grants change", () => {
  it.each([
    ["none, of a user with stored grants", (): string => board.di, NONE],
    ["its own, of an id that is no user", (): string => "machine:1", { projectService: "Admin" }],
  ] as const)(
    "keeps the grants it brought when they are somebody else's: %s",
    async (_name, id, brought) => {
      const { app, reads, begins, holds } = await handshaking(() => ADMIN);
      const open = await begins(as(id(), brought));
      open.signIn();
      const before = await open.connecting;
      const { connecting, signIn } = await begins(as(id(), brought));
      await app.server.access.refresh(board.cy);
      signIn();
      const connection = await connecting;
      await settle(connection);
      await tick();
      expect(holds(connection)).toEqual(brought);
      expect(holds(before)).toEqual(brought);
      // One read, the refresh's own.
      expect(reads).toEqual([board.cy]);
    },
  );

  it("ends with the stored grants when they are its own user's, and its page hears them", async () => {
    const found: Deferred<ServiceGrants>[] = [];
    const { app, begins, holds } = await handshaking((): Promise<ServiceGrants> => {
      const read = deferred<ServiceGrants>();
      found.push(read);
      return read.promise;
    });
    const { connecting, signIn } = await begins(as(board.di, ADMIN));
    const refreshed = app.server.access.refresh(board.di);
    found[0]?.resolve(NONE);
    await refreshed;
    signIn();
    const connection = await connecting;
    const told = frames<{ serviceAccess: ServiceGrants }>(connection, "qd:access");
    await vi.waitFor(() => {
      expect(found).toHaveLength(2);
    });
    found[1]?.resolve(NONE);
    await vi.waitFor(() => {
      expect(holds(connection)).toEqual(NONE);
    });
    await settle(connection);
    expect(told).toEqual([{ serviceAccess: NONE }]);
  });

  it("ends with the stored grants too when another handshake of its user read them first", async () => {
    const found: Deferred<ServiceGrants>[] = [];
    const { app, begins, holds } = await handshaking((): Promise<ServiceGrants> => {
      const read = deferred<ServiceGrants>();
      found.push(read);
      return read.promise;
    });
    const first = await begins(as(board.di, ADMIN));
    // Another node's message, before the grants changed again.
    const earlier = app.server.access.refresh(board.di);
    found[0]?.resolve(ADMIN);
    await earlier;
    // This one's sign-in read the grants before the change, too.
    const second = await begins(as(board.di, ADMIN));
    const refreshed = app.server.access.refresh(board.di);
    first.signIn();
    const one = await first.connecting;
    await vi.waitFor(() => {
      expect(found).toHaveLength(3);
    });
    // The first socket's read began after the refresh's, and overtakes it.
    found[2]?.resolve(NONE);
    await vi.waitFor(() => {
      expect(holds(one)).toEqual(NONE);
    });
    // The refresh counts from its beginning: the second socket connects before its read is back.
    second.signIn();
    const two = await second.connecting;
    found[1]?.resolve(NONE);
    await refreshed;
    await vi.waitFor(() => {
      expect(found).toHaveLength(4);
    });
    found[3]?.resolve(NONE);
    await vi.waitFor(() => {
      expect(holds(two)).toEqual(NONE);
    });
  });

  it("ends with the stored grants when another node's message came during its handshake", async () => {
    const { app, reads, begins, holds } = await handshaking(() => NONE);
    const { connecting, signIn } = await begins(as(board.di, ADMIN));
    expect(await hear(app, NONE)).toBe(true);
    // No socket of di's is here yet, so the node read nothing for the message itself.
    expect(reads).toEqual([]);
    signIn();
    const connection = await connecting;
    await vi.waitFor(() => {
      expect(holds(connection)).toEqual(NONE);
    });
    expect(reads).toEqual([board.di]);
  });

  it.each([
    ["given, while its own read is still out", ADMIN, false],
    ["given, when its own read failed", ADMIN, true],
    ["taken away, while its own read is still out", NONE, false],
    ["taken away, when its own read failed", NONE, true],
  ] as const)("holds up nothing that a reload finds: %s", async (_name, now, fails) => {
    const before = now === ADMIN ? NONE : ADMIN;
    const found: Deferred<ServiceGrants>[] = [];
    const { app, begins, holds } = await handshaking((): Promise<ServiceGrants> => {
      const read = deferred<ServiceGrants>();
      found.push(read);
      return read.promise;
    });
    const first = await begins(as(board.di, before));
    first.signIn();
    const open = await first.connecting;
    const second = await begins(as(board.di, before));
    const refreshed = app.server.access.refresh(board.di);
    second.signIn();
    const connecting = await second.connecting;
    await vi.waitFor(() => {
      expect(found).toHaveLength(2);
    });
    if (fails) {
      found[1]?.reject(new Error("the database is down"));
      await tick();
    }
    found[0]?.resolve(now);
    expect(await refreshed).toEqual(now);
    expect(holds(open)).toEqual(now);
    expect(holds(connecting)).toEqual(now);
    found[1]?.resolve(now);
    await tick();
    expect(holds(open)).toEqual(now);
  });

  it("tells each page of the change once, one that signs in meanwhile too", async () => {
    const TABS = 8;
    const found: Deferred<ServiceGrants>[] = [];
    const { app, begins, holds } = await handshaking((): Promise<ServiceGrants> => {
      const read = deferred<ServiceGrants>();
      found.push(read);
      return read.promise;
    });
    const first = await begins(as(board.di, NONE));
    first.signIn();
    const open = await first.connecting;
    const tabs: Awaited<ReturnType<typeof begins>>[] = [];
    for (let n = 0; n < TABS; n += 1) {
      tabs.push(await begins(as(board.di, NONE)));
    }
    const refreshed = app.server.access.refresh(board.di);
    for (const { signIn } of tabs) {
      signIn();
    }
    const connections = [open, ...(await Promise.all(tabs.map(({ connecting }) => connecting)))];
    const told = connections.map((page) =>
      frames<{ serviceAccess: ServiceGrants }>(page, "qd:access"),
    );
    await vi.waitFor(() => {
      expect(found).toHaveLength(TABS + 1);
    });
    for (const read of found) {
      read.resolve(ADMIN);
    }
    await refreshed;
    await tick();
    await Promise.all(connections.map((connection) => settle(connection)));
    expect(connections.map((connection) => holds(connection))).toEqual(
      connections.map(() => ADMIN),
    );
    expect(told).toEqual(connections.map(() => [{ serviceAccess: ADMIN }]));
  });

  it("reads them again for itself alone: its second read counts for no other handshake", async () => {
    const { app, reads, begins } = await handshaking(() => NONE);
    const first = await begins(as(board.di, NONE));
    await app.server.access.refresh(board.di);
    // This handshake began after the change, so what it brings is not older.
    const second = await begins(as(board.di, NONE));
    first.signIn();
    await settle(await first.connecting);
    // The refresh's read, and the second one of the socket whose handshake it met.
    expect(reads).toEqual([board.di, board.di]);
    second.signIn();
    await settle(await second.connecting);
    expect(reads).toHaveLength(2);
  });

  it("does not make an in-process caller read its grants again", async () => {
    const { app, reads, begins } = await handshaking(() => NONE);
    const caller = app.server.dispatcher.caller({ userId: board.ada }) as unknown as TaskCaller;
    const { connecting, signIn } = await begins(as(board.di, NONE));
    await app.server.access.refresh(board.di);
    await caller.taskService.get({ id: board.t1 });
    signIn();
    await settle(await connecting);
    await caller.taskService.get({ id: board.t1 });
    // The refresh's, the caller's one, and the connecting socket's.
    expect(reads).toEqual([board.di, board.ada, board.di]);
  });
});

describe("an open row's level", () => {
  const notesContract = defineContract("notesService", {
    entity: z.object({ id: z.string(), title: z.string(), notes: z.string().nullable() }),
    fields: { notes: "Admin" },
    methods: {},
  });

  /** A node whose notes service asks the app's own policy, each pass held until the test lets it. */
  async function withPolicy() {
    const passes: { readonly level: string; readonly gate: Deferred<void> }[] = [];
    let holding = false;
    const reads: Deferred<ServiceGrants>[] = [];
    const notesService = liveQd.defineService(notesContract, {
      model: "task",
      access: resolver({
        // Everybody reads a task; `Moderate` sees its notes too.
        levelsFor: async (principal, ids): Promise<Record<string, "Read" | "Admin">> => {
          const level: "Read" | "Admin" =
            principal.serviceAccess?.notesService === "Moderate" ? "Admin" : "Read";
          if (holding) {
            const gate = deferred();
            passes.push({ level, gate });
            await gate.promise;
          }
          return Object.fromEntries(ids.map((id) => [id, level]));
        },
        reads: "none",
      }),
      methods: {},
    });
    const app = await createTestApp({
      services: [projectService, defineTaskService(), notesService],
      db: h.db,
      auth: {
        loadServiceAccess: () => {
          const read = deferred<ServiceGrants>();
          reads.push(read);
          return read.promise;
        },
      },
    });
    apps.push(app as unknown as TestApp);
    const { io } = app.server;
    return {
      app,
      passes,
      reads,
      hold: () => {
        holding = true;
      },
      /** Lets every pass finish, the ones to come too. */
      release: () => {
        holding = false;
        for (const { gate } of passes) {
          gate.resolve();
        }
      },
      hears: (serviceAccess: ServiceGrants) => hear(app, serviceAccess),
      levels: () =>
        (["Read", "Admin"] as const).filter(
          (level) =>
            (io.sockets.adapter.rooms.get(entityRoom("notesService", board.t1, level))?.size ?? 0) >
            0,
        ),
    };
  }

  const MODERATE: ServiceGrants = { notesService: "Moderate" };

  it("follows a grant this node read, with the row's new fields", async () => {
    const { app, reads, hears, levels } = await withPolicy();
    const di = await app.connect(as(board.di, NONE));
    await sub(di, "notesService", [board.t1]);
    const rows = frames<EntityFrame>(di, "qd:e");
    const heard = hears(MODERATE);
    // The message's own pass is through before the read comes back.
    await tick();
    reads[0]?.resolve(MODERATE);
    expect(await heard).toBe(true);
    expect(levels()).toEqual(["Admin"]);
    await settle(di);
    expect(rows).toEqual([
      expect.objectContaining({ id: board.t1, d: expect.objectContaining({ notes: null }) }),
    ]);
  });

  it("follows a grant this node read while the message's own pass still ran", async () => {
    const { app, passes, reads, hold, release, hears, levels } = await withPolicy();
    const di = await app.connect(as(board.di, NONE));
    await sub(di, "notesService", [board.t1]);
    hold();
    const heard = hears(MODERATE);
    await vi.waitFor(() => {
      expect(passes.map(({ level }) => level)).toEqual(["Read"]);
    });
    reads[0]?.resolve(MODERATE);
    await tick();
    release();
    expect(await heard).toBe(true);
    expect(levels()).toEqual(["Admin"]);
  });

  it("is down before a message that takes a grant away is answered", async () => {
    const { app, passes, hold, release, hears, levels } = await withPolicy();
    const di = await app.connect(as(board.di, MODERATE));
    await sub(di, "notesService", [board.t1]);
    expect(levels()).toEqual(["Admin"]);
    hold();
    // The other node sends what the same write changed once it has the answer.
    let answeredAt: readonly string[] | undefined;
    const heard = hears(NONE).then((answer) => {
      answeredAt = levels();
      return answer;
    });
    await vi.waitFor(() => {
      expect(passes).toHaveLength(1);
    });
    await settle(di);
    expect(answeredAt).toBeUndefined();
    release();
    expect(await heard).toBe(true);
    expect(answeredAt).toEqual(["Read"]);
  });

  it("goes down at once with a message, also while an older pass still runs", async () => {
    const { app, passes, reads, hold, release, hears, levels } = await withPolicy();
    const di = await app.connect(as(board.di, MODERATE));
    await sub(di, "notesService", [board.t1]);
    hold();
    const older = app.server.access.refresh(board.di);
    reads[0]?.resolve(MODERATE);
    await vi.waitFor(() => {
      expect(passes).toHaveLength(1);
    });
    const removal = hears(NONE);
    await vi.waitFor(() => {
      expect(passes.map(({ level }) => level)).toEqual(["Admin", "Read"]);
    });
    passes[1]?.gate.resolve();
    await vi.waitFor(() => {
      expect(levels()).toEqual(["Read"]);
    });
    release();
    await Promise.all([older, removal]);
    expect(levels()).toEqual(["Read"]);
  });

  it("follows the newer of two refreshes whose passes overlap, the newer one's begun at once", async () => {
    const { app, passes, reads, hold, release, levels } = await withPolicy();
    const di = await app.connect(as(board.di, MODERATE));
    await sub(di, "notesService", [board.t1]);
    expect(levels()).toEqual(["Admin"]);
    hold();
    const older = app.server.access.refresh(board.di);
    reads[0]?.resolve(MODERATE);
    await vi.waitFor(() => {
      expect(passes).toHaveLength(1);
    });
    const newer = app.server.access.refresh(board.di);
    reads[1]?.resolve(NONE);
    await vi.waitFor(() => {
      expect(passes.map(({ level }) => level)).toEqual(["Admin", "Read"]);
    });
    release();
    await Promise.all([older, newer]);
    expect(levels()).toEqual(["Read"]);
  });
});

describe("the passes over a user's subscriptions", () => {
  // Waiting for a pass that is over would go on in promise callbacks alone, where no test's
  // timeout ever fires. This ends it, with an error.
  beforeEach(() => {
    const settled = Promise.allSettled.bind(Promise);
    let waits = 0;
    vi.spyOn(Promise, "allSettled").mockImplementation((running: Iterable<unknown>) => {
      waits += 1;
      if (waits > 20) {
        throw new Error("waits without an end for a pass that is over");
      }
      return settled(running);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const DOWN = new Error("the database is down");

  /**
   * A user's open row, and the passes that set its level: to what the user held when the pass
   * began, unless another one set it meanwhile. That is harder on the passes than
   * `../emit/revocation.ts`, where the last one to begin counts. The changes of the user's
   * grants are counted, and `level` says which one the row is on.
   */
  function openRow() {
    let held = 0;
    let row = { level: held };
    const runs: Deferred<void>[] = [];
    const passes = createPasses(async () => {
      const [level, before] = [held, row];
      const run = deferred();
      runs.push(run);
      await run.promise;
      if (row === before) {
        row = { level };
      }
    });
    return {
      /** The passes that began, which the test ends. */
      runs,
      level: () => row.level,
      /** Changes the grants, with a pass at once (`now`) or once none runs (`after`). */
      change: (pass: "now" | "after"): Promise<void> => {
        held += 1;
        return passes[pass]("u1");
      },
    };
  }

  it("are followed by one more when two overlap, each time they do", async () => {
    const { runs, level, change } = openRow();
    for (const round of [0, 1]) {
      const both = [change("now"), change("now")];
      // The older one ends first, so what the newer one found is dropped.
      runs[round * 3]?.resolve();
      await tick();
      runs[round * 3 + 1]?.resolve();
      await tick();
      expect(runs).toHaveLength(round * 3 + 3);
      runs[round * 3 + 2]?.resolve();
      await Promise.all(both);
      expect(level()).toBe(round * 2 + 2);
    }
  });

  it("are followed by one more also when one of the two failed", async () => {
    const { runs, level, change } = openRow();
    const [older, newer] = [change("now"), change("now")];
    runs[0]?.resolve();
    await older;
    runs[1]?.reject(DOWN);
    await expect(newer).rejects.toBe(DOWN);
    await tick();
    expect(runs).toHaveLength(3);
    runs[2]?.resolve();
    await tick();
    expect(level()).toBe(2);
  });

  it("are over when they failed, so the next one waits for nothing", async () => {
    const { runs, level, change } = openRow();
    const failed = change("now");
    runs[0]?.reject(DOWN);
    await expect(failed).rejects.toBe(DOWN);
    const next = change("now");
    runs[1]?.resolve();
    await next;
    expect(runs).toHaveLength(2);
    expect(level()).toBe(2);
  });

  it("begin anew with each change once the ones before are over", async () => {
    const { runs, level, change } = openRow();
    for (const n of [1, 2, 3]) {
      const pass = change("after");
      expect(runs).toHaveLength(n);
      runs[n - 1]?.resolve();
      await pass;
      expect(level()).toBe(n);
    }
  });

  it("are all over before the one that follows them begins, one that began meanwhile too", async () => {
    const { runs, level, change } = openRow();
    const all = [change("now"), change("now")];
    runs[0]?.resolve();
    await tick();
    // One more at once, and a last change whose pass is the one that waits.
    all.push(change("now"), change("after"));
    runs[1]?.resolve();
    await tick();
    expect(runs).toHaveLength(3);
    runs[2]?.resolve();
    await tick();
    expect(runs).toHaveLength(4);
    runs[3]?.resolve();
    await Promise.all(all);
    expect(level()).toBe(4);
  });
});

describe("a node's record of handshakes", () => {
  it("forgets one that was refused, or whose connection closed, and leaves no listener", async () => {
    const handshakes = createHandshakes();
    const conn = new EventEmitter();
    const socket = { conn };
    const request = { transport: "socket", auth: {}, headers: {}, socket } as never;
    const refused = handshakes.following(() => Promise.reject(new Error("no")));
    await expect(refused(request)).rejects.toThrow("no");
    handshakes.applied("u1");
    expect(handshakes.connected(socket)).toBe(false);
    expect(conn.listenerCount("close")).toBe(0);
    const passed = handshakes.following(() => Promise.resolve({ userId: "u1" }));
    await passed(request);
    conn.emit("close");
    handshakes.applied("u1");
    expect(handshakes.connected(socket)).toBe(false);
    // One that connects heard of its own user's grants alone, and once.
    await passed(request);
    handshakes.applied("u2");
    expect(handshakes.connected(socket)).toBe(false);
    await passed(request);
    handshakes.applied("u2");
    handshakes.applied("u1");
    expect(handshakes.connected(socket)).toBe(true);
    expect(handshakes.connected(socket)).toBe(false);
    expect(conn.listenerCount("close")).toBe(0);
  });

  it("keeps nothing of a connection that ended while it was set up", async () => {
    const handshakes = createHandshakes();
    const conn = Object.assign(new EventEmitter(), { readyState: "closed" });
    const socket = { conn };
    const request = { transport: "socket", auth: {}, headers: {}, socket } as never;
    const following = handshakes.following(() => Promise.resolve({ userId: "u1" }));
    expect(await following(request)).toEqual({ userId: "u1" });
    handshakes.applied("u1");
    expect(handshakes.connected(socket)).toBe(false);
    expect(conn.listenerCount("close")).toBe(0);
  });
});

describe("the order of a user's reads", () => {
  it("keeps nothing of a user once their reads finished", () => {
    const reads = createGrantReads();
    const [a, b] = [reads.begin("u1"), reads.begin("u1")];
    expect(reads.reading("u1")).toBe(true);
    expect(reads.reading("u2")).toBe(false);
    expect(a.done(ADMIN)).toEqual({ may: "lower", grants: ADMIN });
    b.failed();
    expect(reads.reading("u1")).toBe(false);
  });

  it("lets the read of a change give, whatever a connecting socket's read after it does", () => {
    const reads = createGrantReads();
    const [change, again] = [reads.begin("u1"), reads.beginAgain("u1")];
    expect(change.done(ADMIN)).toEqual({ may: "set", grants: ADMIN });
    // It began later, so what it finds is no older.
    expect(again.done(NONE)).toEqual({ may: "set", grants: NONE });
    const [older, newer] = [reads.begin("u1"), reads.beginAgain("u1")];
    expect(newer.done(NONE)).toEqual({ may: "set", grants: NONE });
    expect(older.done(ADMIN)).toEqual({ may: "nothing", grants: NONE });
    // One that a change came after may be out of date itself.
    const [socket, later] = [reads.beginAgain("u1"), reads.begin("u1")];
    expect(socket.done(ADMIN)).toEqual({ may: "lower", grants: ADMIN });
    later.failed();
    expect(reads.reading("u1")).toBe(false);
  });

  it("takes grants down to the lower of two, and never up", () => {
    const held: ServiceGrants = { a: "Admin", b: "Read", c: "Moderate" };
    expect(lowerGrants(held, { a: "Read", b: "Admin", d: "Admin" })).toEqual({
      a: "Read",
      b: "Read",
    });
    expect(lowerGrants(undefined, held)).toEqual({});
    expect(lowerGrants({ a: "Owner" } as never, { a: "Owner" } as never)).toEqual({});
    expect(lowerGrants({ toString: "Admin" } as never, {})).toEqual({});
    expect(sameGrants(undefined, {})).toBe(true);
    expect(sameGrants({ a: "Read" }, { a: "Admin" })).toBe(false);
    expect(sameGrants({ a: "Read" }, { b: "Read" })).toBe(false);
  });
});
