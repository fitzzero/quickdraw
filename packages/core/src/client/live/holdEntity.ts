// `holdEntity(store, target, listener)` (RFC 0003 sections 6 and 11.5): one
// row of a contract's entity, held in a script's live store
// (`liveStore.ts`) and shown as `useEntity` shows it (`shown.ts`): loaded
// with `qd:sub`, kept current by the server's frames, resumed by revision
// after a reconnect, and asked for again by `refresh`, with the edits of the
// store's mutations (`../mutationOf.ts`) laid over it. See `holding.ts` for
// when the listener is called.
//
// React-free, and TanStack-free.

import type { AnyContract, RowSchema } from "../../contract/defineContract";
import type { ContractFacts } from "../../contract/facts";
import type { EntityOf } from "../../contract/infer";
import { entityKey } from "../keys";
import type { EntityEntry } from "./entities";
import { entrySource } from "./entryHolding";
import { refreshingOf, type EntityHolding, type EntitySnapshot } from "./holding";
import type { LiveStore } from "./liveStore";
import { shownRow } from "./shown";

/** A contract that declares an entity: what `holdEntity` takes. */
export type EntityContract = AnyContract & { readonly entity: RowSchema };

/** What `holdEntity` holds: one row of a contract's entity. */
export interface HoldEntityTarget<C extends EntityContract> {
  readonly contract: C;
  /** The row's id: a non-empty string. */
  readonly id: string;
}

/**
 * Holds row `target.id` of `target.contract`'s entity in `store`, and calls
 * `listener` with what it shows as that changes. Throws a `TypeError` for a
 * contract with no entity, or an id that is not a non-empty string.
 *
 * @example
 * const row = holdEntity(live, { contract: task, id }, (shown) => {
 *   if (shown.data?.status === "done") row.release();
 * });
 */
export function holdEntity<C extends EntityContract>(
  store: LiveStore,
  target: HoldEntityTarget<C>,
  listener: (snapshot: EntitySnapshot<EntityOf<C>>) => void,
): EntityHolding<EntityOf<C>> {
  const contract: ContractFacts = target.contract;
  const id: unknown = target.id;
  // Typed out, but a contract cast to it, or plain JavaScript, may still have none.
  if (contract.entity === undefined) {
    throw new TypeError(`holdEntity: ${contract.name} declares no entity`);
  }
  if (typeof id !== "string" || id === "") {
    throw new TypeError("holdEntity: id must be a non-empty string");
  }
  const source = entrySource<EntityEntry, EntitySnapshot<unknown>>(
    store,
    entityKey(contract.name, id),
    ({ entry, overlays }) => shownRow(entry, overlays),
  );
  const release = store.entities.subscribe(contract.name, [id]);
  return refreshingOf(
    { ...source, letGo: release },
    async () => {
      await store.entities.refresh(contract.name, id);
    },
    listener as (snapshot: EntitySnapshot<unknown>) => void,
  ) as EntityHolding<EntityOf<C>>;
}
