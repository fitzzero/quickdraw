// `holdEntities(store, target, listener)` (RFC 0003 sections 6 and 11.5):
// several rows of a contract's entity, held in a script's live store
// (`liveStore.ts`) and shown together as `useEntities` shows them
// (`shown.ts`): the names and faces of whoever has written something, for
// example. Each row lives as one that `holdEntity` holds. `hold(ids)` holds
// other rows from then on: whoever stays keeps its subscription.
//
// React-free, and TanStack-free.

import type { ContractFacts } from "../../contract/facts";
import type { EntityOf } from "../../contract/infer";
import { entityKey } from "../keys";
import type { EntityEntry } from "./entities";
import { seenSource, type EntryPlace } from "./entryHolding";
import type { EntityContract } from "./holdEntity";
import {
  refreshingOf,
  type EntitiesSnapshot,
  type Holding,
  type HoldingSource,
  type Refreshable,
} from "./holding";
import { liveCacheOf, type LiveStore } from "./liveStore";
import { unlessSame } from "./same";
import { shownEntities } from "./shown";

/** What `holdEntities` holds: rows of a contract's entity. */
export interface HoldEntitiesTarget<C extends EntityContract> {
  readonly contract: C;
  /** The rows' ids. An empty one holds nothing, as in the hook. */
  readonly ids: readonly string[];
}

/** Several rows a script holds. */
export interface EntitiesHolding<Row> extends Holding<EntitiesSnapshot<Row>>, Refreshable {
  /**
   * Holds these rows from now on. Whoever is held already isn't asked for
   * again, and whoever is missing here is let go. `current()` shows them at
   * once, and the listener hears it a microtask later. After `release()` it
   * does nothing.
   */
  hold(ids: readonly string[]): void;
}

type Entries = readonly (EntityEntry | undefined)[];
type Shown = EntitiesSnapshot<unknown>;

/** The entries of rows `ids` of `service`, in that order: the same list while none of them changed. */
function placeOf(store: LiveStore, service: string, ids: readonly string[]): EntryPlace<Entries> {
  const cache = liveCacheOf(store);
  const keys = ids.map((id) => (id === "" ? undefined : entityKey(service, id)));
  let last: Entries | undefined;
  return {
    get(): Entries {
      const next = keys.map((key) =>
        key === undefined ? undefined : (cache.get(key) as EntityEntry | undefined),
      );
      if (last === undefined || next.some((entry, at) => entry !== last?.[at])) {
        last = next;
      }
      return last;
    },
    listen(changed: () => void): () => void {
      const stops = keys.flatMap((key) => (key === undefined ? [] : [cache.listen(key, changed)]));
      return () => {
        for (const stop of stops) {
          stop();
        }
      };
    },
  };
}

/**
 * Holds rows `target.ids` of `target.contract`'s entity in `store`, and calls
 * `listener` with what they show as that changes. They are asked for together
 * (one `qd:sub` per 500 ids). Throws a `TypeError` for a contract with no
 * entity.
 *
 * @example
 * const writers = holdEntities(live, { contract: user, ids }, ({ byId }) => {
 *   name.textContent = byId.get(authorId)?.name ?? "Someone";
 * });
 * writers.hold(newIds); // as soon as somebody else has written something
 */
export function holdEntities<C extends EntityContract>(
  store: LiveStore,
  target: HoldEntitiesTarget<C>,
  listener: (snapshot: EntitiesSnapshot<EntityOf<C>>) => void,
): EntitiesHolding<EntityOf<C>> {
  const contract: ContractFacts = target.contract;
  // Typed out, but a contract cast to it, or plain JavaScript, may still have none.
  if (contract.entity === undefined) {
    throw new TypeError(`holdEntities: ${contract.name} declares no entity`);
  }
  const { name } = contract;

  /** Subscribes rows `given`, and reads them. */
  const holdingRows = (given: readonly string[]): HoldingSource<Shown> => {
    // As in the hook, what is no id holds nothing.
    const ids = given.map((id: unknown) => (typeof id === "string" ? id : ""));
    const source = seenSource<Entries, Shown>(
      store,
      name,
      placeOf(store, name, ids),
      ({ entry, overlays }) => shownEntities(ids, entry ?? [], overlays),
    );
    const letGo = store.entities.subscribe(
      name,
      ids.filter((id) => id !== ""),
    );
    return { ...source, letGo };
  };

  let ids = [...target.ids];
  let rows = holdingRows(ids);
  let shown: Shown | undefined;
  /** Who listens, from its start to the release: `hold` moves it to the new rows. */
  let listening: { readonly changed: () => void; stop: () => void } | undefined;

  const holding = refreshingOf<Shown>(
    {
      connection: store.connection,
      read(): Shown {
        // Other rows may show the same, such as nothing yet: then it is no news.
        shown = unlessSame(shown, rows.read());
        return shown;
      },
      listen(changed: () => void): () => void {
        listening = { changed, stop: rows.listen(changed) };
        return () => {
          listening?.stop();
          listening = undefined;
        };
      },
      letGo: () => {
        rows.letGo();
      },
    },
    async () => {
      const asked = new Set(ids);
      await Promise.all([...asked].map((id) => store.entities.refresh(name, id)));
    },
    listener as (snapshot: Shown) => void,
  );

  return Object.freeze({
    ...holding,
    hold(next: readonly string[]): void {
      if (listening === undefined) {
        return;
      }
      const before = rows;
      ids = [...next];
      // The new ones first: whoever is in both is never let go of.
      rows = holdingRows(ids);
      listening.stop();
      listening.stop = rows.listen(listening.changed);
      before.letGo();
      listening.changed();
    },
  }) as EntitiesHolding<EntityOf<C>>;
}
