// When `refresh()` of what a script holds resolves (RFC 0003 section 11.5),
// over a socket the test drives: with the answer to a request sent after it,
// since one that was on its way already may have been read before what the
// script wants to see (a query's is in `queries.test.ts`), and at once when no
// connection is coming that could bring one. Against a real server it is in
// `test/client-core/query.test.ts`.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineContract } from "../../contract/defineContract";
import { fakeConnection } from "./__tests__/fakeSocket";
import { REFRESHED } from "./__tests__/holdings";
import { holdEntity } from "./holdEntity";
import { liveStoreOf } from "./liveStore";

const chat = defineContract("chatService", {
  entity: z.object({ id: z.string(), title: z.string() }),
  methods: {},
});

const answerOf = (rev: number, title: string) => ({
  ok: true,
  r: [{ ok: true, rev, d: { id: "c1", title } }],
});

/** Lets the promises settle that wait for nothing else. */
const settle = async (): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
};

describe("a row's refresh()", () => {
  it("resolves with the answer to its own request, not with one that was on its way", async () => {
    const fake = fakeConnection();
    const row = holdEntity(
      liveStoreOf(fake.connection),
      { contract: chat, id: "c1" },
      () => undefined,
    );
    await settle();
    let refreshed = 0;
    const count = (): void => {
      refreshed += 1;
    };
    void row.refresh().then(count);
    await settle();
    expect(fake.sent("qd:sub")).toHaveLength(2);
    fake.answer("qd:sub", 0, answerOf(1, "Before"));
    await settle();
    expect([row.current().data?.title, refreshed]).toEqual(["Before", 0]);
    void row.refresh().then(count);
    await settle();
    fake.answer("qd:sub", 1, answerOf(2, "After"));
    await settle();
    expect([row.current().data?.title, refreshed]).toEqual(["After", 1]);
    // The connection closes before the last one is answered: nothing is on its way any more.
    fake.close();
    await settle();
    expect([row.current().data?.title, refreshed]).toEqual(["After", 2]);
  });
});

describe.each(REFRESHED)("refresh() of $name", ({ hold, event, answer, shown }) => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Held and answered; `refresh` asks again, and says whether that has resolved. */
  async function setup() {
    const fake = fakeConnection();
    const held = hold(liveStoreOf(fake.connection));
    const pass = async (ms = 0): Promise<void> => {
      await vi.advanceTimersByTimeAsync(ms);
    };
    await pass();
    fake.answer(event, 0, answer);
    await pass(300);
    const refresh = (): (() => boolean) => {
      let resolved = false;
      void held.refresh().then(() => {
        resolved = true;
      });
      return () => resolved;
    };
    return { fake, held, pass, refresh };
  }

  it.each([
    ["the app closed it", "idle"],
    ["the server ended the session", "disconnected"],
    ["the server refused it for good", "refused"],
  ] as const)(
    "resolves when %s, for whoever waits and whoever asks then",
    async (_name, status) => {
      const { fake, held, pass, refresh } = await setup();
      const waiting = refresh();
      await pass();
      expect(waiting()).toBe(false);
      fake.disconnect();
      fake.setState({ status, reconnecting: false });
      await pass();
      expect(waiting()).toBe(true);
      const after = refresh();
      await pass();
      expect(after()).toBe(true);
      // What it had stays, as nobody took it away.
      expect(held.current()).toMatchObject(shown);
      held.release();
      await pass(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("waits for a lost connection that is coming back, and listens to it no longer than that", async () => {
    const { fake, pass, refresh } = await setup();
    const before = fake.subscribers();
    const waiting = refresh();
    await pass();
    fake.disconnect();
    fake.setState({ status: "connecting", reconnecting: true });
    const later = refresh();
    await pass(5000);
    expect([waiting(), later()]).toEqual([false, false]);
    fake.setState({ status: "connected", reconnecting: false });
    fake.reconnect();
    // A query asks for what was lost a second later, and once more for whoever asked since.
    for (const ms of [2000, 300]) {
      await pass(ms);
      for (const [at, { answered }] of fake.sent(event).entries()) {
        if (!answered) {
          fake.answer(event, at, answer);
        }
      }
    }
    await pass();
    expect([waiting(), later()]).toEqual([true, true]);
    expect(fake.subscribers()).toBe(before);
  });
});
