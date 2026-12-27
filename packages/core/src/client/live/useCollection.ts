"use client";

// `qd.<service>.<collection>.useCollection(scope, options)` (RFC 0003
// sections 7, 11 and 11.5): one scope of a collection, live. Replaces 4.1's
// `useCollection(serviceName, collection, scopeId)`
// (4.1 `src/client/useCollection.ts:65-369`).
//
// Every component showing a scope shares its pipeline
// (`collectionController.ts`): one load, one page in flight, deltas applied
// by revision, a resume from the revision held after a reconnect, when the
// tab shows again after 30 s, and every 5 minutes. The hook shows the state
// cached under `["qd", service, "c", collection, scope]`:
//
// - `index`: the scope's members in order, one small row each (`id` and the
//   index fields), for a collection that declares `index`; with `view`, the
//   members the contract's view selects for the connection's user;
// - `items`: the items loaded among those members, in order. The first page
//   loads with the scope, `loadMore` loads the next, `loadItems(ids)` loads
//   chosen members, and `load: "all"` loads every page;
// - both with the overlays of optimistic mutations laid over them, and the
//   items they added (`cache.addItem`) in their place; `pending` names those
//   whose call is in flight, and `checking` those among them whose call's
//   outcome is unknown until the scope's next load says;
// - `refused`: the items added with `onRefused: "keep"` whose call the
//   server refused, with the error, until the app dismisses one or sends its
//   call again (finding F6.4 of the quickdraw-chat migration).

import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { collectionKey } from "../keys";
import type { CollectionController } from "./collectionController";
import type { IndexRow } from "./collectionIndex";
import type { CollectionEntry, CollectionTarget } from "./collectionLoads";
import type { CollectionSnapshot, ScopeActions } from "./holding";
import { entryQuery, useLiveData, useOverlayView, useRefusedItems, useUserId } from "./liveHooks";
import { shownRows, shownScope } from "./shown";
import { viewPredicate } from "./views";

/** Options of `useCollection`. */
export interface UseCollectionOptions<View extends string = string> {
  /** A view the collection's contract declares: only the members it selects for the connection's user are shown. */
  readonly view?: View;
  /** `"all"` loads every page of the scope, and keeps every item loaded as it changes. */
  readonly load?: "all";
  /**
   * The page size to ask for; above the collection's `maxLimit` it is
   * lowered (`clamped`). The first component to show a scope sets it.
   * Default: the collection's `limit`, or its `maxLimit` with `load: "all"`.
   */
  readonly limit?: number;
  /**
   * `false` holds no subscription and shows nothing: no items, no index, no
   * count (and `isLoading` false), even while the scope is cached. Default
   * `true`.
   */
  readonly enabled?: boolean;
}

/** What `useCollection` returns: what is shown of the scope, and what loads more of it. */
export interface UseCollectionResult<Item, Row>
  extends CollectionSnapshot<Item, Row>, ScopeActions {}

/** The actions of the controller held by `held`; they do nothing while none is held. */
function actionsOf(held: { readonly current: CollectionController | null }): ScopeActions {
  return {
    loadMore: async () => {
      await held.current?.loadMore();
    },
    loadItems: async (ids: readonly string[]) => {
      await held.current?.loadItems(ids);
    },
    refresh: async () => {
      await held.current?.refresh();
    },
  };
}

/** `qd.<service>.<collection>.useCollection(scope, options)`. A `null` or empty scope holds nothing. */
export function useCollection<Item, Row = IndexRow>(
  target: CollectionTarget,
  scope: string | null | undefined,
  options: UseCollectionOptions = {},
): UseCollectionResult<Item, Row> {
  const { connection, queryClient, live, awaiting } = useLiveData(
    `${target.service}.${target.collection}.useCollection`,
  );
  const scopeValue = typeof scope === "string" ? scope : "";
  const active = options.enabled !== false && scopeValue !== "";
  const loadAll = options.load === "all";
  const { limit } = options;
  const held = useRef<CollectionController | null>(null);
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    const holding = live.collections.subscribe(target, scopeValue, { limit, loadAll });
    held.current = holding.controller;
    return () => {
      held.current = null;
      holding.release();
    };
  }, [live, target, scopeValue, active, limit, loadAll]);
  const overlays = useOverlayView(queryClient, target.service);
  const userId = useUserId(connection);
  const { data: cached } = useQuery(
    entryQuery<CollectionEntry>(collectionKey(target.service, target.collection, scopeValue)),
  );
  // Disabled, or awaiting new credentials' hello, it shows nothing of what is cached.
  const entry = active && !awaiting ? cached : undefined;
  const predicate = viewPredicate(target.def, options.view);
  const state = entry?.state ?? null;
  const { collection, def } = target;
  const rows = useMemo(
    () => shownRows(state, overlays, { collection, def, scope: scopeValue, predicate, userId }),
    [state, overlays, collection, def, scopeValue, predicate, userId],
  );
  const refused = useRefusedItems(
    queryClient,
    overlays,
    collection,
    active && !awaiting ? scopeValue : "",
  );
  const actions = useMemo(() => actionsOf(held), []);
  return useMemo(
    () => ({ ...shownScope(entry, rows, refused, active), ...actions }),
    [entry, rows, refused, active, actions],
  ) as UseCollectionResult<Item, Row>;
}
