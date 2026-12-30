// What a collection scope and a row show (RFC 0003 sections 7.5, 11.4 and
// 11.5): the entry the live stores keep of it, with the overlays of
// optimistic mutations laid over it. The hooks (`useCollection.ts`,
// `useEntity.ts`) and a live store's holdings (`holdCollection.ts`,
// `holdEntity.ts`, `holdEntities.ts`) show exactly this, so an edit, an added item or a refused
// one looks the same to both.
//
// Pure functions, React-free, and TanStack-free.

import type { CollectionFacts } from "../../contract/facts";
import type { QuickdrawError } from "../../protocol/errors";
import type { OverlayView } from "../optimistic";
import type { RefusedItem } from "../refused";
import type { CollectionEntry } from "./collectionLoads";
import type { CollectionState } from "./collectionStore";
import { EMPTY_ENTITY, type EntityEntry } from "./entities";
import type { CollectionSnapshot, EntitiesSnapshot, EntitySnapshot } from "./holding";
import { showCollection, type CollectionView, type RowPredicate } from "./views";

const NO_IDS: ReadonlySet<string> = new Set();

/** The rows shown of a scope, and the ids among them of additions whose call is in flight, or of unknown outcome. */
export interface ShownRows extends CollectionView<{ readonly id: string }> {
  readonly pending: ReadonlySet<string>;
  readonly checking: ReadonlySet<string>;
}

const NO_ROWS: ShownRows = Object.freeze({
  items: [],
  index: undefined,
  byId: new Map<string, never>(),
  pending: NO_IDS,
  checking: NO_IDS,
});

/** The scope whose rows are shown, through which view, and to whom. */
export interface ShownScope {
  readonly collection: string;
  readonly def: CollectionFacts;
  readonly scope: string;
  readonly predicate: RowPredicate | undefined;
  readonly userId: string | null;
}

/** The rows `state` shows of `shown`'s scope under `overlays`: none before its first load. */
export function shownRows(
  state: CollectionState | null,
  overlays: OverlayView,
  { collection, def, scope, predicate, userId }: ShownScope,
): ShownRows {
  if (state === null) {
    return NO_ROWS;
  }
  const added = overlays.added(collection, scope);
  const view = showCollection(state, {
    view: predicate,
    who: { userId: userId ?? "" },
    overlay: (row) => overlays.apply(row, { collection }),
    added: added.map((addition) => addition.item),
    shape: def,
  });
  const sending = added.filter((addition) => addition.pending && view.byId.has(addition.item.id));
  const unknown = sending.filter((addition) => addition.unknown);
  return {
    ...view,
    pending: sending.length === 0 ? NO_IDS : new Set(sending.map((addition) => addition.item.id)),
    checking: unknown.length === 0 ? NO_IDS : new Set(unknown.map((addition) => addition.item.id)),
  };
}

/** What is shown of a scope: `entry`'s rows, its refused items, and where its loads stand. */
export function shownScope(
  entry: CollectionEntry | null | undefined,
  { items, pending, checking, index, byId }: ShownRows,
  refused: readonly RefusedItem<unknown>[],
  active = true,
): CollectionSnapshot<unknown, unknown> {
  const state = entry?.state ?? null;
  const error = entry?.error ?? null;
  return {
    items,
    pending,
    checking,
    refused,
    index,
    byId,
    totalCount: state?.totalCount ?? null,
    hasMore: (state?.nextCursor ?? null) !== null,
    clamped: state?.clamped ?? false,
    indexTruncated: state?.indexTruncated ?? false,
    isLoading: active && state === null && error === null,
    isLoadingMore: entry?.loadingMore ?? false,
    error,
  };
}

/** What is shown of a row: `entry`'s, under `overlays`. */
export function shownRow<Row>(
  entry: EntityEntry<Row> | null | undefined,
  overlays: OverlayView,
  active = true,
): EntitySnapshot<Row> {
  const held = entry ?? (EMPTY_ENTITY as EntityEntry<Row>);
  const data =
    held.data === undefined ? undefined : overlays.apply(held.data, { readAt: held.readAt });
  return {
    data,
    isLoading: active && held.data === undefined && !held.removed && held.error === null,
    isRemoved: held.removed || (held.data !== undefined && data === undefined),
    error: held.error,
  };
}

/** What is shown of rows `ids`, in that order: `entries`' ones, under `overlays`. An empty id shows nothing. */
export function shownEntities<Row>(
  ids: readonly string[],
  entries: readonly (EntityEntry<Row> | null | undefined)[],
  overlays: OverlayView,
  active = true,
): EntitiesSnapshot<Row> {
  const data: (Row | undefined)[] = [];
  const byId = new Map<string, Row>();
  const errors = new Map<string, QuickdrawError>();
  let isLoading = false;
  for (const [position, id] of ids.entries()) {
    const row = shownRow(entries[position], overlays, active && id !== "");
    data.push(row.data);
    if (row.data !== undefined) {
      byId.set(id, row.data);
    }
    if (row.error !== null) {
      errors.set(id, row.error);
    }
    isLoading ||= row.isLoading;
  }
  return { data, byId, isLoading, error: errors.values().next().value ?? null, errors };
}
