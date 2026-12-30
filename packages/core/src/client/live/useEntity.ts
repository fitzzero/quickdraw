"use client";

// `qd.<service>.useEntity(id)` and `qd.<service>.useEntities(ids)` (RFC 0003
// sections 6, 11 and 11.5): rows of a service, live. Replaces 4.1's
// `useSubscription(serviceName, entryId)`
// (4.1 `src/client/useSubscription.ts:42-246`), which put a socket
// listener per row on the socket, merged updates in arrival order and loaded
// everything again after a reconnect.
//
// A row is subscribed while a mounted component holds it (`entityStore.ts`):
// ids asked for in one tick share one `qd:sub`, frames apply by revision, and
// a reconnect asks for each row again with the revision held, so an
// unchanged row is answered "not modified". The hooks show the row cached
// under `["qd", service, "e", id]`, as the subscriber's access tier sees it,
// with the overlays of optimistic mutations laid over it.

import { useQueries, useQuery, type QueryObserverResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";
import { entityKey } from "../keys";
import type { EntityEntry } from "./entities";
import type { EntitiesSnapshot, EntitySnapshot, Refreshable } from "./holding";
import { entryQuery, useLiveData, useOverlayView } from "./liveHooks";
import { shownEntities, shownRow } from "./shown";

/** Options of `useEntity` and `useEntities`. */
export interface UseEntityOptions {
  /**
   * `false` holds no subscription and shows nothing: `data` is `undefined`
   * (and `isLoading` false) even while the row is cached. Default `true`.
   */
  readonly enabled?: boolean;
}

/** What `qd.<service>.useEntity(id)` returns: what is shown of the row, and `refresh` to ask for it again. */
export interface UseEntityResult<Row> extends EntitySnapshot<Row>, Refreshable {}

/** What `qd.<service>.useEntities(ids)` returns: what is shown of the rows. */
export interface UseEntitiesResult<Row> extends EntitiesSnapshot<Row> {}

/** `qd.<service>.useEntity(id, options)`: row `id` of `service`, live. A `null` or empty id holds nothing. */
export function useEntity<Row>(
  service: string,
  id: string | null | undefined,
  options: UseEntityOptions = {},
): UseEntityResult<Row> {
  const { queryClient, live, awaiting } = useLiveData(`${service}.useEntity`);
  const rowId = typeof id === "string" ? id : "";
  const active = options.enabled !== false && rowId !== "";
  useEffect(
    () => (active ? live.entities.subscribe(service, [rowId]) : undefined),
    [live, service, rowId, active],
  );
  const refresh = useCallback(async (): Promise<void> => {
    if (active) {
      await live.entities.refresh(service, rowId);
    }
  }, [live, service, rowId, active]);
  const view = useOverlayView(queryClient, service);
  const { data: entry } = useQuery(entryQuery<EntityEntry<Row>>(entityKey(service, rowId)));
  // Disabled, or awaiting new credentials' hello, it shows nothing of what is cached.
  const held = active && !awaiting ? entry : undefined;
  return useMemo(
    () => ({ ...shownRow(held, view, active), refresh }),
    [held, view, active, refresh],
  );
}

const NO_ENTRIES: readonly undefined[] = Object.freeze([]);

/** The entries of `useQueries`' results: a stable function, so TanStack keeps its combined result while they do not change. */
function entriesOf<Row>(
  results: readonly QueryObserverResult<EntityEntry<Row> | null>[],
): (EntityEntry<Row> | null | undefined)[] {
  return results.map((result) => result.data);
}

/**
 * `qd.<service>.useEntities(ids, options)`: rows `ids` of `service`, live,
 * subscribed together (one `qd:sub` per 500 ids).
 */
export function useEntities<Row>(
  service: string,
  ids: readonly string[],
  options: UseEntityOptions = {},
): UseEntitiesResult<Row> {
  const { queryClient, live, awaiting } = useLiveData(`${service}.useEntities`);
  const joined = ids.map((id) => (typeof id === "string" ? id : "")).join("\u0000");
  const count = ids.length;
  const rowIds = useMemo(() => (count === 0 ? [] : joined.split("\u0000")), [joined, count]);
  const active = options.enabled !== false;
  useEffect(() => {
    const held = rowIds.filter((id) => id !== "");
    return active && held.length > 0 ? live.entities.subscribe(service, held) : undefined;
  }, [live, service, rowIds, active]);
  const view = useOverlayView(queryClient, service);
  const entries = useQueries({
    queries: rowIds.map((id) => entryQuery<EntityEntry<Row>>(entityKey(service, id))),
    combine: entriesOf<Row>,
  });
  // Disabled, or awaiting new credentials' hello, it shows nothing of what is cached.
  const held = active && !awaiting ? entries : NO_ENTRIES;
  return useMemo(() => shownEntities(rowIds, held, view, active), [rowIds, held, view, active]);
}
