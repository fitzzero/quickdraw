// What `useSearch` and `holdSearch` send and show (RFC 0003 section 12.2):
// the rules of both, free of React.
//
// What is typed is sent once it has stayed the same for a while
// (`whenPaused`). A method the search kit made gets `useSearch` on its member (`members.ts`)
// with what the contract says about it: how long a query must be, and the
// collection its results are items of, when it keeps to a collection's
// scopes and its item is that collection's item. A page the server marks
// with `rev` holds exactly the items that collection's subscribers receive:
// while somebody holds that scope (`useCollection`, `holdCollection`), the results are kept in
// its state (`CollectionHub.keep`) and shown as that state holds them, so the
// scope's deltas keep them current, and a result the state has removed since
// is left out. Otherwise a result shows as the page has it. Overlays of
// optimistic mutations are laid over every result, as over a collection's
// items.

import type { ContractFacts, MethodFacts } from "../../contract/facts";
import { searchMarkOf, type SearchMark } from "../../contract/kits/marks";
import type { SearchPage } from "../../contract/kits/searchSchemas";
import type { QuickdrawError } from "../../protocol/errors";
import type { MethodTarget } from "../members";
import type { OverlayView } from "../optimistic";
import type { CollectionEntry } from "./collectionLoads";
import type { CollectionHub } from "./collections";
import type { CollectionState } from "./collectionState";
import type { SearchSnapshot } from "./searchTypes";

/** How long typing must pause before a search is sent, by default. */
export const SEARCH_DEBOUNCE_MS = 200;

/** A method the search kit made, as `useSearch` runs it. */
export interface SearchTarget extends MethodTarget {
  /** How long a query must be, once trimmed, to be sent. */
  readonly minLength: number;
  /** The collection whose items the results are, when they are: its scopes' states keep them live. */
  readonly collection: string | undefined;
}

/** What a call of a search passes: `{ q, scope?, limit? }`. */
export interface SearchCall {
  readonly q: string;
  readonly scope?: string;
  readonly limit?: number;
}

/** The projection a search's results are: `"entity"`, a projection's name, or `undefined` for none of the contract's. */
function itemName(contract: ContractFacts, spec: SearchMark): string | undefined {
  if (spec.item === undefined || spec.item === contract.entity) {
    return "entity";
  }
  return Object.entries(contract.projections).find(([, schema]) => schema === spec.item)?.[0];
}

/** The collection a search's results are items of: its scope collection, when its item is the search's. */
function liveCollection(contract: ContractFacts, spec: SearchMark): string | undefined {
  const { scope } = spec;
  if (scope === undefined || !Object.hasOwn(contract.collections, scope)) {
    return undefined;
  }
  return contract.collections[scope]?.item === itemName(contract, spec) ? scope : undefined;
}

/** The search `target` runs, when the search kit made its method; `undefined` for any other. */
export function searchTargetOf(
  target: MethodTarget,
  definition: MethodFacts,
  contract: ContractFacts,
): SearchTarget | undefined {
  const spec = searchMarkOf(definition);
  if (spec === undefined || target.kind !== "query") {
    return undefined;
  }
  return Object.freeze({
    ...target,
    minLength: spec.minLength,
    collection: liveCollection(contract, spec),
  });
}

/** The input of a search for `q`, in `scope` (none when empty), of `limit` results (the server's default when absent). */
export function searchCall(q: string, scope: string, limit: number | undefined): SearchCall {
  return {
    q,
    ...(scope === "" ? {} : { scope }),
    ...(limit === undefined ? {} : { limit }),
  };
}

/** `value` when it is text, else none: what an app hands over as a scope or as what was typed. */
export function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Calls `settle` with `typed` once `delayMs` have passed, unless that is what
 * settled last, or the function it returns is called first: more was typed.
 */
export function whenPaused(
  typed: string,
  settled: string,
  delayMs: number | undefined,
  settle: (text: string) => void,
): (() => void) | undefined {
  if (typed === settled) {
    return undefined;
  }
  const timer = setTimeout(settle, delayMs ?? SEARCH_DEBOUNCE_MS, typed);
  return () => {
    clearTimeout(timer);
  };
}

/** The state of the scope the results are items of, `entry`'s, while somebody holds the scope; `null` otherwise. */
export function heldScope(
  collections: CollectionHub,
  { service, collection }: SearchTarget,
  scope: string,
  entry: CollectionEntry | null | undefined,
): CollectionState | null {
  return collection !== undefined && scope !== "" && collections.holds(service, collection, scope)
    ? (entry?.state ?? null)
    : null;
}

/** Keeps the items of `page`, a search's answer, in the held scope they are items of, whose deltas then keep them current. */
export function keepResults(
  collections: CollectionHub,
  { service, collection }: SearchTarget,
  scope: string,
  page: SearchPage<unknown> | undefined,
): void {
  if (page?.rev !== undefined && collection !== undefined) {
    collections.keep(service, collection, scope, page.items, page.rev);
  }
}

/** What is shown of a search: `items` of `page`, the last one to show. */
export function shownSearch<Item>(
  items: readonly Item[],
  page: SearchPage<unknown> | undefined,
  isSearching: boolean,
  error: QuickdrawError | null,
): SearchSnapshot<Item> {
  return {
    items,
    hasMore: (page?.nextCursor ?? null) !== null,
    isSearching,
    isLoading: isSearching && page === undefined,
    error,
  };
}

const NO_RESULTS: readonly never[] = Object.freeze([]);

/** `item` as `state` holds it: its item there, `undefined` once `state` removed it, else `item` itself. */
function heldItem<Item>(item: Item, state: CollectionState | null): Item | undefined {
  const id = (item as { readonly id?: unknown }).id;
  if (state === null || typeof id !== "string") {
    return item;
  }
  const held = state.byId.get(id);
  if (held !== undefined) {
    return held as Item;
  }
  return state.removed.has(id) ? undefined : item;
}

/**
 * The results `page` shows, in its order: as `state` holds them when the
 * page's items are its collection's (`rev`) and `state` is the held scope's
 * state, else as the page has them; each with the overlays of `view`.
 * `collection` names the collection whose `patchItem` layers apply.
 */
export function shownResults<Item>(
  page: SearchPage<Item> | undefined,
  state: CollectionState | null,
  view: OverlayView,
  collection: string | undefined,
): readonly Item[] {
  if (page === undefined) {
    return NO_RESULTS;
  }
  const through = page.rev === undefined ? null : state;
  const options = through === null ? {} : { collection };
  const shown: Item[] = [];
  for (const item of page.items) {
    const row = heldItem(item, through);
    const overlaid = row === undefined ? undefined : view.apply(row, options);
    if (overlaid !== undefined) {
      shown.push(overlaid);
    }
  }
  return shown;
}
