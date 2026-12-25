// What a socket received, in turns (`received.ts`): each frame after the
// answer before it reached its caller, as over a browser's WebSocket. One
// read with several messages is made by hand (`feed`), or by a real server
// that holds its output (`holdOutput`).

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineContract, mutation, query } from "../index";
import { db, qd } from "../server/__tests__/fixtures";
import { createTestApp, type TestApp } from "../testing/index";
import {
  alice,
  bob,
  clientHarness,
  feed,
  holdOutput,
  testAuth,
  until,
  whenStatus,
} from "./__tests__/fixtures";
import { call } from "./call";
import type { QuickdrawConnection } from "./connection";
import { liveStoreOf } from "./live/liveStore";

const hall = defineContract("hallService", {
  methods: {
    /** Never answered by the server: the test feeds its answer. */
    ask: query({ input: z.undefined(), output: z.string() }),
    enter: mutation({ input: z.undefined(), output: z.string() }),
  },
  events: { came: { payload: z.string() } },
});

const never = new Promise<string>(() => {
  // Never settled.
});

const apps: TestApp[] = [];
const outputs: ReturnType<typeof holdOutput>[] = [];
const harness = clientHarness();

afterEach(async () => {
  outputs.length = 0;
  await Promise.all(apps.splice(0).map(async (app) => await app.close()));
});

/** A connected client of a server with the hall; `heard` is told of each "came" event. */
async function connected(transport: "websocket" | "polling" = "websocket") {
  const service = qd.defineService(hall, {
    methods: {
      ask: { access: "public", handler: async () => await never },
      enter: {
        access: "public",
        handler: ({ ctx }) => {
          ctx.rooms.join("hall");
          outputs.push(holdOutput(app as unknown as TestApp, ctx.socketId ?? ""));
          return "entered";
        },
      },
    },
  });
  const app = await createTestApp({ services: [service], db, auth: testAuth });
  apps.push(app as unknown as TestApp);
  const connection = harness.connection(app.url, { transports: [transport] });
  const { events } = liveStoreOf(connection);
  const heard: string[] = [];
  connection.open();
  await whenStatus(connection, "connected");
  await until(() => connection.getState().hello !== null);
  return { app, connection, events, heard };
}

/** Calls `ask`; the call, and the packet of its answer. */
function asking(connection: QuickdrawConnection, signal?: AbortSignal) {
  const { acks } = connection.socket as unknown as { readonly acks: object };
  const before = new Set(Object.keys(acks));
  const reply = call(connection, {
    service: "hallService",
    method: "ask",
    ...(signal === undefined ? {} : { signal }),
  });
  const id = Object.keys(acks).find((ack) => !before.has(ack)) ?? "";
  return { reply, answer: `3${id}${JSON.stringify([{ ok: true, d: "answer" }])}` };
}

const frame = (event: string, payload: unknown): string => `2${JSON.stringify([event, payload])}`;
const came = (name: string): string => frame("qd:event", ["hallService", "came", name]);

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Keeps this thread busy, so a timer set before is due when it returns. */
function block(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // busy
  }
}

describe("frames of one read", () => {
  it("hears an answer, an event and every later frame in the order they arrived", async () => {
    const { connection, events, heard } = await connected();
    events.on("hallService", "came", (name) => heard.push(String(name)));
    const others = ["qd:stream", "qd:presence", "qd:host", "qd:peer", "qd:relay", "qd:e", "qd:c"];
    connection.socket.onAny((event: string) => {
      if (event !== "qd:event") {
        heard.push(event);
      }
    });
    const first = asking(connection);
    const second = asking(connection);
    void first.reply.then(() => heard.push("first"));
    void second.reply.then(() => heard.push("second"));
    const rest = others.map((event) => frame(event, null));
    feed(connection, came("bo"), first.answer, came("cy"), ...rest, second.answer, came("di"));
    await until(() => heard.includes("di"));
    expect(heard).toEqual(["bo", "first", "cy", ...others, "second", "di"]);
  });

  it("hands over a frame with no answer before it in its tick", async () => {
    const { connection, events, heard } = await connected();
    events.on("hallService", "came", (name) => heard.push(String(name)));
    await new Promise<void>((resolve) => {
      setTimeout(() => {
        feed(connection, came("bo"), came("cy"));
      }, 1);
      // The very next task.
      setTimeout(() => {
        heard.push("next task");
        resolve();
      }, 1);
      block(5);
    });
    expect(heard).toEqual(["bo", "cy", "next task"]);
  });

  it("hands over a frame that arrives in a later task than the answer at once, as in a browser", async () => {
    const { connection, events, heard } = await connected();
    events.on("hallService", "came", (name) => heard.push(String(name)));
    const { reply, answer } = asking(connection);
    void reply.then(() => heard.push("answer"));
    // Two timers due together: two tasks, with nothing but microtasks between them.
    await new Promise<void>((resolve) => {
      setTimeout(() => {
        feed(connection, answer);
      }, 1);
      setTimeout(() => {
        feed(connection, came("bo"));
        void Promise.resolve().then(() => {
          heard.push("same tick");
          resolve();
        });
      }, 1);
      block(5);
    });
    expect(heard).toEqual(["answer", "bo", "same tick"]);
  });

  it("rejects a call aborted while its answer waits with CANCELLED", async () => {
    const { connection, events, heard } = await connected();
    const controller = new AbortController();
    events.on("hallService", "came", () => {
      controller.abort();
    });
    const first = asking(connection);
    const second = asking(connection, controller.signal);
    void first.reply.then(() => heard.push("first"));
    feed(connection, first.answer, came("bo"), second.answer);
    await expect(second.reply).rejects.toMatchObject({ code: "CANCELLED" });
    expect(heard).toEqual(["first"]);
  });

  it("lets a handler that the answer's caller registers hear the event behind it", async () => {
    const { connection, events, heard } = await connected();
    const { reply, answer } = asking(connection);
    void reply.then(() => events.on("hallService", "came", (name) => heard.push(String(name))));
    feed(connection, answer, came("bo"));
    await wait(20);
    expect(heard).toEqual(["bo"]);
  });

  it("hands over a long read ahead of the renders it causes", async () => {
    const { connection, events, heard } = await connected();
    let renders = 0;
    let scheduled = false;
    events.on("hallService", "came", (name) => {
      heard.push(String(name));
      if (!scheduled) {
        scheduled = true;
        // As React schedules a render on Node.
        setImmediate(() => {
          scheduled = false;
          renders += 1;
        });
      }
    });
    const packets = Array.from({ length: 100 }, (_, n) => {
      const { reply, answer } = asking(connection);
      void reply.then(() => heard.push(`answer ${n}`));
      return [answer, came(String(n))];
    });
    feed(connection, ...packets.flat());
    await until(() => heard.length === 200 && !scheduled);
    expect(heard).toEqual(Array.from({ length: 100 }, (_, n) => [`answer ${n}`, `${n}`]).flat());
    expect(renders).toBeLessThan(10);
  });
});

describe("the end of a socket with frames that wait", () => {
  /** Feeds two answers, each with an event behind it, after `before`; what is heard, the end included. */
  async function waiting(...before: string[]) {
    const made = await connected();
    const { connection, events, heard } = made;
    events.on("hallService", "came", (name) => heard.push(String(name)));
    connection.socket.on("disconnect", (reason) => heard.push(reason));
    const first = asking(connection);
    const second = asking(connection);
    void first.reply.then(() => heard.push("first"));
    second.reply.then(
      () => heard.push("second"),
      () => heard.push("second failed"),
    );
    return {
      ...made,
      first,
      send: () => {
        feed(connection, ...before, first.answer, came("bo"), second.answer, came("cy"));
      },
    };
  }

  const all = ["first", "bo", "second", "cy"];

  it("loses nothing to a qd:rotate that comes due meanwhile", async () => {
    const { connection, heard, send } = await waiting(frame("qd:rotate", { withinMs: 1 }));
    await new Promise<void>((resolve) => {
      setTimeout(() => {
        send();
        void Promise.resolve().then(() => {
          block(5);
          resolve();
        });
      }, 1);
    });
    await until(() => heard.length === 5);
    expect(heard).toEqual([...all, "io client disconnect"]);
    await whenStatus(connection, "connected");
  });

  it("loses nothing when the answer's caller refreshes the same user's token", async () => {
    const { connection, first, heard, send } = await waiting();
    void first.reply.then(() => {
      connection.setAuth({ principal: alice, refreshed: true });
    });
    send();
    await until(() => connection.getState().hello?.userId === alice.userId && heard.length === 5);
    expect(heard.filter((name) => name !== "second")).toEqual([
      "first",
      "bo",
      "cy",
      "io client disconnect",
    ]);
    expect(heard).toContain("second");
  });

  it("hands over what waits as the last user when another user's credentials replace them", async () => {
    const { connection, events, first, heard, send } = await waiting();
    events.on("hallService", "came", () => {
      heard.push(`as ${String(connection.getState().hello?.userId)}`);
    });
    void first.reply.then(() => {
      connection.setAuth({ principal: bob });
    });
    send();
    await until(() => connection.getState().hello?.userId === bob.userId);
    expect(heard.filter((name) => name.startsWith("as "))).toEqual([
      `as ${alice.userId}`,
      `as ${alice.userId}`,
    ]);
  });

  it("drops what waits when the app closes the connection", async () => {
    const { connection, first, heard, send } = await waiting();
    void first.reply.then(() => {
      connection.close();
    });
    send();
    await wait(20);
    expect(heard).toEqual(["first", "io client disconnect", "second failed"]);
  });

  it("ends after what it received, when the transport closes in the same read", async () => {
    const { connection, heard, send } = await waiting();
    send();
    connection.socket.io.engine.close();
    await until(() => heard.length === 5);
    expect(heard).toEqual([...all, "forced close"]);
    // The next socket starts with nothing waiting.
    await until(() => connection.getState().status === "connected");
    heard.length = 0;
    const next = asking(connection);
    void next.reply.then(() => heard.push("next"));
    feed(connection, next.answer, came("di"));
    await until(() => heard.length === 2);
    expect(heard).toEqual(["next", "di"]);
  });

  it.each(["websocket", "polling"] as const)(
    "ends after what it received, when the server ends it in the same read over %s",
    async (transport) => {
      const { app, connection, events, heard } = await connected(transport);
      events.on("hallService", "came", (name) => heard.push(String(name)));
      connection.socket.on("disconnect", (reason) => heard.push(reason));
      const entered = call(connection, { service: "hallService", method: "enter" });
      void entered.then(() => heard.push("answer"));
      await until(() => outputs.length === 1);
      await outputs[0]?.queued(1);
      app.server.rooms.emit("hall", hall, "came", "bo");
      app.server.io.sockets.sockets.get(connection.socket.id ?? "")?.disconnect(true);
      await outputs[0]?.queued(3);
      outputs[0]?.release();
      await until(() => heard.length === 3);
      expect(heard).toEqual(["answer", "bo", "io server disconnect"]);
      await whenStatus(connection, "disconnected");
    },
  );
});

describe("fake timers", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
  });

  it("hold no frame back, set before the client is imported too", async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const { receiveInTurns } = await import("./received");
    const heard: unknown[] = [];
    const manager = {
      ondecoded: (_packet: unknown): void => undefined,
      onclose: (): void => undefined,
      _close: (): void => undefined,
      emitReserved: (_event: string, packet: { readonly data: unknown }) => heard.push(packet.data),
    };
    receiveInTurns({ io: manager });
    manager.ondecoded({ type: 3, nsp: "/", id: 1, data: "answer" });
    manager.ondecoded({ type: 2, nsp: "/", data: "event" });
    await Promise.resolve();
    expect(heard).toEqual(["answer"]);
    vi.useRealTimers();
    await until(() => heard.length === 2);
    expect(heard).toEqual(["answer", "event"]);
  });
});
