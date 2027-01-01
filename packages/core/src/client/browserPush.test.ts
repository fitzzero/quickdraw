// What the client does with a browser's own push messages, over a browser made up for the test.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuickdrawError } from "../protocol/errors";
import { QUICKDRAW_VERSION } from "../version";
import {
  afterEachBrowser,
  KEY_BYTES,
  pretendBrowser,
  PUBLIC_KEY,
  subscriptionInput,
} from "./__tests__/pretendedBrowser";
import {
  isPushBlocked,
  isPushOn,
  PushError,
  pushSupport,
  registerServiceWorker,
  switchPushOff,
  switchPushOn,
} from "./browserPush";

const API = "https://api.example.com:4000";

/** A server that notes what it is told, or refuses it. */
function pretendServer(did: string[], refusal?: Error) {
  const told: unknown[] = [];
  const answer = (method: string) => async (input: unknown) => {
    did.push(method);
    told.push(input);
    return refusal === undefined ? await Promise.resolve({}) : await Promise.reject(refusal);
  };
  return {
    told,
    subscribePush: answer("server: subscribe"),
    unsubscribePush: answer("server: unsubscribe"),
  };
}

/** The reason that a promise's `PushError` gives, with what caused it. */
async function failureOf(work: Promise<unknown>): Promise<{ reason: string; cause: unknown }> {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(PushError);
  const { reason, cause } = error as PushError;
  return { reason, cause };
}

afterEachBrowser();

describe("pushSupport", () => {
  it.each(["navigator", "Notification", "PushManager"] as const)(
    "is none of a browser without %s",
    (part) => {
      pretendBrowser(part);
      expect(pushSupport(PUBLIC_KEY)).toBe("no_browser_support");
    },
  );

  it("has nothing on a server", () => {
    expect(pushSupport(PUBLIC_KEY)).toBe("no_browser_support");
    expect(isPushBlocked()).toBe(false);
  });

  it("needs the server's key", () => {
    pretendBrowser();
    expect([undefined, "", PUBLIC_KEY].map(pushSupport)).toEqual([
      "not_set_up",
      "not_set_up",
      "supported",
    ]);
  });
});

describe("registerServiceWorker", () => {
  it("names the server and the version in the worker's address", async () => {
    const { did } = pretendBrowser();
    expect(await registerServiceWorker(API)).toBe(true);
    expect(did).toEqual([
      `register /sw.js?apiUrl=https%3A%2F%2Fapi.example.com%3A4000&v=${QUICKDRAW_VERSION} {"updateViaCache":"none"}`,
    ]);
  });

  it("takes an app's own file", async () => {
    const { did } = pretendBrowser();
    await registerServiceWorker(API, "/app/worker.js");
    expect(did[0]).toMatch(/^register \/app\/worker\.js\?apiUrl=/u);
  });

  it("says that it didn't work where a browser refuses, and where there is none", async () => {
    pretendBrowser().fails.register = new Error("no");
    expect(await registerServiceWorker(API)).toBe(false);
    pretendBrowser("navigator");
    expect(await registerServiceWorker(API)).toBe(false);
  });
});

describe("isPushOn", () => {
  it("asks the browser", async () => {
    const browser = pretendBrowser();
    expect(await isPushOn()).toBe(false);
    browser.visitedBefore();
    expect(await isPushOn()).toBe(true);
  });

  it("says no where there is no service worker", async () => {
    pretendBrowser("navigator");
    expect(await isPushOn()).toBe(false);
  });

  it("rejects when the browser can't say", async () => {
    const no = new Error("no");
    pretendBrowser().fails.look = no;
    expect(await failureOf(isPushOn())).toEqual({ reason: "browser_failed", cause: no });
  });
});

describe("switchPushOn", () => {
  it("asks, gets an address and tells the server only what it needs", async () => {
    const browser = pretendBrowser();
    const server = pretendServer(browser.did);
    await switchPushOn(PUBLIC_KEY, server);
    expect(browser.did).toEqual(["ask", "subscribe", "server: subscribe"]);
    expect(server.told).toEqual([subscriptionInput(1)]);
    const { userVisibleOnly, applicationServerKey } = browser.subscribedWith ?? {};
    expect(userVisibleOnly).toBe(true);
    expect([...(applicationServerKey as Uint8Array)]).toEqual(KEY_BYTES);
    expect(await isPushOn()).toBe(true);
  });

  it("asks before it waits for anything: some browsers only ask somebody who has just clicked", () => {
    const { did } = pretendBrowser();
    void switchPushOn(PUBLIC_KEY, pretendServer(did));
    expect(did).toEqual(["ask"]);
  });

  it.each(["denied", "default"] as const)("gives up when the answer is %s", async (answer) => {
    const browser = pretendBrowser();
    browser.answer = answer;
    expect(await failureOf(switchPushOn(PUBLIC_KEY, pretendServer(browser.did)))).toEqual({
      reason: "not_allowed",
      cause: undefined,
    });
    expect(browser.did).toEqual(["ask"]);
    expect(isPushBlocked()).toBe(answer === "denied");
  });

  it.each(["ask", "subscribe"] as const)("says what the browser failed at: %s", async (step) => {
    const browser = pretendBrowser();
    const no = new DOMException("no", "AbortError");
    browser.fails[step] = no;
    const server = pretendServer(browser.did);
    expect(await failureOf(switchPushOn(PUBLIC_KEY, server))).toEqual({
      reason: "browser_failed",
      cause: no,
    });
    expect(server.told).toEqual([]);
  });

  it("gives the address back when the server refuses it, and rejects with what the server said", async () => {
    const browser = pretendBrowser();
    const refusal = new QuickdrawError("VALIDATION", "no");
    await expect(switchPushOn(PUBLIC_KEY, pretendServer(browser.did, refusal))).rejects.toBe(
      refusal,
    );
    expect(browser.did).toEqual(["ask", "subscribe", "server: subscribe", "unsubscribe"]);
    expect(await isPushOn()).toBe(false);
  });

  it("rejects with what the server said, too, when the browser doesn't take the address back", async () => {
    const browser = pretendBrowser();
    browser.fails.unsubscribe = new Error("no");
    const refusal = new QuickdrawError("UNAUTHENTICATED", "no");
    await expect(switchPushOn(PUBLIC_KEY, pretendServer(browser.did, refusal))).rejects.toBe(
      refusal,
    );
  });

  it("does nothing where there can be none", async () => {
    const browser = pretendBrowser();
    const server = pretendServer(browser.did);
    expect(await failureOf(switchPushOn("", server))).toMatchObject({ reason: "not_set_up" });
    pretendBrowser("PushManager");
    expect(await failureOf(switchPushOn(PUBLIC_KEY, server))).toMatchObject({
      reason: "no_browser_support",
    });
    expect(browser.did).toEqual([]);
  });

  describe("with a worker that doesn't get ready", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      expect(vi.getTimerCount()).toBe(0);
      vi.useRealTimers();
    });

    it("gives up after 10 seconds", async () => {
      const browser = pretendBrowser();
      await registerServiceWorker(API);
      browser.isStuck = true;
      const failure = failureOf(switchPushOn(PUBLIC_KEY, pretendServer(browser.did)));
      let isOver = false;
      void failure.then(() => {
        isOver = true;
      });
      await vi.advanceTimersByTimeAsync(9999);
      expect(isOver).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await failure).toMatchObject({
        reason: "browser_failed",
        cause: { message: "The service worker didn't get ready" },
      });
    });

    it("says at once that it couldn't be registered", async () => {
      const browser = pretendBrowser();
      const no = new Error("404");
      browser.fails.register = no;
      browser.isStuck = true;
      void registerServiceWorker(API);
      expect(await failureOf(switchPushOn(PUBLIC_KEY, pretendServer(browser.did)))).toEqual({
        reason: "browser_failed",
        cause: no,
      });
    });
  });
});

describe("switchPushOff", () => {
  it("tells the server first, and then the browser", async () => {
    const browser = pretendBrowser();
    browser.visitedBefore();
    const server = pretendServer(browser.did);
    await switchPushOff(server);
    expect(browser.did).toEqual(["look", "server: unsubscribe", "unsubscribe"]);
    expect(server.told).toEqual([{ endpoint: subscriptionInput(1).endpoint }]);
    expect(await isPushOn()).toBe(false);
  });

  it("leaves them on when the server refuses", async () => {
    const browser = pretendBrowser();
    browser.visitedBefore();
    const refusal = new QuickdrawError("UNAUTHENTICATED", "no");
    await expect(switchPushOff(pretendServer(browser.did, refusal))).rejects.toBe(refusal);
    expect(await isPushOn()).toBe(true);
  });

  it("has nothing to do where they're off", async () => {
    const browser = pretendBrowser();
    const server = pretendServer(browser.did);
    await switchPushOff(server);
    expect(server.told).toEqual([]);
  });

  it("says that the browser failed", async () => {
    const browser = pretendBrowser();
    browser.visitedBefore();
    const no = new Error("no");
    browser.fails.unsubscribe = no;
    expect(await failureOf(switchPushOff(pretendServer(browser.did)))).toEqual({
      reason: "browser_failed",
      cause: no,
    });
  });
});
