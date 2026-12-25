// The order in which messages and reads about one user's grants may finish on
// a node (`grants.ts`, `grantReads.ts`): whatever it is, the node ends with
// the grants that are stored, a message never gives any, and what a message
// lacks is gone at once, whether the node reads the grants slowly or not at
// all. The messages are handed to the node as another one's would be, and
// the test decides when each read finishes. The ways a message comes late
// behind a real Valkey are `test/cluster/grants.test.ts`'s.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "../../prisma/__tests__/harness";
import { createTestApp, type TestApp } from "../../testing/index";
import { captureLogger, deferred, tick, type Deferred } from "../__tests__/fixtures";
import { as, seedBoard, type Board } from "../access/__tests__/board";
import { defineTaskService, projectService, sub } from "../emit/__tests__/live";
import type { ServiceGrants } from "../index";
import { frames, settle } from "../realtime/__tests__/fixture";
import { createGrantReads, lowerGrants, sameGrants } from "./grantReads";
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
  const other = io.sockets as unknown as { _onServerSideEmit(args: unknown[]): void };
  return {
    app,
    di,
    reads,
    logger,
    told: frames<{ serviceAccess: ServiceGrants }>(di, "qd:access"),
    revoked: frames(di, "qd:revoked"),
    holds: () => io.sockets.sockets.get(di.socket.id ?? "")?.data.principal?.serviceAccess,
    /** Another node's message that it reloaded di's grants and found `serviceAccess`; its answer. */
    hears(serviceAccess: ServiceGrants): Promise<unknown> {
      return new Promise((resolve) => {
        const payload = { userId: board.di, serviceAccess, deployment: "quickdraw" };
        other._onServerSideEmit([GRANTS_EVENT, payload, resolve]);
      });
    },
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

  it("that is older than what the sockets hold gives nothing back, not for a moment", async () => {
    const { hears, holds, reads, told, di } = await node(NONE);
    const late = hears(ADMIN);
    await tick();
    expect(holds()).toEqual(NONE);
    reads[0]?.resolve(NONE);
    await late;
    expect(holds()).toEqual(NONE);
    // The client, which the other node told of the older grants, hears the stored ones.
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

  it("two refreshes resolve with the newer grants when the older finishes last", async () => {
    const { app, holds, reads } = await node(ADMIN);
    const both = [app.server.access.refresh(board.di), app.server.access.refresh(board.di)];
    reads[1]?.resolve(NONE);
    expect(await both[1]).toEqual(NONE);
    reads[0]?.resolve(ADMIN);
    expect(await both[0]).toEqual(NONE);
    expect(holds()).toEqual(NONE);
  });

  it("a socket that connected while the grants changed reads them again", async () => {
    const entered = deferred();
    const proceed = deferred();
    const reads: Deferred<ServiceGrants>[] = [];
    const app = await createTestApp({
      services: [projectService, defineTaskService()],
      db: h.db,
      auth: {
        // The principal the handshake makes: its grants were read before the change.
        authenticate: async () => {
          entered.resolve();
          await proceed.promise;
          return { userId: board.di, serviceAccess: ADMIN };
        },
        loadServiceAccess: () => {
          const read = deferred<ServiceGrants>();
          reads.push(read);
          return read.promise;
        },
      },
    });
    apps.push(app as unknown as TestApp);
    const connecting = app.connect(as(board.di, ADMIN));
    await entered.promise.catch(() => undefined);
    const refreshed = app.server.access.refresh(board.di);
    reads[0]?.resolve(NONE);
    await refreshed;
    proceed.resolve();
    const di = await connecting;
    await vi.waitFor(() => {
      expect(reads).toHaveLength(2);
    });
    reads[1]?.resolve(NONE);
    const held = () =>
      app.server.io.sockets.sockets.get(di.socket.id ?? "")?.data.principal?.serviceAccess;
    await vi.waitFor(() => {
      expect(held()).toEqual(NONE);
    });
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
    expect(reads.begin("u1").overlapped()).toBe(false);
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
