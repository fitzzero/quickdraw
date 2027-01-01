// Notifications in this browser (Web Push), without any state of their own: whether they can work here, and switching them
// on and off. The browser asks its push service for an address, and the server stores it (`push.service` on ./server). Both
// have to know it, or neither: when the server refuses, the browser gives the address back, and when it refuses to forget
// one, the browser keeps it.
//
// What a page shows of this, and the switch itself, is in `pushOf.ts` and, for React, `usePush.ts`.
//
// It looks at the page only when it's asked, and finds nothing there on a server. React-free, and TanStack-free.

import type { PushSubscriptionInput, UnsubscribePushInput } from "../contract/kits/pushSchemas";
import { QUICKDRAW_VERSION } from "../version";

/** Whether notifications can work here: not in every browser, and not in an app that was built without the server's key. */
export type PushSupport = "supported" | "no_browser_support" | "not_set_up";

/**
 * Why there are no notifications:
 *
 * - `"no_browser_support"`: this browser has none, or none for a page that isn't on the home screen (iPhone, iPad);
 * - `"not_set_up"`: the web app was built without the server's public key;
 * - `"blocked"`: somebody has forbidden them here, and only the browser's own settings allow them again;
 * - `"not_allowed"`: the browser asked, and the person didn't say yes;
 * - `"browser_failed"`: the browser, its push service or the service worker failed. `cause` says how;
 * - `"not_delivered"`: a test was sent, and none of one's browsers took it.
 */
export type PushReason =
  | Exclude<PushSupport, "supported">
  | "blocked"
  | "not_allowed"
  | "browser_failed"
  | "not_delivered";

/** Something went wrong in the browser. What the server refuses is its `QuickdrawError`. */
export class PushError extends Error {
  readonly reason: PushReason;

  constructor(reason: PushReason, options?: ErrorOptions) {
    super(`Push notifications: ${reason}`, options);
    this.name = "PushError";
    this.reason = reason;
  }
}

/** The server's half: the two methods of `push.contract`. */
export interface PushServer {
  subscribePush(input: PushSubscriptionInput): Promise<unknown>;
  unsubscribePush(input: UnsubscribePushInput): Promise<unknown>;
}

/** What this uses of a service worker's registration. */
interface Registration {
  readonly pushManager: PushManager;
}

/** What of a page is used, each part only where there is one. */
interface PageScope {
  readonly navigator?: {
    readonly serviceWorker?: {
      readonly ready: Promise<Registration>;
      register(url: string, options: RegistrationOptions): Promise<Registration>;
      getRegistration(): Promise<Registration | undefined>;
    };
  };
  readonly Notification?: Pick<typeof Notification, "permission" | "requestPermission">;
  readonly PushManager?: unknown;
}

const scope = (): PageScope => globalThis as unknown as PageScope;

/** How long the service worker may take to get ready, which one that fails as it starts never does. */
const WORKER_TIMEOUT_MS = 10_000;

/** What came of the worker that this page registered last: one that couldn't be registered never gets ready. */
let registered: Promise<unknown> | undefined;

/** Whether notifications can work here. `key` is the server's public VAPID key, which the web app's build has in it. */
export function pushSupport(key: string | undefined): PushSupport {
  const { navigator, Notification, PushManager } = scope();
  if (navigator?.serviceWorker === undefined || Notification === undefined || !PushManager) {
    return "no_browser_support";
  }
  return key === undefined || key === "" ? "not_set_up" : "supported";
}

/** Whether somebody has forbidden notifications from this page. */
export function isPushBlocked(): boolean {
  return scope().Notification?.permission === "denied";
}

/**
 * Registers the app's service worker, which shows what is pushed, also while no page is open. `pushOf` does it by itself: an
 * app calls this on its other pages when it wants the worker there too, as some browsers do before they put an app on a home
 * screen.
 *
 * `apiUrl` is where the server is, for the worker to renew an address there. It stands in the worker's own address, and so does
 * the version of quickdraw: with a new one the browser takes the new worker at once. Resolves with whether it worked. A
 * private window may have none, and everything else works there.
 *
 * @example
 * void registerServiceWorker("https://api.example.com");
 */
export async function registerServiceWorker(
  apiUrl: string,
  workerUrl = "/sw.js",
): Promise<boolean> {
  const workers = scope().navigator?.serviceWorker;
  if (workers === undefined) {
    return false;
  }
  const address = `${workerUrl}?apiUrl=${encodeURIComponent(apiUrl)}&v=${QUICKDRAW_VERSION}`;
  registered = (async () => await workers.register(address, { updateViaCache: "none" }))();
  return await registered.then(
    () => true,
    () => false,
  );
}

/** Runs a step of the browser's. What goes wrong there is a `PushError`. */
async function inBrowser<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (cause) {
    throw new PushError("browser_failed", { cause });
  }
}

/** The subscription of this browser, or `null`. There's none without a service worker. */
const subscriptionHere = (): Promise<PushSubscription | null> =>
  inBrowser(async () => {
    const registration = await scope().navigator?.serviceWorker?.getRegistration();
    return (await registration?.pushManager.getSubscription()) ?? null;
  });

/** This page's service worker once it's ready. Rejects when it couldn't be registered, or takes too long. */
async function readyWorker(): Promise<Registration> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error("The service worker didn't get ready"));
    }, WORKER_TIMEOUT_MS);
  });
  const ready = scope().navigator?.serviceWorker?.ready;
  try {
    return await Promise.race([ready ?? late, late, (registered ?? late).then(() => late)]);
  } finally {
    clearTimeout(timer);
  }
}

/** The server's key as the bytes that a browser wants, out of base64url. */
const bytesOf = (key: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(key.replaceAll("-", "+").replaceAll("_", "/")), (letter) =>
    letter.charCodeAt(0),
  );

/** What the server has to know of a subscription: its address, and the keys that only this browser reads a push with. */
function inputOf(subscription: PushSubscription): PushSubscriptionInput {
  const { endpoint = "", keys: { p256dh = "", auth = "" } = {} } = subscription.toJSON();
  return { endpoint, keys: { p256dh, auth } };
}

/** What the server has to know of this browser, or `null` when it gets no notifications. */
export async function pushAddress(): Promise<PushSubscriptionInput | null> {
  const subscription = await subscriptionHere();
  return subscription === null ? null : inputOf(subscription);
}

/** Whether this browser gets notifications. */
export async function isPushOn(): Promise<boolean> {
  return (await subscriptionHere()) !== null;
}

/**
 * Switches notifications on in this browser: it asks the person, gets an address from the browser's push service, and tells the
 * server. Call it from a click, or some browsers don't ask. Rejects with a {@link PushError}, or with the server's
 * `QuickdrawError`. They're still off then.
 *
 * @example
 * await switchPushOn(PUSH_KEY, {
 *   subscribePush: (input) => callMethod(connection, { contract: pushContract, method: "subscribePush", input }),
 *   unsubscribePush: (input) => callMethod(connection, { contract: pushContract, method: "unsubscribePush", input }),
 * });
 */
export async function switchPushOn(key: string, server: PushServer): Promise<void> {
  const support = pushSupport(key);
  if (support !== "supported") {
    throw new PushError(support);
  }
  const permission = await inBrowser(async () => await Notification.requestPermission());
  if (permission !== "granted") {
    throw new PushError("not_allowed");
  }
  const subscription = await inBrowser(async () => {
    const { pushManager } = await readyWorker();
    return await pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: bytesOf(key),
    });
  });
  try {
    await server.subscribePush(inputOf(subscription));
  } catch (error) {
    // The server doesn't know this browser: without its address it's off here, too, and stays so after a reload
    await subscription.unsubscribe().catch(() => false);
    throw error;
  }
}

/**
 * Switches notifications off in this browser. Rejects as {@link switchPushOn} does. They're still on then. A sign-out doesn't
 * do it: whoever signs in there next would go on getting the last one's. So call it before that where people share a browser.
 */
export async function switchPushOff(server: Pick<PushServer, "unsubscribePush">): Promise<void> {
  const subscription = await subscriptionHere();
  if (subscription === null) {
    return;
  }
  // The server first: when it refuses, nothing has changed
  await server.unsubscribePush({ endpoint: subscription.endpoint });
  await inBrowser(() => subscription.unsubscribe());
}
