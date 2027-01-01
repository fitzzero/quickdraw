// The service worker, run here in the place of a browser's: what it shows, where
// a click goes, and how it tells the server of a browser's new address. Its text
// runs beside other code of the app's own file, as `importScripts` runs it.

import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { pushWorkerScript as forBuilds } from "../../../bundler";
import { QUICKDRAW_VERSION } from "../../../version";
import { pushWorkerScript, type PushWorkerOptions } from "./worker";

const APP = "https://app.example.com";
const API = "https://api.example.com";

/** A window of the app that is open. */
const windowAt = (url: string) => ({ url, focus: vi.fn(() => Promise.resolve(url)) });

/** A browser with the worker in it, registered at `address`. */
function browser(options?: PushWorkerOptions, address = `${APP}/sw.js?apiUrl=${API}&v=1`) {
  const listeners = new Map<string, (event: object) => void>();
  const windows: ReturnType<typeof windowAt>[] = [];
  const self = {
    location: new URL(address),
    addEventListener: (name: string, listener: (event: object) => void) =>
      listeners.set(name, listener),
    skipWaiting: vi.fn(),
    registration: {
      showNotification: vi.fn(() => Promise.resolve()),
      pushManager: { subscribe: vi.fn(() => Promise.resolve(subscription("new"))) },
    },
    clients: {
      claim: vi.fn(() => Promise.resolve()),
      matchAll: vi.fn(() => Promise.resolve(windows)),
      openWindow: vi.fn(() => Promise.resolve(null)),
    },
  };
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<unknown>>(() =>
    Promise.resolve({ ok: true }),
  );
  const context = createContext({ self, URL, fetch, console });
  // The app's own worker may have these names: nothing of the kit's may clash with them
  runInContext("const api = 1, settings = 2, open = 3, renew = 4;", context);
  runInContext(pushWorkerScript(options), context);
  return {
    self,
    windows,
    fetch,
    /** Gives the worker an event, and waits for what it asks the browser to wait for. */
    async give(name: string, event: object = {}) {
      const work: unknown[] = [];
      listeners.get(name)?.({ ...event, waitUntil: (one: unknown) => work.push(one) });
      await Promise.all(work);
    },
  };
}

const subscription = (name: string) => ({
  options: { userVisibleOnly: true, applicationServerKey: name },
  toJSON: () => ({
    endpoint: `https://push.example.com/${name}`,
    expirationTime: null,
    keys: { p256dh: "p", auth: "a" },
  }),
});

const pushOf = (payload: object) => ({ data: { json: () => payload } });

/** Clicks a notification that brings `url`. */
const clickOn = (url: unknown) => ({ notification: { close: vi.fn(), data: { url } } });

describe("the service worker", () => {
  it("takes over at once when it's a new one", async () => {
    const { self, give } = browser();
    await give("install");
    await give("activate");
    expect(self.skipWaiting).toHaveBeenCalledOnce();
    expect(self.clients.claim).toHaveBeenCalledOnce();
    // It leaves every request alone
    const respondWith = vi.fn();
    await give("fetch", { respondWith });
    expect(respondWith).not.toHaveBeenCalled();
  });

  it("says which version it is, and is the same for a build", () => {
    expect(pushWorkerScript()).toContain(`quickdraw's push kit, ${QUICKDRAW_VERSION}`);
    expect(forBuilds).toBe(pushWorkerScript);
  });

  it.each<[string, PushWorkerOptions | undefined, object, object]>([
    [
      "with the pictures of the template",
      undefined,
      { title: "Hi", body: "There", url: "/a", tag: "a" },
      {
        body: "There",
        tag: "a",
        data: { url: "/a" },
        icon: "/web-app-manifest-192x192.png",
        badge: "/favicon-96x96.png",
      },
    ],
    [
      "with those of the app",
      { icon: "/logo.png", badge: null },
      { title: "Hi", url: "/a" },
      { data: { url: "/a" }, icon: "/logo.png" },
    ],
    [
      "with its own",
      { icon: "/logo.png" },
      { title: "Hi", url: "/a", icon: "/ada.png", badge: "/b.png" },
      { data: { url: "/a" }, icon: "/ada.png", badge: "/b.png" },
    ],
    [
      "without any",
      undefined,
      { title: "Hi", url: "/a", icon: null, badge: "" },
      { data: { url: "/a" } },
    ],
  ])("shows a notification %s", async (_what, options, payload, shown) => {
    const { self, give } = browser(options);
    await give("push", pushOf(payload));
    expect(self.registration.showNotification).toHaveBeenCalledExactlyOnceWith("Hi", shown);
  });

  it("shows nothing for a push that brings nothing", async () => {
    const { self, give } = browser();
    await give("push", { data: null });
    expect(self.registration.showNotification).not.toHaveBeenCalled();
  });
});

describe("a click on a notification", () => {
  it.each<[string, string, string[], string]>([
    ["the page where it is open", "/chats/1", ["/", "/chats/10", "/chats/1"], "/chats/1"],
    ["also when it has been scrolled", "/chats/1", ["/chats/1#last"], "/chats/1#last"],
    ["a page with a query", "/find?q=a", ["/find", "/find?q=a"], "/find?q=a"],
    ["any page, when it's for the app", "/", ["/chats/10", "/chats/1"], "/chats/10"],
  ])("goes to %s", async (_what, url, open, found) => {
    const { self, windows, give } = browser();
    windows.push(...open.map((path) => windowAt(`${APP}${path}`)));
    const click = clickOn(url);
    await give("notificationclick", click);
    expect(click.notification.close).toHaveBeenCalledOnce();
    expect(windows.filter(({ focus }) => focus.mock.calls.length > 0)).toEqual([
      expect.objectContaining({ url: `${APP}${found}` }),
    ]);
    expect(self.clients.openWindow).not.toHaveBeenCalled();
  });

  it.each<[string, unknown, string[], string]>([
    ["the page when it isn't open", "/chats/1", ["/chats/10", "/chats/1/edit"], "/chats/1"],
    ["a part of the page", "/docs#push", ["/docs"], "/docs#push"],
    ["the app when no page is open", undefined, [], "/"],
    ["the app, and no other one", "https://evil.example.com/chats/1", [], "/"],
    ["nor one that only looks like a path", "//evil.example.com/chats/1", [], "/"],
    ["nor a script", "javascript:alert(1)", [], "/"],
    ["the app for what is no address", "http://[", [], "/"],
  ])("opens %s", async (_what, url, open, opened) => {
    const { self, windows, give } = browser();
    windows.push(...open.map((path) => windowAt(`${APP}${path}`)));
    await give("notificationclick", clickOn(url));
    expect(self.clients.openWindow).toHaveBeenCalledExactlyOnceWith(`${APP}${opened}`);
  });

  it("opens the app for a notification of somebody else's", async () => {
    const { self, give } = browser();
    await give("notificationclick", { notification: { close: vi.fn(), data: null } });
    expect(self.clients.openWindow).toHaveBeenCalledExactlyOnceWith(`${APP}/`);
  });
});

describe("a browser with a new address", () => {
  const renewed = { endpoint: "https://push.example.com/new", keys: { p256dh: "p", auth: "a" } };

  it("tells the server, as whoever is signed in", async () => {
    const { self, fetch, give } = browser();
    await give("pushsubscriptionchange", { newSubscription: subscription("new") });
    expect(self.registration.pushManager.subscribe).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(`${API}/api/push/resubscribe`);
    expect(init).toMatchObject({
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
    });
    expect(JSON.parse(init?.body as string)).toEqual(renewed);
  });

  it("asks for one, where the browser didn't, with the key it had", async () => {
    const { self, fetch, give } = browser({ resubscribePath: "/push/again" });
    const old = subscription("old");
    await give("pushsubscriptionchange", { oldSubscription: old, newSubscription: null });
    expect(self.registration.pushManager.subscribe).toHaveBeenCalledExactlyOnceWith(old.options);
    expect(fetch.mock.calls[0]?.[0]).toBe(`${API}/push/again`);
    expect(JSON.parse(fetch.mock.calls[0]?.[1].body as string)).toEqual(renewed);
  });

  it("has none when nobody knows the key: the app's switch is off then", async () => {
    const { fetch, give } = browser();
    await give("pushsubscriptionchange");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("asks where its pages are, when nobody said where the server is", async () => {
    const { fetch, give } = browser({}, `${APP}/sw.js`);
    await give("pushsubscriptionchange", { newSubscription: subscription("new") });
    expect(fetch.mock.calls[0]?.[0]).toBe(`${APP}/api/push/resubscribe`);
  });
});

describe("the app's own file", () => {
  // The README's, so the one that an app copies
  const file = readFileSync(
    new URL("../../../../test/readme/apps/web/public/sw.js", import.meta.url),
    "utf8",
  );

  it.each([
    ["the server that the page named", `?apiUrl=${encodeURIComponent(API)}&v=1`, API],
    ["its own address, when that's where the server is", "?apiUrl=&v=1", APP],
    ["its own address, when no page named a server", "", APP],
  ])("loads the worker from %s", (_what, search, server) => {
    const importScripts = vi.fn();
    const location = new URL(`${APP}/sw.js${search}`);
    runInContext(file, createContext({ importScripts, URL, location }));
    expect(importScripts).toHaveBeenCalledExactlyOnceWith(`${server}/api/push/sw.js`);
  });
});
