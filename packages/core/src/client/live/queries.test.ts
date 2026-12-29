// When a script's held query is asked (RFC 0003 sections 11.3 and 11.5),
// over a socket the test drives, with fake timers: once more after an
// `INTERNAL`, once a backoff ends, once for a burst of changes, after a lost
// connection at a random time, and never again once the connection closed or
// nobody holds it, which leaves no timer. What it shows of a real server's
// answers is in `test/client-core/query.test.ts`.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineContract } from "../../contract/defineContract";
import { query } from "../../contract/methods";
import { fakeConnection, fakeHello } from "./__tests__/fakeSocket";
import { holdQuery } from "./holdQuery";
import { liveStoreOf } from "./liveStore";

const scores = defineContract("scoreService", {
  methods: {
    top: query({
      input: z.object({ of: z.number(), teams: z.array(z.string()).optional() }),
      output: z.number(),
      watch: { service: ["score"] },
    }),
  },
});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup() {
  const fake = fakeConnection();
  const live = liveStoreOf(fake.connection);
  const hold = () =>
    holdQuery(live, { contract: scores, method: "top", input: { of: 3 } }, () => undefined);
  const asked = (): number => fake.sent("qd:call").length;
  return {
    fake,
    live,
    hold,
    asked,
    /** Lets `ms` pass, and what has settled run. */
    pass: async (ms = 0): Promise<void> => {
      await vi.advanceTimersByTimeAsync(ms);
    },
    /** Answers the last question. */
    answer(d: number): void {
      fake.answer("qd:call", asked() - 1, { ok: true, d });
    },
    /** Refuses the last question. */
    refuse(code: string): void {
      fake.answer("qd:call", asked() - 1, { ok: false, e: { code, message: code } });
    },
  };
}

describe("a held query is asked", () => {
  it("once more, a second after an INTERNAL, and then shows it", async () => {
    const { hold, asked, pass, refuse, answer } = setup();
    const top = hold();
    await pass();
    refuse("INTERNAL");
    await pass(999);
    expect(asked()).toBe(1);
    expect(top.current()).toMatchObject({ isLoading: true, error: null });
    await pass(1);
    expect(asked()).toBe(2);
    refuse("INTERNAL");
    await pass(5000);
    expect(asked()).toBe(2);
    expect(top.current()).toMatchObject({ isLoading: false, error: { code: "INTERNAL" } });
    // Somebody presses "Try again".
    const refreshed = top.refresh();
    await pass();
    expect(top.current()).toMatchObject({ isLoading: true, error: null });
    answer(7);
    await refreshed;
    expect(top.current()).toEqual({ data: 7, isLoading: false, error: null });
  });

  it("with the input it was held with, whatever the app does with that object after", async () => {
    const { fake, live, asked, pass, answer } = setup();
    // One object that is changed for each frame, as an app that draws on a canvas does.
    const input = { of: 3, teams: ["red"] };
    holdQuery(live, { contract: scores, method: "top", input }, () => undefined);
    await pass();
    answer(1);
    await pass(300);
    input.of = 5;
    input.teams.push("blue");
    fake.change();
    await pass();
    expect(asked()).toBe(2);
    expect(fake.sent("qd:call")[1]?.frame.i).toEqual({ of: 3, teams: ["red"] });
  });

  it("not for a second one that holds it, which shows the last answer, however old, until its refresh()", async () => {
    const { hold, asked, pass, answer } = setup();
    hold();
    await pass();
    answer(1);
    await pass(3_600_000);
    const second = hold();
    expect(second.current()).toEqual({ data: 1, isLoading: false, error: null });
    await pass(5000);
    expect(asked()).toBe(1);
    const refreshed = second.refresh();
    await pass();
    expect(asked()).toBe(2);
    answer(2);
    await refreshed;
    expect(second.current().data).toBe(2);
  });

  it("only once the server tells it of changes, and again when it began to after that", async () => {
    const { fake, hold, asked, pass, answer } = setup();
    const joined = fake.holdJoins();
    hold();
    await pass(1000);
    // A change between an answer and the join would be told to nobody.
    expect(asked()).toBe(0);
    joined();
    await pass();
    expect(asked()).toBe(1);
    answer(1);
    await pass(300);
    // As when it was asked at a new socket's hello, before the topic was joined there.
    fake.joinLate();
    await pass();
    expect(asked()).toBe(2);
  });

  it("again once the backoff ends that a RATE_LIMITED began", async () => {
    const { fake, hold, asked, pass, refuse, answer } = setup();
    const top = hold();
    await pass();
    answer(1);
    await pass(300);
    fake.change();
    await pass();
    refuse("RATE_LIMITED");
    fake.setState({ backoff: { query: Date.now() + 5000 } });
    await pass();
    // The last answer stays beside it.
    expect(top.current()).toMatchObject({ data: 1, error: { code: "RATE_LIMITED" } });
    await pass(5000);
    expect(asked()).toBe(2);
    fake.setState({ backoff: {} });
    await pass();
    expect(asked()).toBe(3);
    answer(2);
    await pass(300);
    expect(top.current()).toEqual({ data: 2, isLoading: false, error: null });
    // Somebody else's backoff holds back a change just the same.
    fake.setState({ backoff: { query: Date.now() + 5000 } });
    fake.change();
    await pass(300);
    expect(asked()).toBe(3);
    fake.setState({ backoff: {} });
    await pass();
    expect(asked()).toBe(4);
  });

  it("once for a burst of changes, and once more for those that came while it was", async () => {
    const { fake, hold, asked, pass, answer } = setup();
    hold();
    await pass();
    answer(1);
    await pass();
    fake.change();
    fake.change();
    // Within 250 ms of the last question they wait for its window to end.
    await pass(249);
    expect(asked()).toBe(1);
    await pass(1);
    expect(asked()).toBe(2);
    fake.change();
    fake.change();
    await pass(1000);
    expect(asked()).toBe(2);
    answer(2);
    await pass();
    expect(asked()).toBe(3);
    answer(3);
    await pass(1000);
    expect(asked()).toBe(3);
  });

  it("once more for a refresh() while it was, which resolves by that answer alone", async () => {
    const { hold, asked, pass, answer } = setup();
    const top = hold();
    await pass();
    let refreshed = false;
    void top.refresh().then(() => {
      refreshed = true;
    });
    answer(1);
    await pass(249);
    // That one may have been counted before what the script wants to see.
    expect([asked(), refreshed]).toEqual([1, false]);
    await pass(1);
    expect(asked()).toBe(2);
    answer(2);
    await pass();
    expect(refreshed).toBe(true);
    expect(top.current().data).toBe(2);
  });

  it("after a lost connection, within 2 s at random, unless it was answered since", async () => {
    const { fake, hold, asked, pass, answer } = setup();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    hold();
    await pass();
    answer(1);
    await pass(300);
    fake.disconnect();
    fake.setState({ status: "connecting", reconnecting: true });
    await pass(3000);
    fake.setState({ status: "connected", reconnecting: false });
    fake.reconnect();
    await pass(999);
    expect(asked()).toBe(1);
    await pass(1);
    expect(asked()).toBe(2);
    answer(2);
    await pass(300);
    fake.reconnect();
    fake.change();
    await pass(10);
    answer(3);
    await pass(5000);
    // The change asked, and what waited since the reconnect did not ask again.
    expect(asked()).toBe(3);
    fake.reconnect();
    fake.change();
    await pass(1500);
    answer(4);
    await pass(5000);
    // Nor when that question was still on its way.
    expect(asked()).toBe(4);
  });

  it("no more once the connection closed, whatever it waited for, and anew when it opens again", async () => {
    const { fake, hold, asked, pass, refuse, answer } = setup();
    const top = hold();
    await pass();
    // It waits to be asked once more, and the script for its answer.
    refuse("INTERNAL");
    await pass();
    const refreshed = top.refresh();
    fake.reconnect();
    fake.close();
    expect(vi.getTimerCount()).toBe(0);
    await refreshed;
    await pass(5000);
    expect(asked()).toBe(1);
    // That it was given up is no answer.
    expect(top.current()).toEqual({ data: undefined, isLoading: true, error: null });
    fake.reconnect();
    fake.setState({ status: "connected" });
    await pass();
    expect(asked()).toBe(2);
    answer(4);
    await pass();
    expect(top.current().data).toBe(4);
  });

  it("no more a tick after the last one lets go of it, and still if another holds it by then", async () => {
    const { fake, hold, asked, pass } = setup();
    const first = hold();
    await pass();
    first.release();
    const second = hold();
    await pass(10);
    // The same question, still on its way.
    expect(asked()).toBe(1);
    expect(fake.watched()).toEqual(["service score"]);
    second.release();
    await pass();
    expect(fake.sent("qd:cancel")).toHaveLength(1);
    expect(fake.watched()).toEqual([]);
    await pass(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("no more after a reconnect once it is let go of, and leaves no timer for that", async () => {
    const { fake, hold, asked, pass, answer } = setup();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const top = hold();
    await pass();
    answer(1);
    await pass(300);
    fake.reconnect();
    top.release();
    await pass(1);
    expect(vi.getTimerCount()).toBe(0);
    await pass(5000);
    expect(asked()).toBe(1);
  });

  it("anew for another user, who is shown nothing of a query let go of the moment before", async () => {
    const { fake, hold, asked, pass, answer } = setup();
    const first = hold();
    await pass();
    answer(1);
    await pass();
    expect(first.current().data).toBe(1);
    // All in one tick, before the store forgets the query.
    first.release();
    fake.setState({ hello: fakeHello("u2") });
    const second = hold();
    expect(second.current()).toEqual({ data: undefined, isLoading: true, error: null });
    await pass(300);
    expect(asked()).toBe(2);
    answer(2);
    await pass();
    expect(second.current().data).toBe(2);
  });
});
