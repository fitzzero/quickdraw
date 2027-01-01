// Notifications from the switch on a page to the table and back, without React: a real server with the push kit, and a browser
// made up for the test. What the browser may say and do is `src/client/browserPush.test.ts`'s, what the switch shows
// `src/client/pushOf.test.ts`'s, and what the server sends `src/server/kits/push/push.test.ts`'s.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  afterEachBrowser,
  pretendBrowser,
  PUBLIC_KEY,
  subscriptionInput,
} from "../../src/client/__tests__/pretendedBrowser";
import * as core from "../../src/client/core";
import { qd } from "../../src/server/emit/__tests__/live";
import { push } from "../../src/server/index";
import { e2eApp } from "../fixtures/app";
import { pushContract as wholeContract } from "../fixtures/contracts";
import { pushContract } from "../fixtures/forPages";
import { liveStores } from "./live";

const e2e = e2eApp();
const lives = liveStores();
const stops: (() => void)[] = [];

afterEachBrowser();
afterEach(() => {
  for (const stop of stops.splice(0)) {
    stop();
  }
});

/** A server with the push service, and the switch on the page of whoever it's asked for. */
async function start() {
  const sent: { endpoint: string; title: string }[] = [];
  const service = qd.defineService(
    wholeContract,
    push.service(wholeContract, {
      transport: async ({ endpoint }, payload) => {
        const { title } = JSON.parse(payload) as { title: string };
        sent.push({ endpoint, title });
        await Promise.resolve();
      },
    }),
  );
  const { app } = await e2e.start({ services: [service] });
  return {
    sent,
    /** The addresses that are stored, with whose they are. */
    stored: async () => {
      const rows = await e2e.prisma().pushSubscription.findMany();
      return rows.map(({ userId, endpoint }) => [userId, endpoint]);
    },
    page: async (userId: string, options: Partial<core.PushOptions> = {}) => {
      // As quickdraw's own sign-in says it: the push kit is for people, and for no agent of theirs
      const auth = { principal: { userId, kind: "user" } };
      const { connection } = lives.as(app, userId, { auth });
      const bell = core.pushOf(connection, { contract: pushContract, key: PUBLIC_KEY, ...options });
      stops.push(bell.subscribe(() => undefined));
      await vi.waitFor(() => {
        expect(bell.current().isReady).toBe(true);
      });
      return { bell, connection };
    },
  };
}

describe("pushOf over a server", () => {
  it("stores the browser, sends it a test, and has the server forget it", async () => {
    const browser = pretendBrowser();
    const { sent, stored, page } = await start();
    const { bo } = e2e.board();
    const onTest = vi.fn();
    const { bell, connection } = await page(bo, { onTest });
    expect(browser.did[0]).toContain(`?apiUrl=${encodeURIComponent(connection.url)}&`);
    expect(await bell.turn()).toBeUndefined();
    const { endpoint } = subscriptionInput(1);
    expect(await stored()).toEqual([[bo, endpoint]]);
    // A page is open, and the test comes all the same
    bell.current().sendTest?.();
    await vi.waitFor(() => {
      expect(onTest).toHaveBeenCalledExactlyOnceWith(1, "Test notification sent.");
    });
    expect(sent).toEqual([{ endpoint, title: "Test notification" }]);
    expect(await bell.turn()).toBeUndefined();
    expect(await stored()).toEqual([]);
    expect(bell.current()).toMatchObject({ isOn: false, wrong: undefined });
  });

  it("gives the browser to whoever is signed in there next, and has a lost one stored again", async () => {
    pretendBrowser();
    const { stored, page } = await start();
    const { ada, bo } = e2e.board();
    const { endpoint } = subscriptionInput(1);
    const first = await page(bo);
    await first.bell.turn();
    expect(await stored()).toEqual([[bo, endpoint]]);
    first.connection.close();
    const next = await page(ada);
    expect(next.bell.current().isOn).toBe(true);
    await vi.waitFor(async () => {
      expect(await stored()).toEqual([[ada, endpoint]]);
    });
    await e2e.prisma().pushSubscription.deleteMany();
    await page(ada);
    await vi.waitFor(async () => {
      expect(await stored()).toEqual([[ada, endpoint]]);
    });
  });

  it("says what the server refused, and leaves nothing switched on", async () => {
    const browser = pretendBrowser();
    const { stored, page } = await start();
    const { bell } = await page(e2e.board().bo);
    browser.visitedBefore();
    vi.spyOn(browser.subscription ?? { toJSON: () => ({}) }, "toJSON").mockReturnValue({
      ...subscriptionInput(1),
      endpoint: "https://push.example.com/1",
    });
    expect(await bell.turn()).toBe(
      "Notifications not switched on: This server doesn't know your browser's push service.",
    );
    expect(bell.current()).toMatchObject({ isOn: false, isBusy: false });
    expect(browser.subscription).toBeNull();
    expect(await stored()).toEqual([]);
  });
});
