"use client";

// `usePush(qd.pushService, { key })`: the switch for notifications (`pushOf.ts`) for React. It calls the methods of the typed
// client, so the mock of a test or a story answers them, and takes the server's address from the provider it renders under. A
// server renders nothing of a browser: until the page has come alive, `support` is `"checking"`, and nobody can press anything.

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { PushSubscriptionInput, TestPushResult } from "../contract/kits/pushSchemas";
import { useQuickdrawContext } from "./context";
import { createPushSwitch, type PushOptions, type PushSnapshot } from "./pushOf";

/** The service of the typed client that {@link usePush} switches: one of a contract with the methods of `push.contract`. */
export interface PushMembers {
  readonly subscribePush: { call(input: PushSubscriptionInput): Promise<unknown> };
  readonly unsubscribePush: { call(input: { readonly endpoint: string }): Promise<unknown> };
  /** Missing in a contract made with `test: false`. */
  readonly sendTestPush?: { call(): Promise<TestPushResult> };
}

/** What a server renders, and a page before it has come alive. */
const CHECKING: PushSnapshot = Object.freeze({
  support: "checking",
  isReady: false,
  isBlocked: false,
  isOn: false,
  isBusy: false,
  isTesting: false,
  toggle: Object.freeze({ on: false, onToggle: null }),
  sendTest: null,
  whyUnavailable: undefined,
  error: undefined,
  wrong: undefined,
});

/**
 * The switch for notifications in this browser: whether they're on, what a press does, and why there are none here or what
 * went wrong. It also registers the app's service worker. Two of them on one page show the same.
 *
 * @example
 * const { toggle, sendTest, wrong } = usePush(qd.pushService, { key: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY });
 * return (
 *   <label>
 *     <input
 *       type="checkbox"
 *       checked={toggle.on}
 *       disabled={toggle.onToggle === null}
 *       onChange={(event) => toggle.onToggle?.(event.target.checked)}
 *     />
 *     {wrong ?? "Notifications for new messages"}
 *   </label>
 * );
 */
export function usePush(service: PushMembers, options: PushOptions): PushSnapshot {
  const { connection } = useQuickdrawContext("usePush");
  const { key, apiUrl = connection.url, workerUrl } = options;
  const latest = useRef(options);
  const push = useMemo(() => {
    const { subscribePush, unsubscribePush, sendTestPush } = service;
    return createPushSwitch(
      {
        subscribePush: (input) => subscribePush.call(input),
        unsubscribePush: (input) => unsubscribePush.call(input),
        sendTestPush: sendTestPush && (() => sendTestPush.call()),
      },
      () => ({ ...latest.current, key, apiUrl, workerUrl }),
    );
  }, [service, key, apiUrl, workerUrl]);
  useEffect(() => {
    latest.current = options;
    // `why` may have other words by now
    push.tell();
  });
  return useSyncExternalStore(push.subscribe, push.current, () => CHECKING);
}
