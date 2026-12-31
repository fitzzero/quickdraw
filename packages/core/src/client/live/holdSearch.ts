// `holdSearch(store, { contract, method, scope }, listener)` (RFC 0003
// sections 11.5 and 12.2): the search kit's method without React, as
// somebody types. What `useSearch` is to a typed client, by the same rules
// (`searchResults.ts`). `type(text)` says what stands in the field: it is
// trimmed, and sent once it has stayed the same for `debounceMs`; a text
// shorter than the method's `minLength` sends nothing and shows nothing. What
// the searches bring is in `searches.ts`.
//
// React-free, and TanStack-free.

import type { AnyContract } from "../../contract/defineContract";
import type { ContractFacts } from "../../contract/facts";
import { targetOf } from "../callMethod";
import { holdingOf } from "./holding";
import type { LiveStore } from "./liveStore";
import { unlessSame } from "./same";
import { createSearches } from "./searches";
import {
  searchCall,
  searchTargetOf,
  shownSearch,
  textOf,
  whenPaused,
  type SearchTarget,
} from "./searchResults";
import type {
  HoldSearchTarget,
  SearchHolding,
  SearchItemOf,
  SearchName,
  SearchSnapshot,
} from "./searchTypes";

const NO_ITEMS: readonly never[] = Object.freeze([]);

/** The search `method` of `contract` runs; throws a `TypeError` for a method the search kit did not make. */
function searchOf(contract: ContractFacts, method: string): SearchTarget {
  const target = targetOf("holdSearch", contract, method);
  const definition = contract.methods[method];
  const search =
    definition === undefined ? undefined : searchTargetOf(target, definition, contract);
  if (search === undefined) {
    throw new TypeError(`holdSearch: ${contract.name}.${method} is no method of the search kit`);
  }
  return search;
}

/**
 * Holds a search in `store`, and calls `listener` with what it shows as that
 * changes: nothing until `type` is called with what somebody typed. For
 * another scope, hold another search. Throws a `TypeError` for a method the
 * search kit did not make.
 *
 * @example
 * const found = holdSearch(live, { contract: task, method: "search", scope: projectId }, ({ items, isLoading }) => {
 *   draw(items, isLoading);
 * });
 * field.addEventListener("input", () => found.type(field.value));
 */
export function holdSearch<C extends AnyContract, M extends SearchName<C>>(
  store: LiveStore,
  target: HoldSearchTarget<C, M>,
  listener: (snapshot: SearchSnapshot<SearchItemOf<C, M>>) => void,
): SearchHolding<SearchItemOf<C, M>> {
  const search = searchOf(target.contract, target.method);
  const { limit, debounceMs } = target;
  const scope = textOf(target.scope);
  const searches = createSearches(store, search, scope);
  const isLong = (text: string): boolean => text.length >= search.minLength;
  let typed = "";
  let settled = "";
  let stopPause: (() => void) | undefined;
  let released = false;
  let tell = (): void => undefined;
  const settle = (text: string): void => {
    settled = text;
    searches.send(isLong(text) ? searchCall(text, scope, limit) : undefined);
  };
  let shown: SearchSnapshot<unknown> | undefined;
  const held = holdingOf<SearchSnapshot<unknown>>(
    {
      connection: store.connection,
      read() {
        const { page, items, error, isAwaited } = searches.read();
        const isSearching = isLong(typed) && (settled !== typed || isAwaited);
        shown = unlessSame(
          shown,
          isLong(typed) && isLong(settled)
            ? shownSearch(items, page, isSearching, error)
            : shownSearch(NO_ITEMS, undefined, isSearching, null),
        );
        return shown;
      },
      listen(changed) {
        tell = changed;
        return searches.listen(changed);
      },
      letGo() {
        released = true;
        stopPause?.();
        searches.stop();
      },
    },
    listener as (snapshot: SearchSnapshot<unknown>) => void,
  );
  return Object.freeze({
    ...held,
    type(text: string): void {
      const next = textOf(text).trim();
      if (!released && next !== typed) {
        typed = next;
        stopPause?.();
        stopPause = whenPaused(typed, settled, debounceMs, settle);
        tell();
      }
    },
  }) as SearchHolding<SearchItemOf<C, M>>;
}
