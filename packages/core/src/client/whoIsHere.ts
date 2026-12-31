// Who is at this page, for a page without React (RFC 0003 section 11.5): the
// connection's state says what the socket does, and this what a page shows
// for it. It remembers what one state alone doesn't say:
//
// - whose page it is: the first user that a hello names. Another one's hello
//   (they signed in in another tab, whose cookie this one shares) makes it
//   `"somebody else"` for good, and the page loads again, so nothing of the
//   first one is ever shown to the second.
// - that they are signed out, through every attempt to connect, until a hello
//   names somebody. The page doesn't load again for that: what stands on it
//   stays.
//
// It looks at the connection when it's asked, and has a timer or listens to
// the page only while somebody listens to it. React-free, and TanStack-free.

import { userOf } from "./cacheSession";
import { isTimeLimit, type ConnectionState, type QuickdrawConnection } from "./connection";
import { notifyEach } from "./watch";

/**
 * What a page shows:
 *
 * - `"connecting"`: nobody knows yet who is here;
 * - `"signed in"`: `userId` is here;
 * - `"signed out"`: nobody is, or the server ended their session;
 * - `"too old"`: the server speaks another protocol than this page's code
 *   (the connection's `onProtocolMismatch` loads the page again, once);
 * - `"somebody else"`: another user than the one whose page this was. Show
 *   nothing of it: the page is about to load again (`onOtherUser`).
 */
export type HereStatus = "connecting" | "signed in" | "signed out" | "too old" | "somebody else";

/** Who is here. The same object until something in it changes. */
export interface HereSnapshot {
  readonly is: HereStatus;
  /** The user, while `is` is `"signed in"`. */
  readonly userId: string | undefined;
  /** True for a user with an `"Admin"` grant on any service: whether to link to the admin's pages. */
  readonly isAdmin: boolean;
  /** True once `"connecting"` has lasted `slowAfterMs`: time to say so. Only while somebody listens. */
  readonly isSlow: boolean;
  /** True while a connection that was there is gone: what the page shows may be old. */
  readonly isLost: boolean;
}

/** Options of {@link whoIsHere}. */
export interface WhoIsHereOptions {
  /** How long `"connecting"` lasts before `isSlow`, in milliseconds. Default 2,500. */
  readonly slowAfterMs?: number;
  /**
   * Called once, with their id, when another user than the one whose page
   * this is signs in. Default: load the page again; nothing where there is
   * no page.
   */
  readonly onOtherUser?: (nextUserId: string) => void;
}

/** Who is here, now and from now on. */
export interface WhoIsHere {
  /** Who is here now. */
  current(): HereSnapshot;
  /**
   * Calls `listener` whenever that changes; returns the function that stops.
   * While anybody listens, a page whose user was signed out also asks the
   * server again when somebody comes back to it (`focus`,
   * `visibilitychange`), since they may have signed in in another tab. A page
   * that nobody was signed in on doesn't.
   */
  subscribe(listener: (here: HereSnapshot) => void): () => void;
}

const SLOW_AFTER_MS = 2500;

/** What of a page is used, each part only where there is one: not in Node, and not all of it in React Native. */
interface PageScope {
  readonly location?: { readonly reload?: () => void };
  readonly window?: Partial<Pick<Window, "addEventListener" | "removeEventListener">>;
  readonly document?: Partial<
    Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">
  >;
}

const scope = (): PageScope => globalThis as PageScope;

/** Calls `look` whenever somebody comes back to the page; returns the function that stops. */
function onReturn(look: () => void): () => void {
  const { window: view, document: page } = scope();
  view?.addEventListener?.("focus", look);
  page?.addEventListener?.("visibilitychange", look);
  return () => {
    view?.removeEventListener?.("focus", look);
    page?.removeEventListener?.("visibilitychange", look);
  };
}

/** What the states of a connection say, one after another. */
interface Memory {
  isOf(state: ConnectionState): HereStatus;
  /** Whose page it is, once somebody was here. */
  owner(): string | undefined;
  /** Who else came. */
  other(): string | undefined;
}

function createMemory(): Memory {
  let owner: string | undefined;
  let other: string | undefined;
  let isOut = false;
  return {
    isOf({ hello, refusal, status }) {
      if (refusal?.code === "PROTOCOL_MISMATCH") {
        return "too old";
      }
      const user = userOf(hello) ?? undefined;
      owner ??= user;
      other ??= user === owner ? undefined : user;
      if (other !== undefined) {
        return "somebody else";
      }
      // A hello that names nobody, or none to come. New attempts to connect don't change it, a user does
      const isNobody = hello !== null || status === "disconnected" || status === "refused";
      isOut = user === undefined && (isOut || isNobody);
      if (isOut) {
        return "signed out";
      }
      return user === undefined ? "connecting" : "signed in";
    },
    owner: () => owner,
    other: () => other,
  };
}

/** What a page shows for `state`, which `is` is for. */
function snapshotOf(is: HereStatus, state: ConnectionState, isSlow: boolean): HereSnapshot {
  const isIn = is === "signed in";
  return {
    is,
    userId: isIn ? (userOf(state.hello) ?? undefined) : undefined,
    isAdmin: isIn && Object.values(state.serviceAccess ?? {}).includes("Admin"),
    isSlow: is === "connecting" && isSlow,
    // Refused with a user still known: the server can't check who they are, and nobody asks again
    isLost:
      (isIn && state.status === "refused") || ((isIn || is === "connecting") && state.reconnecting),
  };
}

function isSame(a: HereSnapshot, b: HereSnapshot): boolean {
  return (
    a.is === b.is &&
    a.userId === b.userId &&
    a.isAdmin === b.isAdmin &&
    a.isSlow === b.isSlow &&
    a.isLost === b.isLost
  );
}

/** A timer that calls `onEnd` once it has run for `ms` without a stop. */
function timerOf(ms: number, onEnd: () => void): { runs(isOn: boolean): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    runs(isOn) {
      if (isOn) {
        timer ??= setTimeout(() => {
          timer = undefined;
          onEnd();
        }, ms);
      } else {
        clearTimeout(timer);
        timer = undefined;
      }
    },
  };
}

/** A page's look at its connection, whether or not somebody listens. */
interface Reader extends Pick<Memory, "owner" | "other"> {
  current(): HereSnapshot;
  /** True while a connection is on its way that nobody has called slow yet. */
  isWaiting(): boolean;
  /** Says that it has taken long, until somebody is known. */
  callSlow(): void;
}

function readerOf(connection: QuickdrawConnection): Reader {
  const memory = createMemory();
  let last: HereSnapshot | undefined;
  let isSlow = false;
  const isConnecting = (is: HereStatus): boolean =>
    is === "connecting" && connection.getState().status !== "idle";
  const current = (): HereSnapshot => {
    const state = connection.getState();
    const is = memory.isOf(state);
    isSlow &&= isConnecting(is);
    const next = snapshotOf(is, state, isSlow);
    last = last !== undefined && isSame(last, next) ? last : Object.freeze(next);
    return last;
  };
  return {
    current,
    isWaiting: () => isConnecting(current().is) && !isSlow,
    callSlow() {
      isSlow = true;
    },
    owner: memory.owner,
    other: memory.other,
  };
}

/**
 * Who is here, for a page: signed in, signed out, still connecting, too old
 * for the server, or somebody else than before. Make one for each
 * connection, before anything opens it, and keep it: it remembers whose page
 * this is.
 *
 * @example
 * const here = whoIsHere(connection);
 * const draw = () => {
 *   const { is, userId, isSlow } = here.current();
 *   if (is === "signed in") showPageOf(userId);
 *   else if (is === "signed out") showSignIn();
 *   else showWaiting({ isSlow });
 * };
 * here.subscribe(draw);
 * draw();
 */
export function whoIsHere(
  connection: QuickdrawConnection,
  options: WhoIsHereOptions = {},
): WhoIsHere {
  const { slowAfterMs = SLOW_AFTER_MS, onOtherUser = () => scope().location?.reload?.() } = options;
  if (!isTimeLimit(slowAfterMs)) {
    throw new TypeError(
      "whoIsHere: slowAfterMs must be a number of milliseconds, above 0 and at most 2^31 - 1",
    );
  }
  const reader = readerOf(connection);
  const { current } = reader;
  const listeners = new Set<{ readonly listener: (here: HereSnapshot) => void }>();
  /** What the listeners know. `current()` may have seen more already. */
  let told: HereSnapshot | undefined;
  let isOtherTold = false;
  let stop = (): void => undefined;

  const update = (): void => {
    const here = current();
    slowTimer.runs(reader.isWaiting());
    if (here !== told) {
      told = here;
      notifyEach(listeners, ({ listener }) => {
        // A listener before this one may have changed it, and then all have heard what is newer
        if (told === here) {
          listener(here);
        }
      });
    }
    const other = reader.other();
    if (other !== undefined && !isOtherTold) {
      isOtherTold = true;
      onOtherUser(other);
    }
  };

  const slowTimer = timerOf(slowAfterMs, () => {
    reader.callSlow();
    update();
  });

  /** Somebody came back to the page: who they are, a new socket says, with the cookie that the browser has now. */
  const look = (): void => {
    const { status } = connection.getState();
    const isSettled = status !== "connecting" && status !== "idle";
    const wasSomebodys = reader.owner() !== undefined && current().is === "signed out";
    if (isSettled && wasSomebodys && scope().document?.visibilityState !== "hidden") {
      connection.close();
      connection.open();
    }
  };

  const start = (): void => {
    const stops = [connection.subscribe(update), onReturn(look)];
    stop = () => {
      stops.forEach((end) => {
        end();
      });
      slowTimer.runs(false);
    };
    told = current();
    update();
  };

  // Whose page it is, when somebody is here already
  current();
  return Object.freeze({
    current,
    subscribe(listener: (here: HereSnapshot) => void): () => void {
      const entry = { listener };
      listeners.add(entry);
      if (listeners.size === 1) {
        start();
      }
      return () => {
        if (listeners.delete(entry) && listeners.size === 0) {
          stop();
        }
      };
    },
  });
}
