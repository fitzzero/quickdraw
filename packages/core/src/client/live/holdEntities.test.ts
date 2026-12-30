// Several rows in one holding (RFC 0003 section 11.5), over a socket the test
// drives: what they show together, and what `hold` asks for and lets go of.
// What every holding does is in `waits.test.ts` and `heldAgain.test.ts`;
// against a real server it is in `test/client-core/entities.test.ts`.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineContract } from "../../contract/defineContract";
import { fakeConnection, fakeHello } from "./__tests__/fakeSocket";
import { holdEntities, type HoldEntitiesTarget } from "./holdEntities";
import type { EntitiesSnapshot } from "./holding";
import { liveStoreOf } from "./liveStore";

const user = defineContract("userService", {
  entity: z.object({ id: z.string(), name: z.string() }),
  methods: {},
});

type Shown = EntitiesSnapshot<{ id: string; name: string }>;

const row = (id: string, name = id.toUpperCase()) => ({ ok: true, rev: 1, d: { id, name } });
const refused = { ok: false, e: { code: "FORBIDDEN", message: "Insufficient permissions" } };
const answerOf = (...r: readonly unknown[]) => ({ ok: true, r });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(10);
};

async function setup(ids: readonly string[]) {
  const fake = fakeConnection();
  const told: Shown[] = [];
  const rows = holdEntities(liveStoreOf(fake.connection), { contract: user, ids }, (shown) => {
    told.push(shown);
  });
  await settle();
  const asked = (event = "qd:sub"): unknown[] => fake.sent(event).map(({ frame }) => frame.ids);
  const names = (): (string | undefined)[] => rows.current().data.map((each) => each?.name);
  return { fake, told, rows, asked, names };
}

describe("holdEntities", () => {
  it("asks for its rows together, and shows them in the order of the ids, one twice too", async () => {
    const { fake, told, rows, asked, names } = await setup(["b", "a", "", "b"]);
    expect(asked()).toEqual([["b", "a"]]);
    expect(rows.current()).toMatchObject({ isLoading: true, error: null });
    fake.answer("qd:sub", 0, answerOf(row("b"), row("a")));
    await settle();
    expect(names()).toEqual(["B", "A", undefined, "B"]);
    expect([...rows.current().byId.keys()]).toEqual(["b", "a"]);
    expect(rows.current().isLoading).toBe(false);
    expect(told).toHaveLength(2);
    expect(told.at(-1)).toBe(rows.current());
  });

  it("holds nothing without ids, and isn't loading then", async () => {
    const { rows, asked } = await setup([]);
    expect(asked()).toEqual([]);
    expect(rows.current()).toMatchObject({ data: [], isLoading: false, error: null });
  });

  it("tells of a row that changes, and leaves the others the same objects", async () => {
    const { fake, told, rows, names } = await setup(["a", "b"]);
    fake.answer("qd:sub", 0, answerOf(row("a"), row("b")));
    await settle();
    const [, before] = rows.current().data;
    fake.deliver("qd:e", { t: "p", s: "userService", id: "a", rev: 2, d: { name: "Ada" } });
    await settle();
    expect(names()).toEqual(["Ada", "B"]);
    expect(rows.current().data[1]).toBe(before);
    expect(told).toHaveLength(3);
  });

  it("leaves the others as they are when one is refused", async () => {
    const { fake, rows, names } = await setup(["a", "b"]);
    fake.answer("qd:sub", 0, answerOf(refused, row("b")));
    await settle();
    expect(names()).toEqual([undefined, "B"]);
    expect(rows.current().error?.code).toBe("FORBIDDEN");
    expect([...rows.current().errors.keys()]).toEqual(["a"]);
  });

  it("tells of a second refusal, while another row still loads", async () => {
    const { fake, told, rows } = await setup(["a"]);
    rows.hold(["a", "b"]);
    await settle();
    rows.hold(["a", "b", "c"]);
    await settle();
    fake.answer("qd:sub", 0, answerOf(refused));
    await settle();
    expect([...(told.at(-1)?.errors.keys() ?? [])]).toEqual(["a"]);
    fake.answer("qd:sub", 1, answerOf(refused));
    await settle();
    expect([...(told.at(-1)?.errors.keys() ?? [])]).toEqual(["a", "b"]);
    expect(told.at(-1)?.isLoading).toBe(true);
  });

  it("refresh() asks for every row again, each once", async () => {
    const { fake, rows, asked, names } = await setup(["a", "b", "a"]);
    fake.answer("qd:sub", 0, answerOf(refused, refused));
    await settle();
    let refreshed = false;
    void rows.refresh().then(() => {
      refreshed = true;
    });
    await settle();
    expect(asked()).toEqual([
      ["a", "b"],
      ["a", "b"],
    ]);
    expect(refreshed).toBe(false);
    fake.answer("qd:sub", 1, answerOf(row("a"), row("b")));
    await settle();
    expect(refreshed).toBe(true);
    expect(names()).toEqual(["A", "B", "A"]);
  });

  it("refuses a contract that has no entity", () => {
    const lobby = defineContract("lobbyService", { methods: {} });
    const target = { contract: lobby, ids: ["a"] } as unknown as HoldEntitiesTarget<typeof user>;
    expect(() =>
      holdEntities(liveStoreOf(fakeConnection().connection), target, () => undefined),
    ).toThrow(new TypeError("holdEntities: lobbyService declares no entity"));
  });
});

describe("hold()", () => {
  it("asks only for who is new, and lets go of who is missing", async () => {
    const { fake, told, rows, asked, names } = await setup(["a", "b"]);
    fake.answer("qd:sub", 0, answerOf(row("a"), row("b")));
    await settle();
    const heard = told.length;
    rows.hold(["c", "b"]);
    // At once, in the order of the new ids; the listener hears it later.
    expect(names()).toEqual([undefined, "B"]);
    expect(rows.current().isLoading).toBe(true);
    expect(told).toHaveLength(heard);
    await settle();
    expect(told).toHaveLength(heard + 1);
    expect(asked()).toEqual([["a", "b"], ["c"]]);
    expect(asked("qd:unsub")).toEqual([["a"]]);
    fake.answer("qd:sub", 1, answerOf(row("c")));
    await settle();
    expect(names()).toEqual(["C", "B"]);
    // Who was let go of is no news any more, and who is held still is.
    const before = told.length;
    fake.deliver("qd:e", { t: "p", s: "userService", id: "a", rev: 2, d: { name: "Ada" } });
    await settle();
    expect(told).toHaveLength(before);
    fake.deliver("qd:e", { t: "p", s: "userService", id: "b", rev: 2, d: { name: "Bo" } });
    await settle();
    expect(names()).toEqual(["C", "Bo"]);
  });

  it("with the same rows asks nothing and tells nothing", async () => {
    const { fake, told, rows, asked } = await setup(["a"]);
    fake.answer("qd:sub", 0, answerOf(row("a")));
    await settle();
    const [shown, heard] = [rows.current(), told.length];
    rows.hold(["a"]);
    expect(rows.current()).toBe(shown);
    await settle();
    expect(told).toHaveLength(heard);
    expect(asked()).toEqual([["a"]]);
    expect(asked("qd:unsub")).toEqual([]);
  });

  it("takes the ids as they are then, whatever becomes of the list", async () => {
    const ids = ["a"];
    const { fake, rows, names } = await setup(ids);
    fake.answer("qd:sub", 0, answerOf(row("a")));
    await settle();
    ids.push("b");
    expect(names()).toEqual(["A"]);
    rows.hold([]);
    expect(rows.current()).toMatchObject({ data: [], isLoading: false });
  });

  it("shows the new rows also while new credentials await their hello", async () => {
    const { fake, rows, names } = await setup(["a"]);
    fake.answer("qd:sub", 0, answerOf(row("a")));
    await settle();
    fake.setState({ hello: null });
    expect(names()).toEqual([undefined]);
    rows.hold(["a", "b"]);
    expect(names()).toEqual([undefined, undefined]);
    rows.hold([]);
    expect(rows.current()).toMatchObject({ data: [], isLoading: false });
    fake.setState({ hello: fakeHello("u2") });
    expect(names()).toEqual([]);
  });

  it("does nothing after release()", async () => {
    const { fake, told, rows, asked } = await setup(["a"]);
    fake.answer("qd:sub", 0, answerOf(row("a")));
    await settle();
    rows.release();
    const [shown, heard] = [rows.current(), told.length];
    rows.hold(["b"]);
    await rows.refresh();
    await settle();
    expect(rows.current()).toBe(shown);
    expect(told).toHaveLength(heard);
    expect(asked()).toEqual([["a"]]);
    expect(asked("qd:unsub")).toEqual([["a"]]);
  });

  it("may be called by the listener", async () => {
    const fake = fakeConnection();
    const rows = holdEntities(
      liveStoreOf(fake.connection),
      { contract: user, ids: ["a"] },
      ({ byId }) => {
        rows.hold(byId.has("a") ? ["a", "b"] : ["a"]);
      },
    );
    await settle();
    fake.answer("qd:sub", 0, answerOf(row("a")));
    await settle();
    expect(fake.sent("qd:sub").map(({ frame }) => frame.ids)).toEqual([["a"], ["b"]]);
    rows.release();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
  });
});
