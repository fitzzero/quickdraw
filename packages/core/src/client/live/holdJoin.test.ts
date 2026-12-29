// What a script's join waits for (RFC 0003 section 12.5), over a socket the
// test drives, with fake timers: it is tried again once a `RATE_LIMITED`
// ends, but not on a connection that is gone, and always with the input it
// was held with. What it shows of a real server is in
// `test/client-core/rooms.test.ts`.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineContract } from "../../contract/defineContract";
import { mutation } from "../../contract/methods";
import { fakeConnection, fakeHello } from "./__tests__/fakeSocket";
import { holdJoin } from "./holdJoin";
import { liveStoreOf } from "./liveStore";

const lobby = defineContract("lobbyService", {
  methods: {
    enter: mutation({
      input: z.object({ room: z.string(), tags: z.array(z.string()) }),
      output: z.boolean(),
    }),
  },
});

const LIMITED = {
  ok: false,
  e: { code: "RATE_LIMITED", message: "Too many", data: { retryAfterMs: 5000 } },
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** A join on its way. */
async function setup() {
  const fake = fakeConnection();
  const input = { room: "r1", tags: ["blue"] };
  const joined = holdJoin(
    liveStoreOf(fake.connection),
    { contract: lobby, method: "enter", input },
    () => undefined,
  );
  await vi.advanceTimersByTimeAsync(0);
  return { fake, input, joined, sent: () => fake.sent("qd:call").map(({ frame }) => frame.i) };
}

type Join = Awaited<ReturnType<typeof setup>>;

describe("a held join", () => {
  it("is tried again once a RATE_LIMITED ends", async () => {
    const { fake, joined, sent } = await setup();
    fake.answer("qd:call", 0, LIMITED);
    await vi.advanceTimersByTimeAsync(4999);
    expect(sent()).toHaveLength(1);
    expect(joined.current()).toMatchObject({ status: "error", error: { code: "RATE_LIMITED" } });
    await vi.advanceTimersByTimeAsync(1);
    expect(sent()).toHaveLength(2);
    fake.answer("qd:call", 1, { ok: true, d: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(joined.current()).toMatchObject({ status: "joined", data: true });
  });

  it.each([
    ["the connection closes", ({ fake }: Join) => fake.close()],
    ["it is let go of", ({ joined }: Join) => joined.release()],
  ])("waits for that no longer when %s, and leaves no timer", async (_name, end) => {
    const held = await setup();
    held.fake.answer("qd:call", 0, LIMITED);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    end(held);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(held.sent()).toHaveLength(1);
  });

  it("joins again with the input it was held with, whatever the app does with that object after", async () => {
    const { fake, input, sent } = await setup();
    fake.answer("qd:call", 0, { ok: true, d: true });
    input.room = "r2";
    input.tags.push("red");
    // The next connection's hello.
    fake.setState({ hello: fakeHello() });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent()).toEqual([
      { room: "r1", tags: ["blue"] },
      { room: "r1", tags: ["blue"] },
    ]);
  });
});
