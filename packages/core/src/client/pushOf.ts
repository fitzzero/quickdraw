// The switch for notifications on a page, without React: what it shows, and what a press on it does. `toggle` has the two
// fields that a drawn switch takes, `{ on, onToggle }`, where `onToggle: null` is one that nobody can move, and `sendTest` is a
// button's press, or `null`. Beside them it says in a sentence why there are no notifications here, or what went wrong.
//
// It remembers what the browser doesn't tell at once: whether this browser is switched on, which takes a moment to find out,
// and what is under way. What the browser does tell, such as that somebody has forbidden notifications, it looks up each time
// it's asked. The service worker is registered once somebody listens, so a page that only asks leaves the browser alone.
//
// Once somebody listens, the server hears of the browser's address again, too, when there is one. It may have lost it: a new
// address came while nobody was signed in, or an admin deleted the row. Or it has it as another person's, who was signed in
// here before. Without that the switch would say "on", and nothing would come.
//
// The browser's own part is in `browserPush.ts`. `usePush.ts` has the same switch for React. React-free, and TanStack-free.

/* oxlint-disable no-inline-comments -- `@__PURE__` stands beside what it is about */

import type { AnyContract } from "../contract/defineContract";
import type { PushSubscribe, PushUnsubscribe } from "../contract/kits/push";
import type { PushSubscriptionInput, TestPushResult } from "../contract/kits/pushSchemas";
import {
  isPushBlocked,
  pushAddress,
  PushError,
  pushSupport,
  registerServiceWorker,
  switchPushOff,
  switchPushOn,
  type PushReason,
  type PushServer,
  type PushSupport,
} from "./browserPush";
import { callData } from "./call";
import { targetOf } from "./callMethod";
import type { QuickdrawConnection } from "./connection";
import { notifyEach } from "./watch";
import { whyOf } from "./why";

/** What somebody was doing when something went wrong: switching on or off, or sending a test. */
export type PushAttempt = "on" | "off" | "test";

/** What a page shows of notifications in this browser. The same object until something in it changes. */
export interface PushSnapshot {
  /** Whether there can be any here. `"checking"` is what a server renders, which knows no browser. */
  readonly support: PushSupport | "checking";
  /** True once the browser has said whether they're on. Until then `isOn` is `false`. */
  readonly isReady: boolean;
  /** True while somebody has forbidden them here. Only the browser's own settings allow them again. */
  readonly isBlocked: boolean;
  /** Whether this browser gets notifications. */
  readonly isOn: boolean;
  /** True while they're being switched on or off. */
  readonly isBusy: boolean;
  /** True while a test is on its way. */
  readonly isTesting: boolean;
  /** What a drawn switch takes. `onToggle` gets what it shall be, and is `null` while nobody can move the switch. */
  readonly toggle: { readonly on: boolean; readonly onToggle: ((on: boolean) => void) | null };
  /** Sends a notification to each of one's browsers, to see that it works, or `null` while there's nothing to test. */
  readonly sendTest: (() => void) | null;
  /** Why there can be none here, as a sentence, or `undefined`. */
  readonly whyUnavailable: string | undefined;
  /** What went wrong last, as a sentence. It's gone with the next press. */
  readonly error: string | undefined;
  /** `error`, or else `whyUnavailable`: for a page with one line for both. */
  readonly wrong: string | undefined;
}

/** What `pushOf` and `usePush` both take. */
export interface PushOptions {
  /** The server's public VAPID key, which the web app's build has in it. Without one nobody can switch notifications on. */
  readonly key: string | undefined;
  /** Where the server is, for the service worker. Default: where the connection leads. */
  readonly apiUrl?: string;
  /** The app's own file with the service worker. Default `"/sw.js"`. */
  readonly workerUrl?: string;
  /**
   * Why there are no notifications, or what went wrong, as a whole sentence in an app's own words. `error` is a
   * {@link PushError}, or what the server answered. Without an `attempt` it says why there can be none here. Default:
   * {@link whyOfPush}, in English.
   */
  readonly why?: (error: unknown, attempt?: PushAttempt) => string;
  /** Called with what went wrong, and with its sentence: for a toast. `current().error` has the sentence too. */
  readonly onError?: (error: unknown, said: string) => void;
  /** Called once a test has been sent, with how many of one's browsers took it, and a sentence about that. */
  readonly onTest?: (sent: number, said: string) => void;
}

/** Options of {@link pushOf}. */
export interface PushTarget extends PushOptions {
  /** The contract with the methods of `push.contract`. */
  readonly contract: AnyContract & {
    readonly methods: {
      readonly subscribePush: PushSubscribe;
      readonly unsubscribePush: PushUnsubscribe;
    };
  };
}

/** The switch for notifications, now and from now on. */
export interface LivePush {
  /** What to show now. */
  current(): PushSnapshot;
  /**
   * Calls `listener` whenever that changes; returns the function that stops. The first one has the service worker registered,
   * and the browser asked whether notifications are on. When they are, the server hears of this browser again.
   */
  subscribe(listener: (push: PushSnapshot) => void): () => void;
  /**
   * Switches notifications on, or off when they're on, as `toggle.onToggle` does. Call it from a click. Resolves with why it
   * didn't work, or with nothing.
   */
  turn(): Promise<string | undefined>;
  /** Sends a test, as `sendTest` does. Resolves with what to say about it. */
  test(): Promise<string>;
}

const REASONS: Readonly<Record<PushReason, string>> = {
  no_browser_support: "This browser can't show notifications. Try another one.",
  not_set_up: "Notifications aren't set up here.",
  blocked: "This browser blocks notifications from here. Allow them in its settings.",
  not_allowed: "You didn't allow them in your browser.",
  browser_failed: "Your browser couldn't do it. Try again.",
  not_delivered: "None of your browsers took it.",
};

const FAILED: Readonly<Record<PushAttempt, string>> = {
  on: "Notifications not switched on: ",
  off: "Notifications not switched off: ",
  test: "Test notification not sent: ",
};

const SENT = "Test notification sent.";

/** An iPhone or iPad shows notifications only for an app on its home screen, and says so about a page that isn't there. */
const isOffHomeScreen = (): boolean =>
  (globalThis as { readonly navigator?: { readonly standalone?: boolean } }).navigator
    ?.standalone === false;

/**
 * Why there are no notifications, or what went wrong with them, as a sentence in English: what {@link PushOptions}`.why` is
 * without one. What the server answered reads as `whyOf` has it.
 *
 * @example
 * const why = (error: unknown, attempt?: PushAttempt) =>
 *   error instanceof PushError && error.reason === "blocked" ? "Ask the front desk." : whyOfPush(error, attempt);
 */
export function whyOfPush(error: unknown, attempt?: PushAttempt): string {
  const isHomeless =
    error instanceof PushError && error.reason === "no_browser_support" && isOffHomeScreen();
  const reason = isHomeless
    ? "Put this app on your home screen first. Notifications only work from there."
    : error instanceof PushError
      ? REASONS[error.reason]
      : whyOf(error);
  return attempt === undefined ? reason : FAILED[attempt] + reason;
}

/** The server's part of a switch. Without `sendTestPush` nobody can send a test. */
export interface PushCalls extends PushServer {
  readonly sendTestPush?: (() => Promise<TestPushResult>) | undefined;
}

/** What a switch remembers. */
interface State {
  readonly isReady: boolean;
  readonly isOn: boolean;
  readonly isBusy: boolean;
  readonly isTesting: boolean;
  readonly error: string | undefined;
}

/** What the switch and the button beside it do. */
interface Presses {
  readonly onToggle: (on: boolean) => void;
  readonly sendTest: (() => void) | undefined;
}

type SentenceOf = (error: unknown, attempt?: PushAttempt) => string;

/** What to show for `state`, in the browser as it is now. */
function snapshotOf(
  { isReady, isOn: wasOn, isBusy, isTesting, error }: State,
  { key, sentenceOf, presses }: { key?: string; sentenceOf: SentenceOf; presses: Presses },
): PushSnapshot {
  const support = pushSupport(key);
  const isBlocked = support === "supported" && isPushBlocked();
  const reason = isBlocked ? "blocked" : support === "supported" ? undefined : support;
  const whyUnavailable = reason && sentenceOf(new PushError(reason));
  // A browser that is told to block them gives its address back
  const isOn = wasOn && !isBlocked;
  return {
    support,
    isReady: isReady || support !== "supported",
    isBlocked,
    isOn,
    isBusy,
    isTesting,
    toggle: Object.freeze({ on: isOn, onToggle: reason || isBusy ? null : presses.onToggle }),
    sendTest: (isOn && !isBusy && !isTesting && presses.sendTest) || null,
    whyUnavailable,
    error,
    wrong: error ?? whyUnavailable,
  };
}

const isSame = (a: PushSnapshot, b: PushSnapshot): boolean =>
  a.support === b.support &&
  a.isReady === b.isReady &&
  a.isBlocked === b.isBlocked &&
  a.isOn === b.isOn &&
  a.isBusy === b.isBusy &&
  a.isTesting === b.isTesting &&
  a.toggle.onToggle === b.toggle.onToggle &&
  a.sendTest === b.sendTest &&
  a.whyUnavailable === b.whyUnavailable &&
  a.error === b.error;

/** What a switch remembers, what it shows for that, and who hears of it. */
interface Memory extends Pick<LivePush, "current" | "subscribe"> {
  set(change: Partial<State>): void;
  /** Has the listeners hear of what the browser, or an option, has changed. */
  tell(): void;
}

/** `start` runs for the first listener, and what it returns once the last one is gone. */
function memoryOf(show: (state: State) => PushSnapshot, start: () => () => void): Memory {
  const listeners = new Set<{ readonly listener: (push: PushSnapshot) => void }>();
  let state: State = {
    isReady: false,
    isOn: false,
    isBusy: false,
    isTesting: false,
    error: undefined,
  };
  let last: PushSnapshot | undefined;
  /** What the listeners know. `current()` may have seen more already. */
  let told: PushSnapshot | undefined;
  let stop = (): void => undefined;
  const current = (): PushSnapshot => {
    const next = show(state);
    last = last !== undefined && isSame(last, next) ? last : Object.freeze(next);
    return last;
  };
  const tell = (): void => {
    const now = current();
    if (now !== told) {
      told = now;
      notifyEach(listeners, ({ listener }) => {
        // A listener before this one may have changed it, and then all have heard what is newer
        if (told === now) {
          listener(now);
        }
      });
    }
  };
  return {
    current,
    tell,
    set(change) {
      state = { ...state, ...change };
      tell();
    },
    subscribe(listener) {
      const entry = { listener };
      listeners.add(entry);
      if (listeners.size === 1) {
        stop = start();
      }
      return () => {
        if (listeners.delete(entry) && listeners.size === 0) {
          stop();
        }
      };
    },
  };
}

/** Remembers `change` and what went wrong, and has the app hear of it. Returns the sentence. */
type Fail = (error: unknown, attempt: PushAttempt, change: Partial<State>) => string;

/** Runs `work`, once at a time: whoever asks meanwhile waits for the same. */
function oneAtATime<T>(work: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | undefined;
  return () =>
    (running ??= work().finally(() => {
      running = undefined;
    }));
}

/** What has each switch that somebody listens to ask the browser: all on one page are about the same one. */
const LOOKS = /* @__PURE__ */ new Set<() => Promise<unknown>>();

/** What `test()` does, in a switch that remembers with `set` and says what went wrong with `fail`. */
const testOf = (
  { sendTestPush }: PushCalls,
  {
    set,
    fail,
    onTest,
  }: Pick<Memory, "set"> & { fail: Fail; onTest: (sent: number, said: string) => void },
): (() => Promise<string>) =>
  oneAtATime(async () => {
    if (sendTestPush === undefined) {
      throw new TypeError("There is no sendTestPush: the contract was made with `test: false`");
    }
    set({ isTesting: true, error: undefined });
    let sent: number;
    try {
      ({ sent } = await sendTestPush());
      if (sent === 0) {
        throw new PushError("not_delivered");
      }
    } catch (error) {
      return fail(error, "test", { isTesting: false });
    }
    set({ isTesting: false });
    onTest(sent, SENT);
    return SENT;
  });

/** A switch, and what has its listeners hear of other words for the same. */
export interface PushSwitch extends LivePush {
  tell(): void;
}

/** The switch of this browser at `server`. It asks for its options each time, since a component may have others by then. */
export function createPushSwitch(
  server: PushCalls,
  optionsOf: () => PushOptions & { readonly apiUrl: string },
): PushSwitch {
  /** How often somebody has pressed the switch: what the browser said before that is old. */
  let turns = 0;
  const sentenceOf: SentenceOf = (error, attempt) => (optionsOf().why ?? whyOfPush)(error, attempt);

  const { current, subscribe, set, tell } = memoryOf(
    (state) => snapshotOf(state, { key: optionsOf().key, sentenceOf, presses }),
    () => {
      const { key, apiUrl, workerUrl } = optionsOf();
      LOOKS.add(look);
      if (pushSupport(key) === "supported") {
        void registerServiceWorker(apiUrl, workerUrl);
        void look().then(tellServer);
      }
      return () => {
        LOOKS.delete(look);
      };
    },
  );
  /** Asks the browser. Resolves with its address, unless somebody has pressed the switch since. */
  const look = async (): Promise<PushSubscriptionInput | null> => {
    const before = turns;
    const address = await pushAddress().catch(() => null);
    const isNews = before === turns;
    set({ isReady: true, ...(isNews && { isOn: address !== null }) });
    return isNews ? address : null;
  };
  const tellServer = async (address: PushSubscriptionInput | null): Promise<void> => {
    try {
      await (address && server.subscribePush(address));
    } catch {
      // Nobody asked for it, so nobody hears of it: the next page tries again
    }
  };
  const fail: Fail = (error, attempt, change) => {
    const said = sentenceOf(error, attempt);
    set({ ...change, error: said });
    optionsOf().onError?.(error, said);
    return said;
  };

  const turn = oneAtATime(async () => {
    const { isOn, whyUnavailable } = current();
    if (whyUnavailable !== undefined) {
      return whyUnavailable;
    }
    turns += 1;
    set({ isBusy: true, error: undefined });
    let said: string | undefined;
    try {
      // Nothing waits before this: some browsers only ask somebody who has just clicked
      await (isOn ? switchPushOff(server) : switchPushOn(optionsOf().key ?? "", server));
      set({ isBusy: false, isReady: true, isOn: !isOn });
    } catch (error) {
      said = fail(error, isOn ? "off" : "on", { isBusy: false });
    }
    for (const lookAgain of LOOKS) {
      void lookAgain();
    }
    return said;
  });
  const test = testOf(server, { set, fail, onTest: (...told) => optionsOf().onTest?.(...told) });
  const presses: Presses = {
    onToggle(on) {
      if (on !== current().isOn) {
        void turn();
      }
    },
    sendTest: server.sendTestPush && (() => void test()),
  };
  return { current, subscribe, turn, test, tell };
}

/**
 * The switch for notifications in this browser, for a page without React. Its `toggle` is what a drawn switch takes, its
 * `sendTest` a button's press, and `wrong` says why there are none here or what went wrong. Make one for a page and keep it.
 * Throws a `TypeError` for a contract without the methods of `push.contract`.
 *
 * @example
 * const bell = pushOf(connection, { contract: pushContract, key: PUSH_KEY });
 * const draw = () => {
 *   const { toggle, sendTest, wrong } = bell.current();
 *   drawSwitch("Notifications", toggle, wrong ?? "Hear of new messages");
 *   drawButton("Send a test", sendTest);
 * };
 * bell.subscribe(draw);
 * draw();
 */
export function pushOf(connection: QuickdrawConnection, target: PushTarget): LivePush {
  const { contract, ...options } = target;
  const ask = (method: string): ((input?: object) => Promise<never>) => {
    const { service, kind } = targetOf("pushOf", contract, method);
    return (input) => callData(connection, { service, method, kind, input });
  };
  const server: PushCalls = {
    subscribePush: ask("subscribePush"),
    unsubscribePush: ask("unsubscribePush"),
    sendTestPush: "sendTestPush" in contract.methods ? ask("sendTestPush") : undefined,
  };
  const given = { ...options, apiUrl: options.apiUrl ?? connection.url };
  const { current, subscribe, turn, test } = createPushSwitch(server, () => given);
  return Object.freeze({ current, subscribe, turn, test });
}
