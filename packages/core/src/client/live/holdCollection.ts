// `holdCollection(store, target, listener)` (RFC 0003 sections 7 and 11.5):
// one scope of a contract's collection, held in a script's live store
// (`liveStore.ts`) and shown as `useCollection` shows it (`shown.ts`): its
// members (the index, filtered by `view` for the connection's user) and the
// items loaded, kept current by deltas and resumed by revision after a
// reconnect, with what the store's mutations (`../mutationOf.ts`) show at
// once, and the items they left refused. See `holding.ts` for when the
// listener is called.
//
// React-free, and TanStack-free.

import type { AnyContract } from "../../contract/defineContract";
import type { ContractFacts } from "../../contract/facts";
import type { CollectionName, IndexRowOf, ItemOf, ScopeOf, ViewName } from "../../contract/infer";
import { collectionKey } from "../keys";
import type { CollectionController, CollectionEntry } from "./collectionController";
import { entrySource } from "./entryHolding";
import {
  holdingOf,
  type CollectionHolding,
  type CollectionSnapshot,
  type ScopeActions,
} from "./holding";
import { liveOverlaysOf, type LiveStore } from "./liveStore";
import { shownRows, shownScope } from "./shown";
import { viewPredicate } from "./views";

/** What `holdCollection` holds: one scope of a contract's collection. */
export interface HoldCollectionTarget<C extends AnyContract, K extends CollectionName<C>> {
  readonly contract: C;
  readonly collection: K;
  /** The scope: a non-empty string. */
  readonly scope: ScopeOf<C, K>;
  /** A view the collection declares: only the members it selects for the connection's user show. */
  readonly view?: ViewName<C, K>;
  /** `"all"` loads every page of the scope, and keeps every item loaded as it changes. */
  readonly load?: "all";
  /**
   * The page size to ask for; above the collection's `maxLimit` it is
   * lowered (`clamped`). The first holder of a scope sets it. Default: the
   * collection's `limit`, or its `maxLimit` with `load: "all"`.
   */
  readonly limit?: number;
}

/** `controller`'s actions, which do nothing once the holding is released, as a hook's do once unmounted. */
function actionsOf(controller: CollectionController, released: () => boolean): ScopeActions {
  return {
    loadMore: async (): Promise<void> => {
      if (!released()) {
        await controller.loadMore();
      }
    },
    loadItems: async (ids: readonly string[]): Promise<void> => {
      if (!released()) {
        await controller.loadItems(ids);
      }
    },
    refresh: async (): Promise<void> => {
      if (!released()) {
        await controller.refresh();
      }
    },
  };
}

/**
 * Holds scope `target.scope` of `target.collection` in `store`, and calls
 * `listener` with what it shows as that changes. Throws a `TypeError` for a
 * collection the contract does not declare, or a scope that is not a
 * non-empty string.
 *
 * @example
 * const cards = holdCollection(live, { contract: task, collection: "board", scope: projectId }, (scope) => {
 *   if (scope.items.some((card) => card.status === "open")) cards.release();
 * });
 */
export function holdCollection<C extends AnyContract, K extends CollectionName<C>>(
  store: LiveStore,
  target: HoldCollectionTarget<C, K>,
  listener: (snapshot: CollectionSnapshot<ItemOf<C, K>, IndexRowOf<C, K>>) => void,
): CollectionHolding<ItemOf<C, K>, IndexRowOf<C, K>> {
  const { collection } = target;
  const contract: ContractFacts = target.contract;
  const scope: unknown = target.scope;
  const def = Object.hasOwn(contract.collections, collection)
    ? contract.collections[collection]
    : undefined;
  if (def === undefined) {
    throw new TypeError(`holdCollection: ${contract.name} declares no collection ${collection}`);
  }
  if (typeof scope !== "string" || scope === "") {
    throw new TypeError("holdCollection: scope must be a non-empty string");
  }
  const predicate = viewPredicate(def, target.view);
  const source = entrySource<CollectionEntry, CollectionSnapshot<unknown, unknown>>(
    store,
    collectionKey(contract.name, collection, scope),
    ({ entry, overlays, userId }) =>
      shownScope(
        entry,
        shownRows(entry?.state ?? null, overlays, { collection, def, scope, predicate, userId }),
        liveOverlaysOf(store).items(overlays.refused(collection, scope)),
      ),
  );
  const holding = store.collections.subscribe({ service: contract.name, collection, def }, scope, {
    limit: target.limit,
    loadAll: target.load === "all",
  });
  let released = false;
  const held = holdingOf(
    {
      ...source,
      letGo() {
        released = true;
        holding.release();
      },
    },
    listener as (snapshot: CollectionSnapshot<unknown, unknown>) => void,
  );
  return Object.freeze({
    current: held.current,
    release: held.release,
    ...actionsOf(holding.controller, () => released),
  }) as CollectionHolding<ItemOf<C, K>, IndexRowOf<C, K>>;
}
