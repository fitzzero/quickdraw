// The order a connection hands over what it received (`handOver.ts`): on its
// own, under the event bus, and on a real connection whose server sends an
// answer and the events after it in one read.

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineContract, mutation } from "../index";
import { db, deferred, qd } from "../server/__tests__/fixtures";
import { createTestApp, type TestApp } from "../testing/index";
import { bob, clientHarness, holdOutput, testAuth, until, whenStatus } from "./__tests__/fixtures";
import { call } from "./call";
import { createHandOver } from "./handOver";
import { createEventBus } from "./live/events";
import { liveStoreOf } from "./live/liveStore";

/** A macrotask after those queued by then. */
const macrotask = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** An order, what was heard in it, and an answer whose caller hears it `steps` microtasks late. */
function heardIn() {
  const handOver = createHandOver();
  const heard: string[] = [];
  return {
    handOver,
    heard,
    answer(name: string, steps = 10): void {
      const { promise, resolve } = deferred();
      void (async () => {
        await promise;
        for (let step = 0; step < steps; step += 1) {
          await Promise.resolve();
        }
        heard.push(name);
      })();
      handOver.answer(resolve);
    },
    event(name: string): void {
      handOver.event(() => heard.push(name));
    },
  };
}

describe("createHandOver", () => {
  it("hands an event over at once, in the same tick, with no answer before it", async () => {
    const { heard, answer, event } = heardIn();
    event("e1");
    expect(heard).toEqual(["e1"]);
    // An answer whose caller heard it holds nothing back either.
    answer("a1");
    await macrotask();
    event("e2");
    expect(heard).toEqual(["e1", "a1", "e2"]);
  });

  it("hands over events behind an answer in order, one macrotask later", async () => {
    const { heard, answer, event } = heardIn();
    answer("a1");
    event("e1");
    event("e2");
    expect(heard).toEqual([]);
    await macrotask();
    expect(heard).toEqual(["a1", "e1", "e2"]);
  });

  it("settles an answer behind the events before it, and holds what follows it", async () => {
    const { heard, answer, event } = heardIn();
    answer("a1");
    answer("a2", 5);
    event("e1");
    answer("a3");
    answer("a4", 12);
    event("e2");
    event("e3");
    answer("a5");
    await vi.waitFor(() => {
      expect(heard).toHaveLength(8);
    });
    // a1 and a2 are on their way together: the shorter promise chain is heard first, as ever.
    expect(heard).toEqual(["a2", "a1", "e1", "a3", "a4", "e2", "e3", "a5"]);
    await macrotask();
    event("e4");
    expect(heard.at(-1)).toBe("e4");
  });

  it("holds nothing once the socket is gone: events are handed over, or dropped when it was replaced", async () => {
    for (const replaced of [false, true]) {
      const { handOver, heard, answer, event } = heardIn();
      answer("a1");
      event("e1");
      answer("a2");
      event("e2");
      handOver.end(replaced);
      await macrotask();
      await macrotask();
      expect([...heard].sort()).toEqual(replaced ? ["a1", "a2"] : ["a1", "a2", "e1", "e2"]);
    }
  });

  it("drops the events left when a handler replaces the socket", async () => {
    const { handOver, heard, answer, event } = heardIn();
    answer("a1");
    handOver.event(() => {
      heard.push("replacing");
      handOver.end(true);
    });
    event("e1");
    await macrotask();
    await macrotask();
    expect(heard).toEqual(["a1", "replacing"]);
  });
});

describe("the event bus behind an answer", () => {
  it("goes on past a handler that throws, and calls no handler that stopped meanwhile", async () => {
    const handOver = createHandOver();
    const bus = createEventBus(handOver);
    const heard: unknown[] = [];
    const thrown = vi.fn();
    const rethrow = vi.spyOn(globalThis, "queueMicrotask").mockImplementation((run) => {
      try {
        run();
      } catch (error) {
        thrown(error);
      }
    });
    try {
      bus.on("s", "e", (payload) => {
        if (payload === 1) {
          throw new Error("handler");
        }
      });
      const stop = bus.on("s", "e", (payload) => heard.push(`stopped ${String(payload)}`));
      bus.on("s", "e", (payload) => heard.push(payload));
      handOver.answer(() => undefined);
      bus.receive(["s", "e", 1]);
      bus.receive(["s", "e", 2]);
      stop();
      expect(heard).toEqual([]);
      await macrotask();
      expect(heard).toEqual([1, 2]);
      expect(thrown).toHaveBeenCalledTimes(1);
    } finally {
      rethrow.mockRestore();
    }
  });
});

const guests = defineContract("guestsService", {
  methods: { enter: mutation({ input: z.undefined(), output: z.string() }) },
  events: { came: { payload: z.string() } },
});

describe("a connection's answers and events", () => {
  const harness = clientHarness();

  /** A connected client whose `enter` is answered; its output is held once the call runs. */
  async function entering() {
    const held: { output?: ReturnType<typeof holdOutput> } = {};
    const service = qd.defineService(guests, {
      methods: {
        enter: {
          access: "public",
          handler: ({ ctx }) => {
            ctx.rooms.join("hall");
            held.output = holdOutput(app as unknown as TestApp, ctx.socketId ?? "");
            return "entered";
          },
        },
      },
    });
    const app = await createTestApp({ services: [service], db, auth: testAuth });
    const connection = harness.connection(app.url);
    const heard: string[] = [];
    liveStoreOf(connection).events.on("guestsService", "came", (name) => heard.push(String(name)));
    connection.open();
    await whenStatus(connection, "connected");
    await until(() => connection.getState().hello !== null);
    const answered = call(connection, { service: "guestsService", method: "enter" }).then(() =>
      heard.push("answer"),
    );
    await until(() => held.output !== undefined);
    const output = held.output as ReturnType<typeof holdOutput>;
    await output.queued(1);
    return { app, connection, heard, answered, output };
  }

  it("hands over an answer, then the events the same read held", async () => {
    const { app, heard, answered, output } = await entering();
    try {
      app.server.rooms.emit("hall", guests, "came", "bo");
      app.server.rooms.emit("hall", guests, "came", "cy");
      await output.queued(3);
      output.release();
      await answered;
      await until(() => heard.length === 3);
      expect(heard).toEqual(["answer", "bo", "cy"]);
    } finally {
      await app.close();
    }
  });

  it("drops an event that waits when new credentials replace the socket", async () => {
    const { app, connection, heard, answered, output } = await entering();
    try {
      // Registered after the live store's listener: the event is in the queue by then.
      connection.socket.once("qd:event", () => {
        connection.setAuth({ principal: bob });
      });
      app.server.rooms.emit("hall", guests, "came", "bo");
      await output.queued(2);
      output.release();
      await answered;
      await until(() => connection.getState().hello?.userId === bob.userId);
      expect(heard).toEqual(["answer"]);
    } finally {
      await app.close();
    }
  });

  it("still hands over an event the server sent just before it ended the socket", async () => {
    const { app, connection, heard, answered, output } = await entering();
    try {
      app.server.rooms.emit("hall", guests, "came", "bo");
      await output.queued(2);
      app.server.io.sockets.sockets.get(connection.socket.id ?? "")?.disconnect();
      await output.queued(3);
      output.release();
      await answered;
      await whenStatus(connection, "disconnected");
      expect([...heard].sort()).toEqual(["answer", "bo"]);
    } finally {
      await app.close();
    }
  });
});
