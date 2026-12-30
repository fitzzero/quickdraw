// What a service opens and closes together with the server (`onStart`, the
// function it gives back, `server.ready`) and what it hears of a user who is
// thrown out (`onDisconnectUser`, `qd.disconnectUser`), on real servers.

import express from "express";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { PrismaClient } from "../../test/prisma/setup";
import { defineContract, mutation, query } from "../index";
import { createHarness, type Harness as PrismaHarness } from "../prisma/__tests__/harness";
import {
  createTestApp,
  emitWithAck,
  eventFrames,
  streamFrames,
  type TestApp,
} from "../testing/index";
import {
  alice,
  bob,
  captureLogger,
  db,
  deferred,
  qd,
  tick,
  type AppPrincipal,
} from "./__tests__/fixtures";
import {
  createDispatcher,
  createServer,
  initQuickdraw,
  type DisconnectUserHandler,
  type Principal,
  type ServiceStart,
  type UserDisconnect,
} from "./index";
import {
  call,
  next,
  peeredCluster,
  transportHarness,
  trustingAuth,
  v5Auth,
} from "./transports/__tests__/harness";

const harness = transportHarness();
const apps: TestApp[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map(async (app) => await app.close()));
});

const board = defineContract("boardService", {
  methods: {
    strokes: query({ input: z.undefined(), output: z.string() }),
    enter: mutation({ input: z.undefined(), output: z.boolean() }),
  },
  streams: { drawn: { item: z.string(), seed: 5, access: "public" } },
  events: { stored: { payload: z.object({ strokes: z.number() }) } },
});

interface Hooks {
  readonly onStart?: ServiceStart<{ db: typeof db; principal: AppPrincipal }>;
  readonly onDisconnectUser?: DisconnectUserHandler;
  readonly onRoomLeave?: () => Promise<void>;
}

/** The board service with `hooks`; `called` has whoever reached a handler. */
function boardWith(hooks: Hooks) {
  const called: (string | null)[] = [];
  const service = qd.defineService(board, {
    methods: {
      strokes: {
        access: "public",
        handler: ({ ctx }) => {
          called.push(ctx.principal?.userId ?? null);
          return "strokes";
        },
      },
      enter: { access: "authenticated", handler: ({ ctx }) => ctx.rooms.join("board") },
    },
    ...hooks,
  });
  return { service, called };
}

const game = defineContract("gameService", {
  methods: { ping: query({ input: z.undefined(), output: z.string() }) },
});

/** Another service beside the board, with an `onStart` of its own. */
const gameWith = (onStart: NonNullable<Hooks["onStart"]>) =>
  qd.defineService(game, {
    methods: { ping: { access: "public", handler: () => "pong" } },
    onStart,
  });

/** A test app that closes after the test. */
async function testApp(hooks: Hooks) {
  const app = await createTestApp({ services: [boardWith(hooks).service], db });
  apps.push(app as unknown as TestApp);
  return app;
}

function post(url: string, method: string): Promise<Response> {
  return fetch(`${url}/qd/boardService/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
  });
}

describe("onStart", () => {
  it("runs once for each server, after createServer returned, and never for a dispatcher", async () => {
    const onStart = vi.fn(() => undefined);
    const { service } = boardWith({ onStart });
    qd.createDispatcher({ services: [service], db });
    createDispatcher({ services: [service], db });
    await tick();
    expect(onStart).not.toHaveBeenCalled();
    const first = createServer({ services: [service], db, http: false });
    expect(onStart).not.toHaveBeenCalled();
    await first.ready;
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart).toHaveBeenCalledWith({
      db,
      ctx: expect.objectContaining({ principal: null, touch: expect.any(Function) }),
    });
    const second = createServer({ services: [service], db, http: false });
    await second.ready;
    expect(onStart).toHaveBeenCalledTimes(2);
    await Promise.all([first.close(), second.close()]);
  });

  it("starts nothing when createServer throws", async () => {
    const onStart = vi.fn(() => undefined);
    const { service } = boardWith({ onStart });
    const adapter = function fail() {
      throw new Error("no adapter");
    } as never;
    expect(() =>
      createServer({ services: [service], db, http: false, socket: { adapter } }),
    ).toThrow("no adapter");
    await tick();
    expect(onStart).not.toHaveBeenCalled();
  });

  it("lets a page and an HTTP call in only once every service has started", async () => {
    const opened = deferred();
    const { service, called } = boardWith({
      onStart: async () => {
        await opened.promise;
      },
    });
    const authenticate = vi.fn(trustingAuth.authenticate);
    const { server, url } = await harness.start({
      services: [service, gameWith(() => undefined)],
      db,
      logger: captureLogger(),
      auth: { authenticate },
    });
    let ready = false;
    void server.ready.then(() => {
      ready = true;
    });
    const page = harness.open(url, v5Auth(alice));
    let greeted = false;
    void page.hello.then(() => {
      greeted = true;
    });
    const answered = post(url, "strokes");
    await tick(60);
    expect({ ready, greeted, called }).toEqual({ ready: false, greeted: false, called: [] });
    expect(authenticate).not.toHaveBeenCalled();
    // A call in the process does not wait: a start may need it.
    await expect(server.dispatcher.caller(bob).boardService.strokes()).resolves.toBe("strokes");
    opened.resolve();
    await page.hello;
    expect(await (await answered).json()).toEqual({ ok: true, d: "strokes" });
    expect(ready).toBe(true);
    expect(called).toEqual(["bob", null]);
  });

  it("reaches its own server with qd.stream, and not the one before", async () => {
    const before = await testApp({});
    const watcher = await before.connect(alice);
    await emitWithAck(watcher.socket, "qd:stream:sub", { s: "boardService", stream: "drawn" });
    const app = await testApp({
      onStart: () => {
        qd.stream(board, "drawn").push("first stroke");
      },
    });
    const page = await app.connect(alice);
    const joined = await emitWithAck(page.socket, "qd:stream:sub", {
      s: "boardService",
      stream: "drawn",
    });
    expect(JSON.stringify(joined)).toContain("first stroke");
    // A later push of its own arrives there, and the start's never did.
    before.server.stream(board, "drawn").push("its own");
    await before.frames.waitFor(streamFrames(board, "drawn"));
    expect(before.frames(streamFrames(board, "drawn")).map(({ data }) => data[3])).toEqual([
      "its own",
    ]);
  });

  it("fails ready by name, answers INTERNAL, and still ends the services that did start", async () => {
    const logger = captureLogger();
    const ended = vi.fn();
    const { service, called } = boardWith({ onStart: () => ended });
    const { server, url } = await harness.start({
      services: [
        service,
        gameWith(async () => {
          await tick();
          throw new Error("no world");
        }),
      ],
      db,
      logger,
      auth: trustingAuth,
    });
    await expect(server.ready).rejects.toThrow("gameService could not start: no world");
    await expect(harness.open(url, v5Auth(alice)).connected).rejects.toMatchObject({
      data: { code: "INTERNAL" },
    });
    const response = await post(url, "strokes");
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ ok: false, e: { code: "INTERNAL" } });
    expect(called).toEqual([]);
    expect(
      logger.at("error").find((entry) => entry.message === "onStart threw")?.meta,
    ).toMatchObject({ service: "gameService", error: { message: "no world" } });
    expect(ended).not.toHaveBeenCalled();
    await server.close();
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it("counts as failed when it gives back anything but a function", async () => {
    const { service } = boardWith({ onStart: (() => ({ close: () => undefined })) as never });
    const server = createServer({ services: [service], db, http: false, logger: captureLogger() });
    await expect(server.ready).rejects.toThrow(
      "boardService could not start: onStart must give back",
    );
    await server.close();
  });

  it("changes nothing for a server without one: the same frames for a page", async () => {
    const frames = async (hooks: Hooks) => {
      const app = await testApp(hooks);
      const { call: calls } = await app.connect(alice);
      await calls.boardService.strokes();
      return app
        .frames()
        .map(({ event, data }) => ({ event, data: { ...(data as object), serverId: "any" } }));
    };
    const without = await frames({});
    expect(without.map(({ event }) => event)).toContain("qd:hello");
    expect(await frames({ onStart: () => undefined })).toEqual(without);
  });
});

describe("the function onStart gives back", () => {
  it("runs first, while the pages are still connected, and what it sends reaches them", async () => {
    let connected: boolean | undefined;
    const app = await testApp({
      onStart: () => async () => {
        await tick();
        connected = page.socket.connected;
        qd.rooms.emitToUser(alice.userId, board, "stored", { strokes: 3 });
      },
    });
    const page = await app.connect(alice);
    const stored = next(page.socket, "qd:event");
    const gone = next(page.socket, "disconnect");
    await app.server.close();
    expect(connected).toBe(true);
    expect(app.frames(eventFrames(board, "stored"))).toHaveLength(1);
    await stored;
    expect(await gone).toBe("transport close");
  });

  it("is waited for, and one that throws is logged while the others still run", async () => {
    const logger = captureLogger();
    const stored = vi.fn();
    const { service } = boardWith({
      onStart: () => async () => {
        await tick(30);
        stored();
      },
    });
    const { server } = await harness.start({
      services: [
        gameWith(() => () => {
          throw new Error("no end");
        }),
        service,
      ],
      db,
      logger,
    });
    await server.ready;
    await server.close();
    expect(stored).toHaveBeenCalledTimes(1);
    expect(logger.at("error")).toEqual([
      expect.objectContaining({
        message: "The function onStart gave back threw",
        meta: expect.objectContaining({ service: "gameService" }),
      }),
    ]);
  });

  it("runs after a start that was not done yet when close() was called", async () => {
    const events: string[] = [];
    const opened = deferred();
    const { service } = boardWith({
      onStart: async () => {
        await opened.promise;
        events.push("started");
        return () => {
          events.push("ended");
        };
      },
    });
    const { server } = await harness.start({ services: [service], db, logger: captureLogger() });
    const closing = server.close().then(() => {
      events.push("closed");
    });
    await tick(30);
    expect(events).toEqual([]);
    opened.resolve();
    await closing;
    expect(events).toEqual(["started", "ended", "closed"]);
  });

  it("holds close() for shutdownTimeoutMs at most, beside requests that never end", async () => {
    const TIMEOUT_MS = 400;
    const { service } = boardWith({
      onStart: () => () => deferred().promise,
      // The page's leave keeps the server busy for a moment after the time is up.
      onRoomLeave: async () => {
        await tick(150);
      },
    });
    const app = express();
    app.get("/never", () => undefined);
    const { server, url } = await harness.start({
      app,
      services: [service],
      db,
      logger: captureLogger(),
      auth: trustingAuth,
      shutdownTimeoutMs: TIMEOUT_MS,
    });
    const page = harness.open(url, v5Auth(alice));
    await page.hello;
    await call(page.socket, { id: 1, s: "boardService", m: "enter" });
    // Somebody who asks again as soon as their connection ends.
    let closed = false;
    const ask = async (): Promise<void> => {
      await fetch(`${url}/never`).catch(() => undefined);
      await tick(5);
      if (!closed) {
        await ask();
      }
    };
    const asking = ask();
    const began = performance.now();
    await server.close();
    closed = true;
    const took = performance.now() - began;
    expect(took).toBeGreaterThanOrEqual(TIMEOUT_MS - 10);
    expect(took).toBeLessThan(2 * TIMEOUT_MS);
    await asking;
  });

  it("does not keep the signals: they are free as soon as close() is called", async () => {
    const before = process.listenerCount("SIGINT");
    const ends = deferred();
    const { service } = boardWith({ onStart: () => () => ends.promise });
    const server = createServer({ services: [service], db, http: false, handleSignals: true });
    await server.ready;
    expect(process.listenerCount("SIGINT")).toBe(before + 1);
    const closing = server.close();
    expect(process.listenerCount("SIGINT")).toBe(before);
    ends.resolve();
    await closing;
  });
});

describe("onDisconnectUser", () => {
  it("hears of all sessions, of one, and of somebody without a page", async () => {
    const heard: UserDisconnect[] = [];
    const app = await testApp({
      onDisconnectUser: (gone, ctx) => {
        expect(ctx.principal).toBeNull();
        heard.push(gone);
      },
    });
    const page = await app.connect(alice);
    const gone = next(page.socket, "disconnect");
    expect(qd.disconnectUser("alice", { sessionId: "other", reason: "signed out" })).toBe(0);
    expect(qd.disconnectUser("alice")).toBe(1);
    expect(await gone).toBe("io server disconnect");
    expect(app.server.access.disconnectUser("bob", { reason: "user deleted" })).toBe(0);
    await vi.waitFor(() => expect(heard).toHaveLength(3));
    expect(heard).toEqual([
      { userId: "alice", sessionId: "other", reason: "signed out" },
      { userId: "alice" },
      { userId: "bob", reason: "user deleted" },
    ]);
  });

  it("logs one that throws, and close() waits for one that still runs", async () => {
    const logger = captureLogger();
    const events: string[] = [];
    const { service } = boardWith({
      onDisconnectUser: async ({ userId }) => {
        if (userId === "alice") {
          throw new Error("no agents");
        }
        await tick(30);
        events.push("sent away");
      },
    });
    const { server } = await harness.start({ services: [service], db, logger });
    server.access.disconnectUser("alice");
    server.access.disconnectUser("bob");
    await server.close();
    expect(events).toEqual(["sent away"]);
    expect(logger.at("error")).toEqual([
      expect.objectContaining({
        message: "onDisconnectUser threw",
        meta: expect.objectContaining({ service: "boardService", userId: "alice" }),
      }),
    ]);
  });

  it("runs on every server behind an adapter, with the reason", async () => {
    const cluster = peeredCluster();
    const heard: string[] = [];
    const start = async (name: string) => {
      const { service } = boardWith({
        onDisconnectUser: ({ userId, sessionId, reason }) => {
          heard.push([name, userId, sessionId, reason].join(" "));
        },
      });
      const app = await createTestApp({
        services: [service],
        db,
        socket: { adapter: cluster.adapter },
      });
      apps.push(app as unknown as TestApp);
      cluster.servers.push(app.server.io);
      return app;
    };
    const a = await start("a");
    await start("b");
    a.server.access.disconnectUser("alice", { sessionId: "s1", reason: "signed out" });
    await vi.waitFor(() => expect(heard).toHaveLength(2));
    expect(heard.sort()).toEqual(["a alice s1 signed out", "b alice s1 signed out"]);
  });

  it("needs a server: qd.disconnectUser throws without one", () => {
    const lone = initQuickdraw<{ db: typeof db; principal: AppPrincipal }>();
    expect(() => lone.disconnectUser("alice")).toThrow("qd.disconnectUser has no server");
    const service = lone.defineService(game, {
      methods: { ping: { access: "public", handler: () => "pong" } },
    });
    lone.createDispatcher({ services: [service], db });
    expect(() => lone.disconnectUser("alice")).toThrow("qd.disconnectUser has no server");
  });
});

describe("createTestApp", () => {
  it("fails when a service cannot start, and ends the ones that did", async () => {
    const ended = vi.fn();
    const { service } = boardWith({ onStart: () => ended });
    const failing = gameWith(() => {
      throw new Error("no world");
    });
    await expect(
      createTestApp({ services: [service, failing], db, logger: captureLogger() }),
    ).rejects.toThrow("gameService could not start: no world");
    expect(ended).toHaveBeenCalledTimes(1);
  });
});

describe("on a tracked database", () => {
  const tracked = initQuickdraw<{ db: PrismaClient; principal: Principal }>();
  let h: PrismaHarness;

  beforeAll(async () => {
    h = await createHarness();
  }, 60_000);
  afterAll(async () => {
    await h.close();
  });
  beforeEach(async () => {
    await h.database.reset();
  });

  it("stores what a start and its end write, without a warning in a strict app", async () => {
    const logger = captureLogger();
    const { projectId } = await h.seed();
    const service = tracked.defineService(game, {
      methods: { ping: { access: "public", handler: () => "pong" } },
      onStart: async ({ db: client }) => {
        await client.task.create({ data: { projectId, title: "opened" } });
        return async () => {
          await client.task.create({ data: { projectId, title: "closed" } });
        };
      },
    });
    const app = await createTestApp({
      services: [service],
      db: h.db,
      logger,
      strictWarnings: true,
    });
    const titles = async () => (await h.prisma.task.findMany()).map(({ title }) => title).sort();
    expect(await titles()).toEqual(["opened"]);
    await app.close();
    expect(await titles()).toEqual(["closed", "opened"]);
    expect([...logger.at("warn"), ...logger.at("error"), ...h.logger.warnings]).toEqual([]);
  });
});
