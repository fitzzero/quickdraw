// What is let go of and held again within one tick, with another user's
// hello, or a new socket, in between (RFC 0003 sections 6, 8.1 and 11.5). A
// store keeps a record for a tick after its last holding ended, for a
// remount; the user who comes then is shown nothing of the last one's, and
// is asked for everything anew.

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
