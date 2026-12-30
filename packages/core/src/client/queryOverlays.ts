// The overlays of a TanStack `QueryClient` (RFC 0003 section 11.4): one
// store (`optimistic.ts`) per client, over the collection scopes it caches,
// and when a mutation of TanStack's that failed takes its overlays back. A
// script's live store has overlays of its own, without any of this
// (`live/liveStore.ts`).
//
// React-free.

import { notifyManager, type QueryClient } from "@tanstack/react-query";
import { createOverlays, type OverlayStore, type StoreInternals } from "./optimistic";
import type { ScopeEvidence } from "./additions";

// For the hooks that show overlays (`queryHooks.ts` holds lint's ten imports).
export { NO_OVERLAYS } from "./noOverlays";
export type { OverlayView } from "./optimistic";

const stores = new WeakMap<QueryClient, StoreInternals>();

/** The store of `queryClient`, with what a mutation call does to it (`optimisticCall.ts`). */
export function storeOf(queryClient: QueryClient): StoreInternals {
  let store = stores.get(queryClient);
  if (store === undefined) {
    store = createOverlays((key) => queryClient.getQueryData(key));
    stores.set(queryClient, store);
  }
  return store;
}

/**
 * The overlay store of `queryClient`, made on first use. Code that shows
 * rows from somewhere other than a query hook (the live-data hooks, an app's
 * own cache) passes them through `applyOverlay`, and reports the revisions
 * it receives through `observe`.
 */
export function overlaysOf(queryClient: QueryClient): OverlayStore {
  return storeOf(queryClient);
}

/**
 * Drops every layer and every revision the overlay store of `queryClient`
 * holds, and tells its subscribers: the cache was emptied because another
 * user acts on the connection now (`session.ts`). A call still in flight
 * shows nothing more.
 */
export function resetOverlays(queryClient: QueryClient): void {
  stores.get(queryClient)?.reset();
}

/**
 * The state of scope `scope` of `collection` of `service` changed in the
 * cache of `queryClient`: its finished additions end when that state
 * accounts for them, because it holds the id their reply named (the
 * server's own copy is shown now), a delta just applied named it, or the
 * load just applied was sent after their call's reply (`readAt`) and so
 * would hold it if it were a member. Additions of calls in flight stay. The
 * live data's collection controllers settle a scope the same way, through
 * their host's overlays (`live/host.ts`).
 */
export function settleAdditions(
  queryClient: QueryClient,
  service: string,
  collection: string,
  scope: string,
  evidence: ScopeEvidence,
): void {
  stores.get(queryClient)?.settle(service, collection, scope, evidence);
}

/** What each `QueryClient`'s mutations hold back until their state turns to error, by their variables. */
const heldFailures = new WeakMap<QueryClient, Map<unknown, (() => void)[]>>();

/**
 * Runs `apply` when the mutation of `queryClient` called with `variables`
 * (that very value) turns to error, inside TanStack's notify batch of that
 * change: what the failure does to the overlays then shows in the render
 * that shows the mutation's error and `isPending` false (finding F8.3 of the
 * quickdraw-chat migration). The mutation function's call fails before
 * TanStack runs its `onError` and `onSettled` and then sets the state.
 */
export function applyWhenMutationFails(
  queryClient: QueryClient,
  variables: unknown,
  apply: () => void,
): void {
  let held = heldFailures.get(queryClient);
  if (held === undefined) {
    const byVariables = new Map<unknown, (() => void)[]>();
    held = byVariables;
    heldFailures.set(queryClient, byVariables);
    queryClient.getMutationCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "error") {
        return;
      }
      const { variables: failed } = event.mutation.state;
      const waiting = byVariables.get(failed);
      byVariables.delete(failed);
      for (const run of waiting ?? []) {
        // Queued in the batch the mutation's observers are told in: one render shows both.
        notifyManager.schedule(run);
      }
    });
  }
  held.set(variables, [...(held.get(variables) ?? []), apply]);
}
