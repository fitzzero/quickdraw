// The switch for notifications, over a browser made up for the test and a server that answers as the test says. Over a real
// server: `test/client-core/push.test.ts`. For React: `usePush.test.tsx`.

import { afterEach, describe, expect, it, vi } from "vitest";
import { defineContract, push } from "../index";
import { QuickdrawError } from "../protocol/errors";
import {
  afterEachBrowser,
  pretendBrowser,
  PUBLIC_KEY,
  subscriptionInput,
  type PretendedBrowser,
} from "./__tests__/pretendedBrowser";
import { PushError, type PushReason } from "./browserPush";
import type { QuickdrawConnection } from "./connection";
import {
  createPushSwitch,
  pushOf,
  whyOfPush,
  type PushAttempt,
  type PushCalls,
  type PushOptions,
  type PushSnapshot,
} from "./pushOf";

const SPENT = new QuickdrawError("UNAUTHENTICATED", "Sign in first");
const UNSUPPORTED = "This browser can't show notifications. Try another one.";
const BLOCKED = "This browser blocks notifications from here. Allow them in its settings.";

const stops: (() => void)[] = [];

afterEachBrowser();
afterEach(() => {
  for (const stop of stops.splice(0)) {
    stop();
  }
});

/** A switch in `browser`, what its server heard, and what a page heard of it. */
function switchIn(
  _browser: PretendedBrowser,
  { calls, ...options }: Partial<PushOptions> & { calls?: Partial<PushCalls> } = {},
) {
  const server = {
    subscribePush: vi.fn(async (_input: unknown) => await Promise.resolve({})),
    unsubscribePush: vi.fn(async (_input: unknown) => await Promise.resolve({})),
    sendTestPush: vi.fn(async () => await Promise.resolve({ sent: 1 })),
  };
  const given = { key: PUBLIC_KEY, apiUrl: "https://api.example.com", ...options };
  const bell = createPushSwitch({ ...server, ...calls }, () => given);
  const heard: PushSnapshot[] = [];
  return {
    bell,
    server,
    heard,
    /** Listens, and waits for what the browser says first. */
    async listen() {
      const stop = bell.subscribe((now) => heard.push(now));
      stops.push(stop);
      await vi.waitFor(() => {
        expect(bell.current().isReady).toBe(true);
      });
      return stop;
    },
  };
}

/** Presses the switch, as a page does, and waits until that is over. */
async function press(bell: ReturnType<typeof createPushSwitch>, on: boolean): Promise<void> {
  const { onToggle } = bell.current().toggle;
  expect(onToggle).not.toBeNull();
  onToggle?.(on);
  await vi.waitFor(() => {
    expect(bell.current().isBusy).toBe(false);
  });
}

describe("before somebody listens", () => {
  it("leaves the browser alone", async () => {
    const browser = pretendBrowser();
    browser.visitedBefore();
    const { bell } = switchIn(browser);
    expect(bell.current()).toEqual({
      support: "supported",
      isReady: false,
      isBlocked: false,
      isOn: false,
      isBusy: false,
      isTesting: false,
      toggle: { on: false, onToggle: expect.any(Function) as unknown },
      sendTest: null,
      whyUnavailable: undefined,
      error: undefined,
      wrong: undefined,
    });
    await Promise.resolve();
    expect(browser.did).toEqual([]);
  });

  it("is the same object until something changes, and nobody can change it", async () => {
    const { bell, listen } = switchIn(pretendBrowser());
    const first = bell.current();
    expect(bell.current()).toBe(first);
    expect([first, first.toggle].every(Object.isFrozen)).toBe(true);
    await listen();
    expect(bell.current()).not.toBe(first);
    expect(bell.current()).toBe(bell.current());
  });
});

describe("with the first listener", () => {
  it("registers the app's worker, and asks the browser whether they're on", async () => {
    const browser = pretendBrowser();
    browser.visitedBefore();
    const { bell, heard, listen } = switchIn(browser, { workerUrl: "/worker.js" });
    await listen();
    expect(browser.did).toEqual([
      expect.stringMatching(/^register \/worker\.js\?apiUrl=https%3A%2F%2Fapi\.example\.com&v=/u),
      "look",
    ]);
    expect(heard).toEqual([bell.current()]);
    expect(bell.current()).toMatchObject({ isReady: true, isOn: true, toggle: { on: true } });
    expect(bell.current().sendTest).not.toBeNull();
  });

  it("asks only once, however many listen", async () => {
    const browser = pretendBrowser();
    const { listen } = switchIn(browser);
    await Promise.all([listen(), listen()]);
    expect(browser.did).toHaveLength(2);
  });

  it("says that they're off when the browser can't say", async () => {
    const browser = pretendBrowser();
    browser.visitedBefore();
    browser.fails.look = new Error("no");
    const { bell, listen } = switchIn(browser);
    await listen();
    expect(bell.current()).toMatchObject({ isOn: false, wrong: undefined });
  });

  it("asks again when somebody listens again", async () => {
    const browser = pretendBrowser();
    const { bell, heard, listen } = switchIn(browser);
    const stop = await listen();
    stop();
    stop();
    browser.visitedBefore();
    await listen();
    await vi.waitFor(() => {
      expect(bell.current().isOn).toBe(true);
    });
    expect(heard).toHaveLength(2);
  });
});

describe("a browser that has them on already", () => {
  it("is told to the server again as a page opens with the switch: it may have lost it", async () => {
    const browser = pretendBrowser();
    browser.visitedBefore();
    const { bell, server, listen } = switchIn(browser);
    await listen();
    expect(server.subscribePush).toHaveBeenCalledExactlyOnceWith(subscriptionInput(1));
    expect(bell.current()).toMatchObject({ isOn: true, isBusy: false });
    await bell.turn();
    await bell.turn();
    expect(server.subscribePush).toHaveBeenCalledTimes(2);
  });

  it("isn't, when somebody has pressed the switch by then", async () => {
    const browser = pretendBrowser();
    browser.visitedBefore();
    const { bell, server } = switchIn(browser);
    stops.push(bell.subscribe(() => undefined));
    await bell.turn();
    expect(bell.current()).toMatchObject({ isReady: true, isOn: true });
    // Once, by the press: they seemed to be off
    expect(server.subscribePush).toHaveBeenCalledOnce();
  });

  it.each<[string, PushCalls["subscribePush"]]>([
    ["refuses", async () => await Promise.reject(SPENT)],
    [
      "can't be asked",
      () => {
        throw new TypeError("no");
      },
    ],
  ])("says nothing when the server %s: nobody asked for it", async (_what, subscribePush) => {
    const browser = pretendBrowser();
    browser.visitedBefore();
    const onError = vi.fn();
    const { bell, listen } = switchIn(browser, { calls: { subscribePush }, onError });
    await listen();
    await new Promise(setImmediate);
    expect(bell.current()).toMatchObject({ isOn: true, wrong: undefined });
    expect(onError).not.toHaveBeenCalled();
    expect(browser.subscription).not.toBeNull();
  });
});

describe("where there can be none", () => {
  const nothing = {
    isReady: true,
    isOn: false,
    sendTest: null,
    toggle: { on: false, onToggle: null },
  };

  it("says so, and leaves the browser alone", async () => {
    const browser = pretendBrowser("PushManager");
    const { bell, heard, listen } = switchIn(browser);
    await listen();
    expect(bell.current()).toMatchObject({
      ...nothing,
      support: "no_browser_support",
      whyUnavailable: UNSUPPORTED,
      wrong: UNSUPPORTED,
    });
    expect(await bell.turn()).toBe(UNSUPPORTED);
    expect(browser.did).toEqual([]);
    expect(heard).toEqual([]);
  });

  it("tells somebody with an iPhone or iPad to put the app on their home screen", () => {
    Object.defineProperty(globalThis.navigator, "standalone", { configurable: true, value: false });
    const { bell } = switchIn(pretendBrowser("Notification"));
    expect(bell.current().wrong).toBe(
      "Put this app on your home screen first. Notifications only work from there.",
    );
  });

  it.each([undefined, ""])("says that the app was built without a key: %j", async (key) => {
    const browser = pretendBrowser();
    const { bell, listen } = switchIn(browser, { key });
    await listen();
    expect(bell.current()).toMatchObject({
      ...nothing,
      support: "not_set_up",
      whyUnavailable: "Notifications aren't set up here.",
    });
    expect(browser.did).toEqual([]);
  });

  it("says that somebody has blocked them, until they allow them again", async () => {
    const browser = pretendBrowser();
    browser.visitedBefore();
    browser.permission = "denied";
    const { bell, listen } = switchIn(browser);
    await listen();
    expect(bell.current()).toMatchObject({
      ...nothing,
      support: "supported",
      isBlocked: true,
      wrong: BLOCKED,
    });
    browser.permission = "granted";
    expect(bell.current()).toMatchObject({ isBlocked: false, isOn: true, wrong: undefined });
  });
});

describe("a press on the switch", () => {
  it("switches them on, and off again", async () => {
    const browser = pretendBrowser();
    const { bell, server, heard, listen } = switchIn(browser);
    await listen();
    await press(bell, true);
    expect(server.subscribePush).toHaveBeenCalledWith(subscriptionInput(1));
    expect(bell.current()).toMatchObject({ isOn: true, toggle: { on: true }, wrong: undefined });
    await press(bell, false);
    expect(server.unsubscribePush).toHaveBeenCalledWith({
      endpoint: subscriptionInput(1).endpoint,
    });
    expect(bell.current()).toMatchObject({ isOn: false, toggle: { on: false }, sendTest: null });
    expect(
      heard.map(({ isOn, isBusy }) => `${isOn ? "on" : "off"}${isBusy ? ", busy" : ""}`),
    ).toEqual(["off", "off, busy", "on", "on, busy", "off"]);
  });

  it("can't be moved while that is under way, and a second press waits for the same", async () => {
    const browser = pretendBrowser();
    const { bell, server, listen } = switchIn(browser);
    await listen();
    const first = bell.turn();
    expect(bell.current()).toMatchObject({ isBusy: true, toggle: { on: false, onToggle: null } });
    expect(await Promise.all([first, bell.turn()])).toEqual([undefined, undefined]);
    expect(server.subscribePush).toHaveBeenCalledOnce();
    expect(bell.current().isOn).toBe(true);
  });

  it("does nothing when they're that way already", async () => {
    const browser = pretendBrowser();
    browser.visitedBefore();
    const { bell, listen } = switchIn(browser);
    await listen();
    browser.did.length = 0;
    bell.current().toggle.onToggle?.(true);
    expect(bell.current().isBusy).toBe(false);
    expect(browser.did).toEqual([]);
  });

  it("works before somebody listens, too", async () => {
    const { bell } = switchIn(pretendBrowser());
    expect(await bell.turn()).toBeUndefined();
    expect(bell.current()).toMatchObject({ isReady: true, isOn: true });
  });

  it("isn't undone by what the browser said before it", async () => {
    const browser = pretendBrowser();
    const { bell } = switchIn(browser);
    let say = (_isOn: null): void => undefined;
    const late = new Promise<null>((resolve) => {
      say = resolve;
    });
    vi.spyOn(globalThis.navigator.serviceWorker, "getRegistration").mockReturnValueOnce(
      late as Promise<never>,
    );
    stops.push(bell.subscribe(() => undefined));
    await bell.turn();
    say(null);
    await new Promise(setImmediate);
    expect(bell.current()).toMatchObject({ isReady: true, isOn: true });
  });

  it("shows on each other switch of the page that somebody listens to", async () => {
    const browser = pretendBrowser();
    const account = switchIn(browser);
    const banner = switchIn(browser);
    const gone = switchIn(browser);
    await account.listen();
    await banner.listen();
    // One of two that listen has gone
    (await banner.listen())();
    (await gone.listen())();
    await press(account.bell, true);
    await vi.waitFor(() => {
      expect(banner.bell.current().isOn).toBe(true);
    });
    expect(gone.bell.current().isOn).toBe(false);
    browser.answer = "denied";
    browser.permission = "denied";
    expect(banner.bell.current().isBlocked).toBe(true);
  });
});

describe("what goes wrong", () => {
  it("says that somebody didn't allow them, and that they're blocked from then on", async () => {
    const browser = pretendBrowser();
    browser.answer = "denied";
    const onError = vi.fn();
    const { bell, server, listen } = switchIn(browser, { onError });
    await listen();
    const said = "Notifications not switched on: You didn't allow them in your browser.";
    expect(await bell.turn()).toBe(said);
    expect(bell.current()).toMatchObject({
      isBlocked: true,
      isOn: false,
      toggle: { onToggle: null },
      error: said,
      whyUnavailable: BLOCKED,
      wrong: said,
    });
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(PushError), said);
    expect(server.subscribePush).not.toHaveBeenCalled();
  });

  it("stays off when the server refuses, and gives the browser's address back", async () => {
    const browser = pretendBrowser();
    const { bell, listen } = switchIn(browser, {
      calls: { subscribePush: async () => await Promise.reject(SPENT) },
    });
    await listen();
    const said = await bell.turn();
    expect(said).toMatch(/^Notifications not switched on: \S/u);
    expect(bell.current()).toMatchObject({ isOn: false, isBusy: false, error: said });
    expect(browser.subscription).toBeNull();
  });

  it("stays on when the server refuses to forget the browser, and forgets what went wrong with the next press", async () => {
    const browser = pretendBrowser();
    browser.visitedBefore();
    const unsubscribePush = vi
      .fn<PushCalls["unsubscribePush"]>()
      .mockRejectedValueOnce(SPENT)
      .mockResolvedValue({});
    const { bell, listen } = switchIn(browser, { calls: { unsubscribePush } });
    await listen();
    const said = await bell.turn();
    expect(said).toMatch(/^Notifications not switched off: \S/u);
    expect(bell.current()).toMatchObject({ isOn: true, error: said, wrong: said });
    expect(browser.subscription).not.toBeNull();
    const again = bell.turn();
    expect(bell.current()).toMatchObject({ isBusy: true, error: undefined });
    await again;
    expect(bell.current().isOn).toBe(false);
  });

  it("says it in an app's own words", async () => {
    const browser = pretendBrowser();
    browser.fails.subscribe = new Error("no");
    const why = (error: unknown, attempt: PushAttempt | "none" = "none"): string =>
      `${attempt}: ${error instanceof PushError ? error.reason : "server"}`;
    const { bell, listen } = switchIn(browser, { why });
    await listen();
    expect(await bell.turn()).toBe("on: browser_failed");
    browser.permission = "denied";
    expect(bell.current()).toMatchObject({
      error: "on: browser_failed",
      whyUnavailable: "none: blocked",
    });
  });
});

describe("a test", () => {
  const on = (): PretendedBrowser => {
    const browser = pretendBrowser();
    browser.visitedBefore();
    return browser;
  };

  it("goes to one's browsers, and says so", async () => {
    const onTest = vi.fn();
    const onError = vi.fn();
    const { bell, server, listen } = switchIn(on(), { onTest, onError });
    await listen();
    bell.current().sendTest?.();
    expect(bell.current()).toMatchObject({ isTesting: true, sendTest: null, isBusy: false });
    await vi.waitFor(() => {
      expect(onTest).toHaveBeenCalledExactlyOnceWith(1, "Test notification sent.");
    });
    expect(bell.current()).toMatchObject({ isTesting: false, wrong: undefined });
    expect(await bell.test()).toBe("Test notification sent.");
    expect(server.sendTestPush).toHaveBeenCalledTimes(2);
    expect(onError).not.toHaveBeenCalled();
  });

  it("says when no browser took it", async () => {
    const onTest = vi.fn();
    const onError = vi.fn();
    const { bell, listen } = switchIn(on(), {
      onTest,
      onError,
      calls: { sendTestPush: async () => await Promise.resolve({ sent: 0 }) },
    });
    await listen();
    const said = "Test notification not sent: None of your browsers took it.";
    expect(await bell.test()).toBe(said);
    expect(bell.current()).toMatchObject({ isTesting: false, isOn: true, error: said });
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reason: "not_delivered" }),
      said,
    );
    expect(onTest).not.toHaveBeenCalled();
  });

  it("says what the server refused", async () => {
    const { bell, listen } = switchIn(on(), {
      calls: { sendTestPush: async () => await Promise.reject(SPENT) },
    });
    await listen();
    expect(await bell.test()).toMatch(/^Test notification not sent: \S/u);
    expect(bell.current()).toMatchObject({
      isTesting: false,
      error: expect.any(String) as unknown,
    });
  });

  it("isn't there without the contract's method", async () => {
    const { bell, listen } = switchIn(on(), { calls: { sendTestPush: undefined } });
    await listen();
    expect(bell.current()).toMatchObject({ isOn: true, sendTest: null });
    await expect(bell.test()).rejects.toThrow(TypeError);
  });
});

describe("whyOfPush", () => {
  const REASONS = {
    no_browser_support: UNSUPPORTED,
    not_set_up: "Notifications aren't set up here.",
    blocked: BLOCKED,
    not_allowed: "You didn't allow them in your browser.",
    browser_failed: "Your browser couldn't do it. Try again.",
    not_delivered: "None of your browsers took it.",
  } as const satisfies Record<PushReason, string>;

  it.each(Object.entries(REASONS))("has a sentence for %s", (reason, sentence) => {
    const error = new PushError(reason as PushReason);
    expect(whyOfPush(error)).toBe(sentence);
    expect(whyOfPush(error, "off")).toBe(`Notifications not switched off: ${sentence}`);
  });
});

describe("pushOf", () => {
  it("names a method that the contract doesn't have", () => {
    const contract = defineContract("pushService", { methods: {} });
    expect(() =>
      pushOf({ url: "https://api.example.com" } as QuickdrawConnection, {
        key: PUBLIC_KEY,
        // @ts-expect-error -- it has no methods of the push kit
        contract,
      }),
    ).toThrow("pushOf: pushService declares no method subscribePush");
  });

  it("takes each contract of the kit, and where the connection leads", async () => {
    const connection = { url: "https://api.example.com" } as QuickdrawConnection;
    const withAdmin = defineContract("pushService", {
      entity: push.entity,
      methods: { ...push.contract({ admin: true }) },
    });
    const withoutTest = defineContract("pushService", {
      methods: { ...push.contract({ test: false }) },
    });
    const browser = pretendBrowser();
    browser.visitedBefore();
    const bells = [withAdmin, withoutTest].map((contract) =>
      pushOf(connection, { contract, key: PUBLIC_KEY }),
    );
    for (const bell of bells) {
      stops.push(bell.subscribe(() => undefined));
    }
    await vi.waitFor(() => {
      expect(bells.map((bell) => bell.current().sendTest === null)).toEqual([false, true]);
    });
    expect(browser.did[0]).toMatch(/\?apiUrl=https%3A%2F%2Fapi\.example\.com&/u);
  });
});
