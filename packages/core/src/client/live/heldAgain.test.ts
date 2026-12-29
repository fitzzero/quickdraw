// What is let go of and held again within one tick, with another user's
// hello, or a new socket, in between (RFC 0003 sections 6, 8.1 and 11.5). A
// store keeps a record for a tick after its last holding ended, for a
// remount; the user who comes then is shown nothing of the last one's, and
// is asked for everything anew. For the same user the record goes on, with
// whatever the server sent in between.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeConnection, fakeHello } from "./__tests__/fakeSocket";
import { HELD } from "./__tests__/holdings";
import { liveStoreOf } from "./liveStore";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const refusal = { ok: false, e: { code: "FORBIDDEN", message: "Insufficient permissions" } };

/** What a request may still be answered once nobody waits for it: its data, or that all or one row is refused. */
const LATE = [
  { name: "what it asked for", late: undefined },
  { name: "a refusal", late: refusal },
  { name: "a refusal of the row", late: { ok: true, r: [refusal] } },
] as const;

describe.each(HELD)("$name let go of while its request is out", (kind) => {
  it.each(LATE)("and held again, takes no answer to that one: $name", async ({ late }) => {
    const { hold, event, answer, shown, nothing: empty } = kind;
    const fake = fakeConnection();
    const live = liveStoreOf(fake.connection);
    const first = hold(live);
    await vi.advanceTimersByTimeAsync(300);
    first.release();
    await vi.advanceTimersByTimeAsync(300);
    const second = hold(live);
    await vi.advanceTimersByTimeAsync(300);
    expect(fake.sent(event)).toHaveLength(2);
    fake.answer(event, 0, late ?? answer);
    await vi.advanceTimersByTimeAsync(300);
    expect(second.current()).toMatchObject({ ...empty, error: null });
    fake.answer(event, 1, answer);
    await vi.advanceTimersByTimeAsync(300);
    expect(second.current()).toMatchObject({ ...shown, error: null });
  });

  it("and held again, keeps its answer when that one is answered last", async () => {
    const { hold, event, answer, shown } = kind;
    const fake = fakeConnection();
    const live = liveStoreOf(fake.connection);
    const first = hold(live);
    await vi.advanceTimersByTimeAsync(300);
    first.release();
    await vi.advanceTimersByTimeAsync(300);
    const second = hold(live);
    await vi.advanceTimersByTimeAsync(300);
    fake.answer(event, 1, answer);
    await vi.advanceTimersByTimeAsync(300);
    fake.answer(event, 0, event === "qd:sub" ? { ok: true, r: [refusal] } : refusal);
    await vi.advanceTimersByTimeAsync(300);
    expect(second.current()).toMatchObject({ ...shown, error: null });
  });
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

const UNSUBSCRIBE: Readonly<Record<string, string>> = {
  "qd:sub": "qd:unsub",
  "qd:col:sub": "qd:col:unsub",
  "qd:stream:sub": "qd:stream:unsub",
};

describe.each(HELD.filter(({ event }) => event in UNSUBSCRIBE))(
  "$name let go of while its request waits in the connection's lane",
  ({ hold, event }) => {
    it("is taken back after that request, not before", async () => {
      const fake = fakeConnection();
      const live = liveStoreOf(fake.connection);
      // As many as the lane sends at once, each unanswered.
      for (let row = 0; row < 8; row += 1) {
        live.entities.subscribe("chatService", [`other-${row}`]);
        await vi.advanceTimersByTimeAsync(0);
      }
      const held = hold(live);
      await vi.advanceTimersByTimeAsync(300);
      held.release();
      await vi.advanceTimersByTimeAsync(300);
      expect(fake.emitted).toHaveLength(8);
      fake.answer("qd:sub", 0, { ok: true, r: [refusal] });
      expect(fake.emitted.slice(8).map((sent) => sent.event)).toEqual([event, UNSUBSCRIBE[event]]);
    });
  },
);

/** What the server says of what is held, once it was answered: what it changed to, and that it is over. */
const NEWS = [
  {
    name: "a row",
    change: ["qd:e", { t: "p", s: "chatService", id: "m1", rev: 5, d: { chatId: "c9" } }],
    changed: { data: { id: "m1", chatId: "c9" } },
    end: { kind: "entity", reason: "access", s: "chatService", id: "m1" },
    ended: { data: undefined },
  },
  {
    name: "a scope",
    change: [
      "qd:c",
      {
        s: "chatService",
        c: "byChat",
        scope: "c1",
        rev: 5,
        deltas: [{ t: "added", item: { id: "m2", chatId: "c1" } }],
      },
    ],
    changed: {
      items: [
        { id: "m1", chatId: "c1" },
        { id: "m2", chatId: "c1" },
      ],
    },
    end: { kind: "collection", reason: "access", s: "chatService", c: "byChat", scope: "c1" },
    ended: { items: [] },
  },
  {
    name: "a feed",
    change: ["qd:stream", ["chatService", "logs", null, "one more"]],
    changed: { items: ["for u1", "one more"] },
    end: { kind: "stream", reason: "access", s: "chatService", stream: "logs" },
    ended: { items: [] },
  },
] as const;

describe.each(HELD)("$name let go of and held again within one tick", (kind) => {
  it("takes the answer that came in between", async () => {
    const { hold, event, answer, shown } = kind;
    const fake = fakeConnection();
    const live = liveStoreOf(fake.connection);
    const first = hold(live);
    await vi.advanceTimersByTimeAsync(300);
    first.release();
    fake.answer(event, 0, answer);
    const second = hold(live);
    await vi.advanceTimersByTimeAsync(300);
    expect(second.current()).toMatchObject({ ...shown, isLoading: false, error: null });
    expect(fake.sent(event)).toHaveLength(1);
  });
});

describe.each(NEWS)("$name let go of and held again within one tick", (news) => {
  /** Held, answered, let go of, and held again after `between`. */
  async function heldAgain(between: (fake: ReturnType<typeof fakeConnection>) => void) {
    const kind = HELD.find(({ name }) => name === news.name);
    if (kind === undefined) {
      throw new Error(`nothing holds ${news.name}`);
    }
    const fake = fakeConnection();
    const live = liveStoreOf(fake.connection);
    const first = kind.hold(live);
    await vi.advanceTimersByTimeAsync(0);
    fake.answer(kind.event, 0, kind.answer);
    await vi.advanceTimersByTimeAsync(300);
    first.release();
    between(fake);
    const second = kind.hold(live);
    await vi.advanceTimersByTimeAsync(300);
    expect(fake.sent(kind.event)).toHaveLength(1);
    return second.current();
  }

  it("shows what changed in between", async () => {
    const [event, frame] = news.change;
    expect(await heldAgain((fake) => fake.deliver(event, frame))).toMatchObject(news.changed);
  });

  it("is over when the server ended it in between", async () => {
    expect(await heldAgain((fake) => fake.deliver("qd:revoked", news.end))).toMatchObject({
      ...news.ended,
      error: { code: "FORBIDDEN" },
    });
  });
});

it("a row held again within one tick is asked for again, though another row's last holding ended", async () => {
  const fake = fakeConnection();
  const { entities } = liveStoreOf(fake.connection);
  const releases = ["m1", "m2"].map((id) => entities.subscribe("chatService", [id]));
  await vi.advanceTimersByTimeAsync(0);
  // No answer in time: both wait to be asked for again.
  fake.fail("qd:sub", 0);
  releases[0]?.();
  // Once M1 is closed, and before M2 is.
  setTimeout(() => entities.subscribe("chatService", ["m2"]), 0);
  releases[1]?.();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fake.sent("qd:sub")[1]?.frame).toMatchObject({ ids: ["m2"] });
});
