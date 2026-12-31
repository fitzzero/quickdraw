// The searches of one `holdSearch` (`holdSearch.ts`; RFC 0003 section 12.2),
// one after the other, in one scope: which page to show, and what a held
// scope makes of it.
//
// - Each is a query of the live store (`queries.ts`), let go of once the next
//   is sent: one still on its way is cancelled (`qd:cancel`), and the server
//   stops it.
// - While one is on its way, the last page a search before it brought stays.
//   It goes when that search is refused, or the session empties the cache:
//   another user never sees it.
// - While somebody holds the scope the results are items of
//   (`holdCollection`), an answer is kept in its state, and shown as that
//   holds it (`searchResults.ts`).
//
// React-free, and TanStack-free.

import type { SearchPage } from "../../contract/kits/searchSchemas";
import type { QuickdrawError } from "../../protocol/errors";
import { collectionKey } from "../keys";
import type { CollectionEntry } from "./collectionLoads";
import type { CollectionState } from "./collectionState";
import { seenSource } from "./entryHolding";
import type { HeldQuery } from "./heldQuery";
import { liveCacheOf, liveSessionOf, type LiveStore } from "./liveStore";
import { queriesOf } from "./queries";
import {
  heldScope,
  keepResults,
  shownResults,
  type SearchCall,
  type SearchTarget,
} from "./searchResults";

type Page = SearchPage<unknown>;

/** What is known of the search sent last. */
interface Found {
  /** What the server answered it. */
  readonly answer: Page | undefined;
  /** The page to show: its answer, or until there is one, the last page of a search before it. */
  readonly page: Page | undefined;
  readonly error: QuickdrawError | null;
  /** True while an answer is on its way, or none could be asked for yet. */
  readonly isAwaited: boolean;
  /** The state of the scope, while somebody holds it. */
  readonly scope: CollectionState | null;
}

const NOTHING_FOUND: Found = Object.freeze({
  answer: undefined,
  page: undefined,
  error: null,
  isAwaited: true,
  scope: null,
});

/** What the searches show, whatever is typed meanwhile. */
export interface ShownFound extends Pick<Found, "page" | "error" | "isAwaited"> {
  readonly items: readonly unknown[];
}

/** The searches of one holding. */
export interface Searches {
  /** Sends a search in the place of the one before; `undefined` only lets go of that one. */
  send(call: SearchCall | undefined): void;
  /** What they show: the same object while nothing in it changed. */
  read(): ShownFound;
  /** Calls `changed` whenever `read` may return something else; returns the unsubscribe function. */
  listen(changed: () => void): () => void;
  stop(): void;
}

/** One search that was sent. */
interface Sent {
  readonly query: HeldQuery;
  letGo(): void;
}

/** Sends `search` with `call`; `changed` hears of its answers. */
function sendOne(
  store: LiveStore,
  search: SearchTarget,
  call: SearchCall,
  changed: () => void,
): Sent {
  // Asked again when another holding has it already: that answer may be old.
  const { entry: query, release } = queriesOf(store).hold(search, call, true);
  const stop = query.listen(changed);
  return {
    query,
    letGo() {
      stop();
      release();
    },
  };
}

/** The searches of `search` in `scope` (every row the user can read when empty), over `store`. */
export function createSearches(store: LiveStore, search: SearchTarget, scope: string): Searches {
  const cache = liveCacheOf(store);
  const { collections } = store;
  const scopeKey = collectionKey(search.service, search.collection ?? "", scope);
  let sent: Sent | undefined;
  let last: { readonly query: HeldQuery; readonly page: Page } | undefined;
  let kept: Pick<Found, "answer"> & { readonly isLoaded: boolean } = {
    answer: undefined,
    isLoaded: false,
  };
  let tell = (): void => undefined;

  const found = (): Found => {
    if (sent === undefined) {
      return NOTHING_FOUND;
    }
    const { answered, data, error } = sent.query.get();
    const answer = answered ? (data as Page) : undefined;
    const isUnknown = !answered && error === null;
    return {
      answer,
      page: isUnknown ? last?.page : answer,
      error,
      isAwaited: isUnknown || sent.query.isReading(),
      scope: heldScope(collections, search, scope, cache.get(scopeKey) as CollectionEntry),
    };
  };
  /** Something `found` reads has changed: an answer came or went, or the scope's state did. */
  const changed = (): void => {
    const { answer, scope: state } = found();
    if (sent !== undefined && answer !== undefined) {
      last = { query: sent.query, page: answer };
    } else if (last?.query === sent?.query) {
      // Taken away again: it was refused.
      last = undefined;
    }
    const isLoaded = state !== null;
    if (kept.answer !== answer || kept.isLoaded !== isLoaded) {
      kept = { answer, isLoaded };
      if (isLoaded) {
        keepResults(collections, search, scope, answer);
      }
    }
    tell();
  };
  const source = seenSource<Found, ShownFound>(
    store,
    search.service,
    {
      get: found,
      listen(told) {
        tell = told;
        return cache.listen(scopeKey, changed);
      },
    },
    ({ entry: { page, error, isAwaited, scope: state } = NOTHING_FOUND, overlays }) => ({
      page,
      items: shownResults(page, state, overlays, search.collection),
      error,
      isAwaited,
    }),
  );
  const stopSession = liveSessionOf(store).onHello(({ switched }) => {
    if (switched) {
      last = undefined;
      tell();
    }
  });
  return {
    send(call) {
      const before = sent;
      sent = call === undefined ? undefined : sendOne(store, search, call, changed);
      before?.letGo();
      changed();
    },
    read: source.read,
    listen: source.listen,
    stop() {
      stopSession();
      sent?.letGo();
    },
  };
}
