// `whoIsHere` over a connection whose states the test sets one by one, with
// the test's clock and a page made up of what it uses of one. Over a real
// server: `test/client-core/whoIsHere.test.ts`.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HelloFrame } from "../protocol/version";
import {
  INITIAL_CONNECTION_STATE,
  type ConnectionState,
  type QuickdrawConnection,
} from "./connection";
import { whoIsHere, type HereSnapshot, type WhoIsHereOptions } from "./whoIsHere";

const helloOf = (userId: string | null): HelloFrame => ({ userId }) as unknown as HelloFrame;

/** What a state is as `userId`'s, or nobody's. */
const as = (
  userId: string | null,
  serviceAccess: Record<string, "Read" | "Admin"> = {},
): Partial<ConnectionState> => ({
  status: "connected",
  reconnecting: false,
  refusal: null,
  hello: helloOf(userId),
  serviceAccess,
});
const CONNECTING = { status: "connecting", reconnecting: false, refusal: null } as const;
/** What the connection says once the server has ended a session. */
const ENDED = { status: "disconnected", hello: null, serviceAccess: null } as const;

const nobody = { userId: undefined, isAdmin: false, isSlow: false, isLost: false };

/** A connection that is what the test says, and what a page heard of it. */
function pretend(options?: WhoIsHereOptions, first: Partial<ConnectionState> = {}) {
  let state: ConnectionState = { ...INITIAL_CONNECTION_STATE, ...first };
  const listeners = new Set<() => void>();
  const asked: string[] = [];
  const set = (patch: Partial<ConnectionState>): void => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => {
      listener();
    });
  };
  const connection = {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    open() {
      asked.push("open");
      set(CONNECTING);
    },
    close() {
      asked.push("close");
      set({ status: "idle", reconnecting: false });
    },
  } as unknown as QuickdrawConnection;
  const here = whoIsHere(connection, options);
  const heard: HereSnapshot[] = [];
  return {
    here,
    connection,
    set,
    asked,
    heard,
    listeners,
    hear: (now: HereSnapshot) => heard.push(now),
  };
}

/** A page: a window and a document that can say that somebody came back. */
function stubPage() {
  const view = new EventTarget();
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const reload = vi.fn();
  vi.stubGlobal("window", view);
  vi.stubGlobal("document", page);
  vi.stubGlobal("location", { reload });
  return {
    page,
    reload,
    focus: () => view.dispatchEvent(new Event("focus")),
    look: () => page.dispatchEvent(new Event("visibilitychange")),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("whoIsHere", () => {
  it("connects, says when that takes long, and then who is here", () => {
    const { here, set, heard, hear } = pretend();
    const stop = here.subscribe(hear);
    expect(here.current()).toEqual({ is: "connecting", ...nobody });
    // Nobody waits for a connection that isn't open
    expect(vi.getTimerCount()).toBe(0);
    set(CONNECTING);
    vi.advanceTimersByTime(2499);
    expect(heard).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(heard).toEqual([{ is: "connecting", ...nobody, isSlow: true }]);
    set({ status: "connected" });
    expect(heard).toHaveLength(1);
    set(as("ada"));
    expect(here.current()).toEqual({ is: "signed in", ...nobody, userId: "ada" });
    expect(heard).toHaveLength(2);
    stop();
  });

  it("has no timer once somebody is known, the app closes the connection, or nobody listens", () => {
    const { here, connection, set, hear } = pretend({ slowAfterMs: 100 });
    const stop = here.subscribe(hear);
    connection.open();
    expect(vi.getTimerCount()).toBe(1);
    connection.close();
    expect(vi.getTimerCount()).toBe(0);
    connection.open();
    vi.advanceTimersByTime(100);
    expect(here.current().isSlow).toBe(true);
    connection.close();
    expect(here.current().isSlow).toBe(false);
    connection.open();
    expect(vi.getTimerCount()).toBe(1);
    stop();
    expect(vi.getTimerCount()).toBe(0);
    const again = here.subscribe(hear);
    expect(vi.getTimerCount()).toBe(1);
    set(as("ada"));
    expect(vi.getTimerCount()).toBe(0);
    again();
  });

  it("gives the same object until something changes, and tells each listener only then", () => {
    const { here, set, listeners } = pretend();
    const [first, second] = [vi.fn(), vi.fn()];
    const stopFirst = here.subscribe(first);
    const stopSecond = here.subscribe(second);
    expect(listeners.size).toBe(1);
    set(as("ada"));
    const known = here.current();
    set({ backoff: { query: 1 } });
    set({ hello: helloOf("ada") });
    expect(here.current()).toBe(known);
    expect([first.mock.calls, second.mock.calls]).toEqual([[[known]], [[known]]]);
    stopFirst();
    stopFirst();
    set({ status: "connecting", reconnecting: true });
    expect([first, second].map(({ mock }) => mock.calls.length)).toEqual([1, 2]);
    stopSecond();
    expect(listeners.size).toBe(0);
  });

  it("tells each listener in order when one of them changes it", () => {
    const { here, set, heard, hear } = pretend();
    const first: string[] = [];
    const stopFirst = here.subscribe(({ is }) => {
      first.push(is);
      if (is === "signed in") {
        set(ENDED);
      }
    });
    const stop = here.subscribe(hear);
    set(as("ada"));
    expect(first).toEqual(["signed in", "signed out"]);
    // The first one's change was over before the second one's turn
    expect(heard).toEqual([{ is: "signed out", ...nobody }]);
    expect(heard.at(-1)).toBe(here.current());
    stopFirst();
    stop();
  });

  it("tells a listener what another reader has seen first", () => {
    const { here, connection, set, hear, heard } = pretend();
    connection.subscribe(() => here.current());
    const stop = here.subscribe(hear);
    set(as("ada"));
    expect(heard).toEqual([here.current()]);
    stop();
  });

  it("knows an admin by a grant of any service, and hears when it goes", () => {
    const { here, set } = pretend({}, as("ada", { task: "Read" }));
    expect(here.current().isAdmin).toBe(false);
    set({ serviceAccess: { task: "Read", user: "Admin" } });
    expect(here.current().isAdmin).toBe(true);
    set({ serviceAccess: {} });
    expect(here.current().isAdmin).toBe(false);
  });

  it("says that the line is lost, and still who is here", () => {
    const { here, set } = pretend({}, as("ada"));
    set({ status: "connecting", reconnecting: true });
    expect(here.current()).toEqual({ is: "signed in", ...nobody, userId: "ada", isLost: true });
    set(as("ada"));
    expect(here.current().isLost).toBe(false);
    // The server couldn't check who they are, and the connection has given up
    set({ status: "refused", refusal: { code: "INTERNAL" } });
    expect(here.current()).toMatchObject({ is: "signed in", userId: "ada", isLost: true });
  });

  it.each([
    ["a hello that names nobody", as(null)],
    ["a session that the server ended", ENDED],
    ["credentials that it refuses", { status: "refused", refusal: { code: "UNAUTHENTICATED" } }],
  ] as const)("is signed out after %s", (_, state) => {
    const { here, set } = pretend();
    set(CONNECTING);
    set(state);
    expect(here.current()).toEqual({ is: "signed out", ...nobody });
  });

  it("is too old for a server with another protocol", () => {
    const { here, set } = pretend({}, as("ada"));
    set({ status: "refused", refusal: { code: "PROTOCOL_MISMATCH", expected: 6 } });
    expect(here.current()).toEqual({ is: "too old", ...nobody });
  });

  it("refuses a time that is none", () => {
    expect(() => pretend({ slowAfterMs: 0 })).toThrow("whoIsHere: slowAfterMs must be");
  });
});

describe("somebody whose session ends", () => {
  it("stays signed out through each attempt to connect, and the page doesn't load again", () => {
    const { reload } = stubPage();
    const { here, set, hear, heard } = pretend({}, as("ada"));
    const stop = here.subscribe(hear);
    set(ENDED);
    set(CONNECTING);
    set({ status: "connected" });
    set({ status: "connecting", reconnecting: true });
    expect(heard).toEqual([{ is: "signed out", ...nobody }]);
    set(as("ada"));
    expect(heard.at(-1)).toEqual({ is: "signed in", ...nobody, userId: "ada" });
    expect(reload).not.toHaveBeenCalled();
    stop();
  });

  it("is asked for again when they come back to the page", () => {
    const page = stubPage();
    const { here, set, asked, hear } = pretend({}, as("ada"));
    const stop = here.subscribe(hear);
    page.focus();
    expect(asked).toEqual([]);
    set(ENDED);
    page.page.visibilityState = "hidden";
    page.look();
    expect(asked).toEqual([]);
    page.page.visibilityState = "visible";
    page.look();
    // Both events come at once, and the connection is on its way by the second
    page.focus();
    expect(asked).toEqual(["close", "open"]);
    set(as(null));
    page.focus();
    expect(asked).toHaveLength(4);
    set(as("ada"));
    page.focus();
    expect(asked).toHaveLength(4);
    set(ENDED);
    stop();
    page.focus();
    page.look();
    expect(asked).toHaveLength(4);
  });

  it("isn't asked for when nobody was here, or the app closed the connection itself", () => {
    const page = stubPage();
    const visitor = pretend({}, as(null));
    const closed = pretend({}, as("ada"));
    const stops = [visitor, closed].map(({ here, hear }) => here.subscribe(hear));
    closed.set(ENDED);
    closed.connection.close();
    page.focus();
    expect([visitor.asked, closed.asked]).toEqual([[], ["close"]]);
    stops.forEach((stop) => {
      stop();
    });
  });
});

describe("somebody else on the same page", () => {
  it("sees nothing of it, and it loads again, once", () => {
    const { reload } = stubPage();
    const { here, set, hear, heard } = pretend({}, as("ada", { user: "Admin" }));
    const stop = here.subscribe(hear);
    set(as("bo", { user: "Admin" }));
    expect(heard).toEqual([{ is: "somebody else", ...nobody }]);
    set({ status: "connecting", reconnecting: true });
    set(as("cleo"));
    set(as("ada"));
    expect(heard).toHaveLength(1);
    expect(reload).toHaveBeenCalledTimes(1);
    stop();
  });

  it("is told to the app instead, also after a sign-out and when nobody listened", () => {
    const { reload } = stubPage();
    const onOtherUser = vi.fn();
    const { here, set, hear } = pretend({ onOtherUser }, as("ada"));
    set(ENDED);
    set(as("bo"));
    expect(here.current().is).toBe("somebody else");
    expect(onOtherUser).not.toHaveBeenCalled();
    here.subscribe(hear)();
    here.subscribe(hear)();
    expect(onOtherUser.mock.calls).toEqual([["bo"]]);
    expect(reload).not.toHaveBeenCalled();
  });

  it("does nothing where there is no page", () => {
    const { here, set, hear, heard } = pretend({}, as("ada"));
    const stop = here.subscribe(hear);
    set(as("bo"));
    expect(heard).toHaveLength(1);
    stop();
  });

  it("is the first one when only a visitor was here before", () => {
    const { reload } = stubPage();
    const { here, set, hear } = pretend({}, as(null));
    const stop = here.subscribe(hear);
    set(as("ada"));
    expect(here.current()).toMatchObject({ is: "signed in", userId: "ada" });
    expect(reload).not.toHaveBeenCalled();
    stop();
  });
});
