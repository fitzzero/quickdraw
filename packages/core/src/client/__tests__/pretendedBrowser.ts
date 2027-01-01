// A browser that can have notifications, for the tests of `browserPush.ts`, `pushOf.ts` and `usePush.ts`: a service worker,
// a push service that gives out addresses, and somebody who is asked. It stands in the globals that the client looks at, in
// Node as in jsdom, which has none of it. `did` is what the page had it do, in order.

import { afterEach, vi } from "vitest";
import type { PushSubscriptionInput } from "../../contract/kits/pushSchemas";

/** A public VAPID key. Its text has both letters that base64 writes another way. */
export const PUBLIC_KEY = "BL3-_w";
/** The bytes of {@link PUBLIC_KEY}. */
export const KEY_BYTES = [4, 189, 254, 255];

/** What the browser's subscription number `n` says to a server. */
export const subscriptionInput = (n: number): PushSubscriptionInput => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/${n}`,
  keys: { p256dh: `public-${n}`, auth: `auth-${n}` },
});

interface Subscription {
  readonly endpoint: string;
  toJSON(): unknown;
  unsubscribe(): Promise<boolean>;
}

/** What a test sets of the browser, while it runs. */
export interface PretendedBrowser {
  /** What the page had the browser do, in order. */
  readonly did: string[];
  /** What the last subscription was made with. */
  subscribedWith: PushSubscriptionOptionsInit | undefined;
  permission: NotificationPermission;
  /** What somebody answers who is asked. */
  answer: NotificationPermission;
  subscription: Subscription | null;
  /** The steps that fail, with what they throw. */
  readonly fails: Partial<Record<"register" | "ask" | "look" | "subscribe" | "unsubscribe", Error>>;
  /** The worker never gets ready, as one that fails while it starts. */
  isStuck: boolean;
  /** Has the browser have a subscription already, as on a second visit. */
  visitedBefore(): void;
}

/** What stands in the globals: each is taken away after the test. */
type Part = "navigator" | "Notification" | "PushManager";

/** Puts such a browser into the globals until the test ends, without the parts in `without`. */
export function pretendBrowser(...without: Part[]): PretendedBrowser {
  let made = 0;
  const step = (name: keyof PretendedBrowser["fails"], said: string = name): void => {
    browser.did.push(said);
    const failure = browser.fails[name];
    if (failure !== undefined) {
      throw failure;
    }
  };
  const subscribe = (): Subscription => {
    made += 1;
    const input = subscriptionInput(made);
    return {
      endpoint: input.endpoint,
      toJSON: () => ({ ...input, expirationTime: null }),
      async unsubscribe() {
        step("unsubscribe");
        browser.subscription = null;
        return await Promise.resolve(true);
      },
    };
  };
  const browser: PretendedBrowser = {
    did: [],
    subscribedWith: undefined,
    permission: "default",
    answer: "granted",
    subscription: null,
    fails: {},
    isStuck: false,
    visitedBefore() {
      browser.permission = "granted";
      browser.subscription = subscribe();
    },
  };
  const registration = {
    pushManager: {
      async getSubscription() {
        step("look");
        return await Promise.resolve(browser.subscription);
      },
      async subscribe(options: PushSubscriptionOptionsInit) {
        step("subscribe");
        browser.subscribedWith = options;
        browser.subscription ??= subscribe();
        return await Promise.resolve(browser.subscription);
      },
    },
  };
  const serviceWorker = {
    get ready() {
      // A race of nobody never ends
      return browser.isStuck ? Promise.race([]) : Promise.resolve(registration);
    },
    async register(url: string, options: RegistrationOptions) {
      step("register", `register ${url} ${JSON.stringify(options)}`);
      return await Promise.resolve(registration);
    },
    getRegistration: async () => await Promise.resolve(registration),
  };
  const notification = {
    get permission() {
      return browser.permission;
    },
    async requestPermission() {
      step("ask");
      browser.permission = browser.answer;
      return await Promise.resolve(browser.answer);
    },
  };
  const has = (part: Part): boolean => !without.includes(part);
  // On what there is: React reads other things of a navigator
  Object.defineProperty(globalThis.navigator, "serviceWorker", {
    configurable: true,
    value: has("navigator") ? serviceWorker : undefined,
  });
  vi.stubGlobal("Notification", has("Notification") ? notification : undefined);
  vi.stubGlobal("PushManager", has("PushManager") ? {} : undefined);
  return browser;
}

/** Takes the browser of a test away after it: call once for a file. */
export function afterEachBrowser(): void {
  afterEach(() => {
    Reflect.deleteProperty(globalThis.navigator, "serviceWorker");
    Reflect.deleteProperty(globalThis.navigator, "standalone");
    vi.unstubAllGlobals();
  });
}
