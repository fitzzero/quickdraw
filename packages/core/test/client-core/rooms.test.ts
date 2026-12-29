// Rooms without React end to end (RFC 0003 sections 11.5 and 12.5), in the
// `client-core` project: React and TanStack Query are refused in this
// process (scripts/refuse-react.mjs). `holdJoin` stays in an app room,
// `channelOf` sends on a channel, `onEvent` hears an event and `holdPresence`
// says who is there, each against a real server and through what a game meets:
// a lost connection, another user on it, a refusal, and a `release()` in the
// middle of it. Then the same with a player's client as the room's host.

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { QuickdrawError, defineContract, mutation } from "../../src/index";
import * as core from "../../src/client/core";
import { holdOutput } from "../../src/client/__tests__/fixtures";
import {
  WORLD,
  WORLD_ID,
  defineGameService,
  gameContract,
} from "../../src/server/realtime/__tests__/hostGame";
import { initQuickdraw, type Principal } from "../../src/server/index";
import { createTestApp, type TestApp } from "../../src/testing/index";
import { as, tick } from "../fixtures/app";
import { bringBack, drop, holdHellos, liveStores } from "./live";

const roomInput = z.object({ room: z.string() });

const lobby = defineContract("lobbyService", {
  methods: { enter: mutation({ input: roomInput, output: z.array(z.string()) }) },
  channels: {
    cursor: {
      payload: z.object({ room: z.string(), x: z.number() }),
      requires: { room: (message) => message.room },
    },
    wave: { payload: z.object({ x: z.number() }) },
  },
  events: { guests: { payload: z.array(z.string()) } },
});

const qd = initQuickdraw<{ principal: Principal }>();
const apps: TestApp[] = [];
const lives = liveStores();

afterEach(async () => {
  await Promise.all(apps.splice(0).map(async (app) => await app.close()));
});

/** A lobby: whom `enter` let in, what the channels heard, and what `enter` does before it answers. */
async function start() {
  const entered: string[] = [];
  const heard: string[] = [];
  let before: (userId: string, socketId: string) => Promise<void> | void = () => undefined;
  const service = qd.defineService(lobby, {
    methods: {
      enter: {
        access: "authenticated",
        handler: async ({ input, ctx }) => {
          const { userId } = ctx.principal;
          await before(userId, ctx.socketId ?? "");
          ctx.rooms.join(input.room);
          entered.push(userId);
          return [userId];
        },
      },
    },
    channels: {
      cursor: ({ x }, ctx) => {
        heard.push(`${ctx.principal.userId} ${String(x)}`);
      },
      wave: {
        access: "authenticated",
        handler: ({ x }, ctx) => {
          heard.push(`${ctx.principal.userId} ${String(x)}`);
        },
      },
    },
  });
  const app = await createTestApp({ services: [service] });
  apps.push(app as unknown as TestApp);
  return {
    app,
    entered,
    heard,
    /** Sends the guests of `room` its new list. */
    tell: (room: string, ...guests: string[]) => {
      app.server.rooms.emit(room, lobby, "guests", guests);
    },
    /** What `enter` does from now on before it lets somebody in. */
    onEnter(run: typeof before): void {
      before = run;
    },
  };
}

/** Holds a join of room `r1`; `seen` is every snapshot its listener gets, in words. */
function enter(live: core.LiveStore, onJoined?: (guests: string[]) => void) {
  const seen: string[] = [];
  const room = core.holdJoin(
    live,
    { contract: lobby, method: "enter", input: { room: "r1" }, ...(onJoined && { onJoined }) },
    ({ status, data, error }) => {
      seen.push(`${status} ${data?.join() ?? "-"}${error === null ? "" : ` ${error.code}`}`);
    },
  );
  const shows = async (words: string): Promise<void> => {
    await vi.waitFor(() => {
      expect(seen.at(-1)).toBe(words);
    });
  };
  return { room, seen, shows };
}

describe("holdJoin", () => {
  it("joins on every connection, and shows what the join returned to its own user only", async () => {
    const { app, entered } = await start();
    const live = lives.as(app, "ada");
    const joined: string[][] = [];
    const { room, seen, shows } = enter(live, (guests) => joined.push(guests));
    expect(room.current()).toEqual({
      status: "idle",
      isJoined: false,
      data: undefined,
      error: null,
    });
    await shows("joined ada");
    expect(await app.server.presence.users("r1")).toEqual(["ada"]);
    // A lost connection: no socket is in the room, and the next one joins it again.
    await drop(app, live.connection);
    await shows("idle ada");
    await bringBack(live.connection);
    await shows("joined ada");
    // Another user: none of ada's answer, not while their hello is awaited either.
    live.connection.setAuth({ principal: as("bo") });
    expect(room.current()).toMatchObject({ status: "idle", data: undefined });
    await shows("joined bo");
    expect(seen).toEqual([
      ...["idle -", "joining -", "joined ada"],
      ...["idle ada", "joining ada", "joined ada"],
      ...["idle -", "joining -", "joined bo"],
    ]);
    expect(entered).toEqual(["ada", "ada", "bo"]);
    expect(joined).toEqual([["ada"], ["ada"], ["bo"]]);
  });

  it("shows a refusal until retry() or the next connection, and waits out a rate limit by itself", async () => {
    const { app, entered, onEnter } = await start();
    const live = lives.as(app, "ada");
    onEnter(() => {
      throw new QuickdrawError("CONFLICT", "The room is full");
    });
    const { room, seen, shows } = enter(live);
    // Nothing to join with yet: the first hello joins anyway.
    room.retry();
    await shows("error - CONFLICT");
    room.retry();
    await vi.waitFor(() => {
      expect(seen.filter((words) => words === "error - CONFLICT")).toHaveLength(2);
    });
    onEnter(() => {
      onEnter(() => undefined);
      throw new QuickdrawError("RATE_LIMITED", "Not so fast", { retryAfterMs: 20 });
    });
    room.retry();
    await shows("joined ada");
    expect(seen).toContain("error - RATE_LIMITED");
    expect(entered).toEqual(["ada"]);
  });

  it("released in the middle of a join, it tells nobody of the answer, and joins no more", async () => {
    const { app, entered, onEnter } = await start();
    const live = lives.as(app, "ada");
    let open = (): void => undefined;
    onEnter(
      () =>
        new Promise((resolve) => {
          open = resolve;
        }),
    );
    const joined: string[][] = [];
    const { room, seen, shows } = enter(live, (guests) => joined.push(guests));
    await shows("joining -");
    room.release();
    open();
    await vi.waitFor(() => {
      expect(entered).toEqual(["ada"]);
    });
    await drop(app, live.connection);
    await bringBack(live.connection);
    room.retry();
    // A call of the new connection is answered: a join on it would have come before.
    onEnter(() => undefined);
    await core.callMethod(live.connection, {
      contract: lobby,
      method: "enter",
      input: { room: "r2" },
    });
    expect(entered).toEqual(["ada", "ada"]);
    expect(room.current().status).toBe("joining");
    expect([seen, joined]).toEqual([["idle -", "joining -"], []]);
  });

  it.each(["websocket", "polling"] as const)(
    "tells of the answer before the event behind it, in one read over %s",
    async (transport) => {
      const { app, onEnter, tell } = await start();
      const held: ReturnType<typeof holdOutput>[] = [];
      onEnter((_userId, socketId) => {
        held.push(holdOutput(app as unknown as TestApp, socketId));
      });
      const live = lives.as(app, "ada", { transports: [transport] });
      let guests: readonly string[] = [];
      core.onEvent(live, { contract: lobby, event: "guests" }, (list) => {
        guests = list;
      });
      const { shows } = enter(live, (list) => {
        guests = list;
      });
      await vi.waitFor(() => {
        expect(held).toHaveLength(1);
      });
      await held[0]?.queued(1);
      tell("r1", "ada", "bo");
      await held[0]?.queued(2);
      held[0]?.release();
      await shows("joined ada");
      await vi.waitFor(() => {
        expect(guests).toEqual(["ada", "bo"]);
      });
    },
  );

  it("refuses a method the contract does not declare", async () => {
    const live = lives.as((await start()).app, "ada");
    const target = { contract: lobby, method: "enters", input: { room: "r1" } };
    expect(() => core.holdJoin(live, target as never, () => undefined)).toThrow(
      new TypeError("holdJoin: lobbyService declares no method enters"),
    );
  });
});

describe("channelOf", () => {
  it("sends as whoever the socket's own hello names, and drops what comes before it", async () => {
    const { app, heard } = await start();
    const live = lives.as(app, "ada");
    const wave = core.channelOf(live, { contract: lobby, channel: "wave" });
    const told: boolean[] = [];
    const ready = wave.onReady((isReady) => told.push(isReady));
    const isReady = async (): Promise<void> => {
      await vi.waitFor(() => {
        expect(told.at(-1)).toBe(true);
      });
    };
    wave.send({ x: 0 });
    await isReady();
    wave.send({ x: 1 });
    wave.send({ x: 2 });

    // A lost connection; and back on a socket whose hello is on its way, which may name anybody.
    await drop(app, live.connection);
    expect(wave.isReady).toBe(false);
    wave.send({ x: 3 });
    const letIn = holdHellos(live.connection.socket);
    live.connection.socket.connect();
    await vi.waitFor(() => {
      expect(live.connection.getState().status).toBe("connected");
    });
    expect(wave.isReady).toBe(false);
    wave.send({ x: 4 });
    await tick(20);
    letIn();
    await isReady();
    wave.send({ x: 5 });
    await vi.waitFor(() => {
      expect(heard).toEqual(["ada 1", "ada 2", "ada 5"]);
    });

    live.connection.setAuth({ principal: as("bo") });
    wave.send({ x: 6 });
    await tick();
    await isReady();
    wave.send({ x: 7 });
    await vi.waitFor(() => {
      expect(heard).toEqual(["ada 1", "ada 2", "ada 5", "bo 7"]);
    });
    expect(told).toEqual([false, true, false, true, false, true]);
    ready.release();
    await drop(app, live.connection);
    await tick();
    expect(told).toHaveLength(6);
    expect(ready.current()).toBe(true);
  });

  it("sends nothing to a room this socket is not in, and again once a join brought it back", async () => {
    const { app, heard } = await start();
    const live = lives.as(app, "ada");
    const cursor = core.channelOf(live, { contract: lobby, channel: "cursor" });
    await vi.waitFor(() => {
      expect(cursor.isReady).toBe(true);
    });
    // The server refuses it, and says nothing: nobody is in the room yet.
    cursor.send({ room: "r1", x: 1 });
    const { shows } = enter(live);
    await shows("joined ada");
    cursor.send({ room: "r1", x: 2 });
    await drop(app, live.connection);
    await bringBack(live.connection);
    await shows("joined ada");
    cursor.send({ room: "r1", x: 3 });
    await vi.waitFor(() => {
      expect(heard).toEqual(["ada 2", "ada 3"]);
    });
    expect(() => core.channelOf(live, { contract: lobby, channel: "wink" as "wave" })).toThrow(
      new TypeError("channelOf: lobbyService declares no channel wink"),
    );
  });
});

describe("onEvent", () => {
  it("hears the events of the rooms its socket is in, on the next connection and as another user too", async () => {
    const { app, tell } = await start();
    const live = lives.as(app, "ada");
    const heard: string[] = [];
    const guests = core.onEvent(live, { contract: lobby, event: "guests" }, (list) => {
      heard.push(list.join());
    });
    const { shows } = enter(live);
    await shows("joined ada");
    tell("r2", "elsewhere");
    tell("r1", "one");
    await vi.waitFor(() => {
      expect(heard).toEqual(["one"]);
    });
    await drop(app, live.connection);
    tell("r1", "while the line was away");
    await bringBack(live.connection);
    await shows("joined ada");
    tell("r1", "two");
    await vi.waitFor(() => {
      expect(heard).toEqual(["one", "two"]);
    });
    live.connection.setAuth({ principal: as("bo") });
    await shows("joined bo");
    tell("r1", "three");
    await vi.waitFor(() => {
      expect(heard).toEqual(["one", "two", "three"]);
    });
    guests.release();
    guests.release();
    const others: string[] = [];
    core.onEvent(live, { contract: lobby, event: "guests" }, (list) => others.push(list.join()));
    tell("r1", "four");
    await vi.waitFor(() => {
      expect(others).toEqual(["four"]);
    });
    expect(heard).toHaveLength(3);
    expect(() =>
      core.onEvent(live, { contract: lobby, event: "guest" as "guests" }, () => undefined),
    ).toThrow(new TypeError("onEvent: lobbyService declares no event guest"));
  });

  it("released by another listener in the middle of an event, it does not hear that one", async () => {
    const { app, tell } = await start();
    const live = lives.as(app, "ada");
    const heard: string[] = [];
    core.onEvent(live, { contract: lobby, event: "guests" }, () => {
      heard.push("first");
      second.release();
    });
    const second = core.onEvent(live, { contract: lobby, event: "guests" }, () => {
      heard.push("second");
    });
    core.onEvent(live, { contract: lobby, event: "guests" }, () => heard.push("third"));
    await enter(live).shows("joined ada");
    tell("r1", "one");
    await vi.waitFor(() => {
      expect(heard).toEqual(["first", "third"]);
    });
  });
});

describe("holdPresence", () => {
  it("shows who is in a room: nobody without a connection, and nobody the last user saw", async () => {
    const { app } = await start();
    const live = lives.as(app, "ada");
    const seen: string[] = [];
    const present = core.holdPresence(live, { room: "r1" }, (userIds) => {
      seen.push([...userIds].sort().join());
    });
    const shows = async (users: string): Promise<void> => {
      await vi.waitFor(() => {
        expect(seen.at(-1)).toBe(users);
      });
    };
    const { room } = enter(live);
    await shows("ada");
    const bo = await app.connect(as("bo"));
    await bo.call.lobbyService.enter({ room: "r1" });
    await shows("ada,bo");
    expect(present.current()).toBe(present.current());
    await drop(app, live.connection);
    await shows("");
    await bringBack(live.connection);
    await shows("ada,bo");
    // Cy's socket joins no room: nobody shows, from the moment the hello of the last user goes.
    room.release();
    const atOnce: (readonly string[])[] = [];
    const stop = live.connection.subscribe(() => {
      atOnce.push(present.current());
    });
    live.connection.setAuth({ principal: as("cy") });
    stop();
    expect(atOnce[0]).toEqual([]);
    expect(present.current()).toEqual([]);
    await shows("");
    await vi.waitFor(() => {
      expect(live.connection.getState().hello?.userId).toBe("cy");
    });
    enter(live);
    await shows("bo,cy");
    present.release();
    bo.close();
    await vi.waitFor(() => {
      expect(live.presence.users("r1")).toEqual(["cy"]);
    });
    expect([...present.current()].sort()).toEqual(["bo", "cy"]);
    expect(seen.at(-1)).toBe("bo,cy");
    expect(() => core.holdPresence(live, { room: "" }, () => undefined)).toThrow(
      new TypeError("holdPresence: room must be a non-empty string"),
    );
  });
});

describe("a room's host, without React", () => {
  it("gets a player's messages and sends the player its feed, again after a lost connection", async () => {
    const app = await createTestApp({ services: [defineGameService()], peers: true });
    apps.push(app as unknown as TestApp);
    const input = { worldId: WORLD_ID };
    const joins = (live: core.LiveStore) =>
      core.holdJoin(live, { contract: gameContract, method: "enter", input }, () => undefined);
    const ada = lives.as(app, "ada");
    const inside = joins(ada);
    await vi.waitFor(() => {
      expect(inside.current().isJoined).toBe(true);
    });
    await core.callMethod(ada.connection, { contract: gameContract, method: "host", input });
    const moves: string[] = [];
    const host = core
      .defineHost(gameContract, {
        channels: { move: ({ dx }, { peer }) => moves.push(`${peer.userId} ${String(dx)}`) },
        streams: { world: { seed: () => [{ tick: 0, players: [] }] } },
      })
      .serve(ada.connection, { room: WORLD });

    const bo = lives.as(app, "bo");
    const ticks: number[][] = [];
    const world = core.holdStream(
      bo,
      { contract: gameContract, stream: "world", scope: WORLD_ID },
      ({ items }) => ticks.push(items.map((item) => item.tick)),
    );
    const move = core.channelOf(bo, { contract: gameContract, channel: "move" });
    const entered = joins(bo);
    await vi.waitFor(() => {
      expect(ticks.at(-1)).toEqual([0]);
    });
    host.stream("world").push(WORLD_ID, { tick: 1, players: ["bo"] });
    await vi.waitFor(() => {
      expect(ticks.at(-1)).toEqual([0, 1]);
    });
    /** `fast` is never resent: a player sends until the host has one, as a game does each frame. */
    const arrives = async (dx: number): Promise<void> => {
      await vi.waitFor(() => {
        move.send({ ...input, dx, dy: 0 });
        expect(moves).toContain(`bo ${String(dx)}`);
      });
    };
    await arrives(1);

    await drop(app, bo.connection);
    move.send({ ...input, dx: 0, dy: 0 });
    await bringBack(bo.connection);
    await vi.waitFor(() => {
      expect(entered.current().isJoined).toBe(true);
    });
    await arrives(-1);
    expect(moves).not.toContain("bo 0");
    // The new way's seed replaced the feed.
    await vi.waitFor(() => {
      expect(world.current().items.map((item) => item.tick)).toEqual([0]);
    });
    world.release();
    const { length } = ticks;
    host.stream("world").push(WORLD_ID, { tick: 2, players: ["bo"] });
    await arrives(1);
    expect(ticks).toHaveLength(length);
    host.close();
  });
});
