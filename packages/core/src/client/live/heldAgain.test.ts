// What is let go of and held again within one tick, with another user's
// hello, or a new socket, in between (RFC 0003 sections 6, 8.1 and 11.5). A
// store keeps a record for a tick after its last holding ended, for a
// remount; the user who comes then is shown nothing of the last one's, and
// is asked for everything anew.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineContract } from "../../contract/defineContract";
import { query } from "../../contract/methods";
import { fakeConnection, fakeHello } from "./__tests__/fakeSocket";
import { holdCollection } from "./holdCollection";
import { holdEntity } from "./holdEntity";
import { holdQuery } from "./holdQuery";
import { holdStream } from "./holdStream";
import { liveStoreOf, type LiveStore } from "./liveStore";

const row = z.object({ id: z.string(), chatId: z.string() });
const chat = defineContract("chatService", {
  entity: row,
  methods: { count: query({ input: z.object({ of: z.string() }), output: z.number() }) },
  collections: { byChat: { scope: "chatId", item: "entity", order: [["id", "asc"]] } },
  streams: { logs: { item: z.string(), access: "authenticated" } },
});

const nothing = (): void => undefined;
const mine = { id: "m1", chatId: "c1" };

/** Each thing a script holds: how, what asks the server for it, an answer, and what it shows then. */
const HELD = [
  {
    name: "a row",
    hold: (live: LiveStore) => holdEntity(live, { contract: chat, id: "m1" }, nothing),
    event: "qd:sub",
    answer: { ok: true, r: [{ ok: true, rev: 1, d: mine }] },
    shown: { data: mine },
    nothing: { data: undefined, isLoading: true },
  },
  {
    name: "a scope",
    hold: (live: LiveStore) =>
      holdCollection(live, { contract: chat, collection: "byChat", scope: "c1" }, nothing),
    event: "qd:col:sub",
    answer: { ok: true, rev: 1, items: [mine], total: 1, cursor: null, limit: 100 },
    shown: { items: [mine] },
    nothing: { items: [], isLoading: true },
  },
  {
    name: "a feed",
    hold: (live: LiveStore) => holdStream(live, { contract: chat, stream: "logs" }, nothing),
    event: "qd:stream:sub",
    answer: { ok: true, seed: ["for u1"] },
    shown: { items: ["for u1"] },
    nothing: { items: [], isLoading: true },
  },
  {
    name: "a query",
    hold: (live: LiveStore) =>
      holdQuery(live, { contract: chat, method: "count", input: { of: "c1" } }, nothing),
    event: "qd:call",
    answer: { ok: true, d: 1 },
    shown: { data: 1 },
    nothing: { data: undefined, isLoading: true },
  },
] as const;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe.each(HELD)("$name held again", ({ hold, event, answer, shown, nothing: empty }) => {
  /** Held, answered, and let go of just now. */
  async function letGo() {
    const fake = fakeConnection();
    const live = liveStoreOf(fake.connection);
    const first = hold(live);
    await vi.advanceTimersByTimeAsync(0);
    fake.answer(event, 0, answer);
    await vi.advanceTimersByTimeAsync(300);
    expect(first.current()).toMatchObject(shown);
    first.release();
    return { fake, live };
  }

  it("after another user's hello in that tick shows nothing of the last one's, and asks anew", async () => {
    const { fake, live } = await letGo();
    fake.setState({ hello: fakeHello("u2") });
    const second = hold(live);
    expect(second.current()).toMatchObject(empty);
    await vi.advanceTimersByTimeAsync(300);
    expect(fake.sent(event)).toHaveLength(2);
    expect(second.current()).toMatchObject(empty);
  });

  it("after the hello of new credentials in that tick is asked for, though it waited before", async () => {
    const { fake, live } = await letGo();
    fake.setState({ hello: null });
    // Held while nobody knows for whom, and let go of.
    hold(live).release();
    fake.setState({ hello: fakeHello("u1") });
    const second = hold(live);
    await vi.advanceTimersByTimeAsync(300);
    fake.answer(event, 1, answer);
    await vi.advanceTimersByTimeAsync(300);
    expect(second.current()).toMatchObject(shown);
  });

  it("with nothing in between keeps what it had, and asks nothing", async () => {
    const { fake, live } = await letGo();
    const second = hold(live);
    expect(second.current()).toMatchObject(shown);
    await vi.advanceTimersByTimeAsync(300);
    expect(fake.sent(event)).toHaveLength(1);
  });
});
