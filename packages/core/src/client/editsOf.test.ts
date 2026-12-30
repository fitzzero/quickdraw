// What `editsOf` leaves on a connection (RFC 0003 section 11.4), over a socket that the test drives: a page that somebody opens
// and leaves fifty times may not leave fifty listeners behind. All else that a connection does to it is
// `test/client-core/edits.test.ts`'s, on a real server.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineContract, mutation, query } from "../index";
import type { QuickdrawConnection } from "./connection";
import { editsOf } from "./editsOf";
import { fakeConnection, fakeHello } from "./live/__tests__/fakeSocket";
import { liveStoreOf } from "./live/liveStore";

const contract = defineContract("thingService", {
  entity: z.object({ id: z.string(), name: z.string() }),
  methods: {
    get: query({ input: z.object({ id: z.string() }), output: "entity" }),
    update: mutation({ input: z.object({ id: z.string(), name: z.string() }), output: "entity" }),
  },
});

/** A connection that counts who listens to its state and for its hellos. */
function countedConnection() {
  const fake = fakeConnection();
  let count = 0;
  const counted = (listen: (listener: never) => () => void) => (listener: never) => {
    const stop = listen(listener);
    count += 1;
    return () => {
      count -= 1;
      stop();
    };
  };
  const { connection } = fake;
  Object.assign(connection, {
    subscribe: counted(connection.subscribe),
    onHello: counted(connection.onHello as (listener: never) => () => void),
  } satisfies Partial<Record<keyof QuickdrawConnection, unknown>>);
  return { ...fake, live: liveStoreOf(connection), listeners: () => count };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("leaves no listener on the connection, however often a page with it is opened", () => {
  const { live, listeners, setState } = countedConnection();
  const before = listeners();
  const edits = editsOf(live, { contract, method: "update" });
  expect(listeners()).toBe(before);
  for (let time = 0; time < 50; time += 1) {
    const stop = edits.subscribe(() => undefined);
    edits
      .current()
      .of({ id: "1", name: "Tent" })
      .text("name")
      .onType?.(time % 2 === 0 ? "" : "Tent");
    // What is typed waits for the line, and is taken back before the page goes
    setState({ status: "connecting" });
    edits.current().of({ id: "1", name: "Tent" }).back?.();
    stop();
    // A second time does nothing
    stop();
    setState({ status: "connected" });
  }
  expect([listeners(), vi.getTimerCount()]).toEqual([before, 0]);
});

it("waits once for the hello that says who somebody is, whatever they type before it", () => {
  const { live, listeners, setState } = countedConnection();
  setState({ hello: null });
  const before = listeners();
  const edits = editsOf(live, { contract, method: "update" });
  const stop = edits.subscribe(() => undefined);
  const open = listeners();
  for (let row = 0; row < 100; row += 1) {
    edits
      .current()
      .of({ id: String(row), name: "" })
      .text("name")
      .onType?.("Tent");
  }
  expect(listeners() - open).toBeLessThan(4);
  expect(edits.current().of({ id: "7", name: "" }).text("name").value).toBe("Tent");
  setState({ hello: fakeHello("u1") });
  expect(listeners()).toBe(open);
  // It was typed as the one who is here now, and is still there
  expect(edits.current().of({ id: "7", name: "" }).text("name").value).toBe("Tent");
  setState({ hello: fakeHello("u2") });
  expect(edits.current().of({ id: "7", name: "" }).text("name").value).toBe("");
  stop();
  expect(listeners()).toBe(before);
});

it("tells the page that nobody knows who is here, though another part of the app looked before it", () => {
  const { live, setState, connection } = countedConnection();
  const edits = editsOf(live, { contract, method: "update" });
  const name = () => edits.current().of({ id: "1", name: "Tent" }).text("name");
  // It hears of the connection first, and draws what it finds
  connection.subscribe(() => name());
  const seen: string[] = [];
  const stop = edits.subscribe(() => seen.push(name().value));
  name().onType?.("Tents");
  setState({ hello: null });
  expect(seen).toEqual(["Tents", "Tent"]);
  setState({ hello: fakeHello("u1") });
  expect(seen).toEqual(["Tents", "Tent", "Tents"]);
  setState({ hello: fakeHello("u2") });
  expect(seen.slice(3)).toEqual(["Tent"]);
  stop();
});

it("throws for a query, and for a method that the contract doesn't have", () => {
  const { live } = countedConnection();
  for (const method of ["get", "nope", "toString"]) {
    expect(() => editsOf(live, { contract, method: method as "update" })).toThrow(TypeError);
  }
});
