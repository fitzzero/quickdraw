// The items a refused call left (`onRefused: "keep"`, RFC 0003 section
// 11.4), as `useCollection` and `holdCollection` show them in `refused`:
// each with its error, `dismiss()` and `retry()`.
//
// - An item is one object from the refusal until it leaves `refused`, so a
//   scope that shows the same refused items shows the same objects.
// - `retry()` sends the call through whoever sent it (`Refusal.retry`): the
//   mutation hook (`mutation.ts`), or `mutationOf` (`mutationOf.ts`). Each
//   checks first that it still goes out as the user who made it
//   (`issuer.ts`).
//
// React-free, and TanStack-free.

import type { QuickdrawError } from "../protocol/errors";
import type { Addition } from "./additions";
import { isCheckRefusal } from "./issuer";
import type { RefusedAddition, StoreInternals } from "./optimistic";

/**
 * An item an optimistic update added with `onRefused: "keep"` whose call
 * the server refused (`useCollection().refused`, and `holdCollection`'s).
 */
export interface RefusedItem<Item> {
  /** The fields the update gave the item, with its own id or a provisional one. */
  readonly item: Item;
  /** Why the server refused the call. */
  readonly error: QuickdrawError;
  /** Forgets it: it leaves `refused`. */
  dismiss(): void;
  /**
   * Sends the same call again, through what sent it: it leaves `refused`,
   * and the update adds the item anew, `pending` while the call is in
   * flight. A mutation hook's `isPending`, `onSuccess`, `onError` and
   * `onSettled` follow the retry. Resolves once the call settles, and never
   * rejects: a refusal shows in `refused` again, one that stopped the call
   * before it was sent included (`CANCELLED`: its user changed, or new
   * credentials await their hello), unless the cache was emptied for another
   * user meanwhile. Called again before that call settled (a double click),
   * it waits for the same call and sends no second one. Send it only when
   * the call is idempotent (an id the client made, which the server keeps)
   * if its error left the outcome unknown (`isUnknownOutcome`).
   */
  retry(): Promise<void>;
}

/** No refused items. */
export const NONE_REFUSED: readonly RefusedItem<never>[] = Object.freeze([]);

/** The item of each refused addition, made when it is first shown. */
const items = new WeakMap<Addition, RefusedItem<unknown>>();

/** Sends the call of `addition`, refused in `store`, again (`RefusedItem.retry`). */
async function sendAgain(store: StoreInternals, addition: Addition): Promise<void> {
  const { service, collection, scope, refusal } = addition;
  const held = store
    .view(service)
    .refused(collection, scope)
    .some((each) => each.addition === addition);
  const generation = store.generation();
  store.dismiss(addition);
  try {
    await refusal?.retry();
  } catch (again) {
    // Refused again: shown in `refused` again, with the new error. Refused before it was sent
    // (its user changed), its update never added it anew: it goes back as it was, with that
    // error, unless the cache was emptied for someone else meanwhile.
    if (
      held &&
      refusal !== undefined &&
      isCheckRefusal(again) &&
      store.generation() === generation
    ) {
      const back = store.addItem(service, collection, scope, addition.item, true);
      store.refuse({ layers: [], additions: [back] }, { retry: refusal.retry, error: again });
    }
  }
}

function itemOf(
  store: StoreInternals,
  { item, error, addition }: RefusedAddition,
): RefusedItem<unknown> {
  let sending: Promise<void> | undefined;
  return {
    item,
    error,
    dismiss: () => {
      store.dismiss(addition);
    },
    retry: () => {
      sending ??= sendAgain(store, addition).finally(() => {
        sending = undefined;
      });
      return sending;
    },
  };
}

/** The refused additions of a scope of `store`, as the scope shows them. */
export function refusedItems(
  store: StoreInternals,
  refused: readonly RefusedAddition[],
): readonly RefusedItem<unknown>[] {
  if (refused.length === 0) {
    return NONE_REFUSED;
  }
  return refused.map((each) => {
    const made = items.get(each.addition) ?? itemOf(store, each);
    items.set(each.addition, made);
    return made;
  });
}
