// What a script holds of its live store (RFC 0003 sections 7, 11.5 and
// 12.5): a row, a collection scope, a stream feed or a query, shown as the
// hooks show it, with the overlays of the store's own optimistic mutations
// (`../mutationOf.ts`), and told to a listener as it changes
// (`holdCollection.ts`, `holdEntity.ts`, `holdEntities.ts`, `holdStream.ts`,
// `holdQuery.ts`).
// The types of what is shown are here for both. A holding holds what it shows
// in the store until `release`, which lets go of it (the store unsubscribes a
// tick after its last holding ends) and calls the listener no more.
//
// The listener is called with each new snapshot, at most once a microtask,
// and first after `hold*` returns, with what the holding shows then
// (`isLoading` until the first answer): a listener that releases its
// holding, or reads the variable the holding was assigned to, finds it
// assigned. A snapshot is the same object while nothing it shows changed,
// and `current()` returns it too, the one shown at the release once released.
// While new credentials await their hello, a holding shows nothing of what
// is cached, as the hooks do: it may be the last user's.
//
// React-free, and TanStack-free.

import type { QuickdrawError } from "../../protocol/errors";
import type { QuickdrawConnection } from "../connection";
import type { RefusedItem } from "../refused";
import { notifyEach } from "../watch";

/** Something a script listens to until it lets go of it (`onEvent`, and every {@link Holding}). */
export interface Releasable {
  /** Lets go of it: its listener is called no more. Calling it again does nothing. */
  release(): void;
}

/** What a script holds of its live store: a row, a scope, a feed, a query (the `hold*` functions). */
export interface Holding<Snapshot> extends Releasable {
  /** What the holding shows now: the same object while nothing it shows changed. */
  current(): Snapshot;
  /**
   * Lets go of what it holds: the listener is called no more, `current()`
   * keeps returning what it showed then, and the store unsubscribes it once
   * nothing holds it. Calling it again does nothing.
   */
  release(): void;
}

/** What can be asked for again: a held row, by a script and by a hook, a held query, and a held feed. */
export interface Refreshable {
  /**
   * Asks the server for it again, after a failure for example. What is shown
   * stays until the answer. Resolves once a request sent after this call was
   * answered, or none will be: it is let go, the connection is closed or not
   * open yet, or the server ended the session or refused it. A lost connection
   * that is coming back is waited for. It never rejects: what is shown says
   * how that went.
   */
  refresh(): Promise<void>;
}

/** What is shown of a scope, by `holdCollection` and `useCollection` alike. */
export interface CollectionSnapshot<Item, Row> {
  /**
   * The items loaded among the members shown, in order, with the items
   * optimistic updates added (`cache.addItem`) in their place until the
   * scope's own copies arrive.
   */
  readonly items: readonly Item[];
  /**
   * The ids of the items shown that an optimistic update added and whose
   * call is in flight: style them as sending. Empty when there are none.
   */
  readonly pending: ReadonlySet<string>;
  /**
   * The ids among `pending` whose call's outcome is unknown: its connection
   * dropped after it was sent, or it timed out, so the server may have made
   * the write. Show them as checking. Each ends with the scope's next load:
   * its own copy shows when the scope holds its id, and a load that answers
   * without it refuses it (into `refused` with `onRefused: "keep"`). Only an
   * id the client made, which the server keeps, can be found: give an item
   * one (`newId()`) when the app may send its call again. Empty when there
   * are none.
   */
  readonly checking: ReadonlySet<string>;
  /**
   * The items an optimistic update added with `onRefused: "keep"` whose call
   * was refused, oldest first, each with its error, `dismiss()` and
   * `retry()`: not among `items`, so show them where the app shows a failed
   * send. `retry()` sends the same call again; send it only when the call is
   * idempotent (an id the client made, which the server keeps), since a
   * refusal after an unknown outcome may follow a write the server made.
   * Empty when there are none.
   */
  readonly refused: readonly RefusedItem<Item>[];
  /**
   * The members shown, in order: one row each, `id` and the index fields.
   * `undefined` for a collection without an index, and for a scope too large
   * for one (`indexTruncated`), whose view then runs over the items loaded.
   */
  readonly index: readonly Row[] | undefined;
  /** `items` by id. */
  readonly byId: ReadonlyMap<string, Item>;
  /** How many members the scope has, whatever the view; `null` before the first load. */
  readonly totalCount: number | null;
  /** True while a page follows the items loaded (`loadMore`). */
  readonly hasMore: boolean;
  /** True when the page size asked for was above the collection's `maxLimit`, and was lowered to it. */
  readonly clamped: boolean;
  /** True when the scope has more members than an index holds (50,000), so `index` is `undefined`. */
  readonly indexTruncated: boolean;
  /** True until the scope's first load answers. */
  readonly isLoading: boolean;
  /** True while a page is being loaded. */
  readonly isLoadingMore: boolean;
  /** Why the last request failed, or why the server ended the subscription (`FORBIDDEN`, `NOT_FOUND`). */
  readonly error: QuickdrawError | null;
}

/** What loads more of a scope: a holding's, and a hook's. */
export interface ScopeActions {
  /** Loads the next page; a load of the whole scope that starts meanwhile cancels it. */
  loadMore(): Promise<void>;
  /** Loads the items of members `ids` (at most 200 per request). Rejects with the server's refusal. */
  loadItems(ids: readonly string[]): Promise<void>;
  /**
   * Loads the scope again from scratch. Resolves once that is answered, or
   * will not be, as a row's and a query's does ({@link Refreshable}).
   */
  refresh(): Promise<void>;
}

/** A collection scope a script holds. */
export interface CollectionHolding<Item, Row>
  extends Holding<CollectionSnapshot<Item, Row>>, ScopeActions {}

/** What is shown of a row, by `holdEntity` and `useEntity` alike. */
export interface EntitySnapshot<Row> {
  /**
   * The row as the subscriber's access tier sees it (fields above that tier
   * are absent), with optimistic edits laid over it; `undefined` while
   * loading, once removed, or after an error.
   */
  readonly data: Row | undefined;
  /** True until the first answer for the row. */
  readonly isLoading: boolean;
  /** True when the server says the row does not exist (deleted, or never there), or an optimistic removal hides it. */
  readonly isRemoved: boolean;
  /** Why the subscription failed or ended: `FORBIDDEN` when access is refused or revoked. */
  readonly error: QuickdrawError | null;
}

/** A row a script holds. */
export interface EntityHolding<Row> extends Holding<EntitySnapshot<Row>>, Refreshable {}

/** What is shown of several rows, by `holdEntities` and `useEntities` alike. */
export interface EntitiesSnapshot<Row> {
  /** One entry per id, in the order of `ids`: the row, or `undefined` while loading, once removed, or after an error. */
  readonly data: readonly (Row | undefined)[];
  /** The rows shown, by id. */
  readonly byId: ReadonlyMap<string, Row>;
  /** True while any of the rows waits for its first answer. */
  readonly isLoading: boolean;
  /** The first error among the rows, or `null`. */
  readonly error: QuickdrawError | null;
  /** Each failed row's error, by id. */
  readonly errors: ReadonlyMap<string, QuickdrawError>;
}

/** What `holdQuery` shows of a query. */
export interface QuerySnapshot<Output> {
  /**
   * The last answer, with optimistic edits laid over the rows it holds;
   * `undefined` until the first one, and after a refusal (`FORBIDDEN`,
   * `UNAUTHENTICATED`, `NOT_FOUND`). A part that equals the one before it is
   * the same object.
   */
  readonly data: Output | undefined;
  /** Why the last question failed: beside the answer before it, unless a refusal took that away. */
  readonly error: QuickdrawError | null;
  /** True while there is neither an answer nor an error to show. */
  readonly isLoading: boolean;
}

/** What `setData` writes: the new answer, or a function of the last one (`undefined` while there is none). */
export type QueryUpdater<Output> =
  | Output
  | undefined
  | ((last: Output | undefined) => Output | undefined);

/** A query a script holds. */
export interface QueryHolding<Output> extends Holding<QuerySnapshot<Output>>, Refreshable {
  /**
   * Asks again, for whoever presses "Try again": once the question on its
   * way is answered, if there is one. The last answer stays meanwhile; with
   * none to show, the query is loading again. Resolves once a question sent
   * after this call was answered, or none will be: the query is let go, the
   * connection is closed or not open yet, or the server ended the session or
   * refused it. A lost connection that is coming back is waited for. It never
   * rejects: the snapshot shows a failure.
   */
  refresh(): Promise<void>;
  /**
   * Shows another answer without asking, for everyone who holds the query:
   * the row that a write returned, or the new state that an event carries.
   * `updater` is that answer, or a function of the last one (`undefined`
   * while there is none; returning `undefined` writes nothing). A question on
   * its way, whose answer may be from before, is followed by one more.
   * Returns the answer that the query then has, without optimistic edits.
   * Once the holding is released, it writes nothing and returns `undefined`.
   */
  setData(updater: QueryUpdater<Output>): Output | undefined;
}

/** What `holdStream` shows of a feed: `useStream`'s result. */
export interface StreamSnapshot<Item> {
  /** The latest items, oldest first: the seed, then what was pushed after it. */
  readonly items: readonly Item[];
  /** True until the server answers the subscribe with the seed. */
  readonly isLoading: boolean;
  /** Why the subscribe was refused: `FORBIDDEN` for a feed the user may not read. */
  readonly error: QuickdrawError | null;
}

/** A feed a script, or code beside the hooks, holds. */
export interface StreamHolding<Item> extends Holding<StreamSnapshot<Item>>, Refreshable {
  /**
   * Asks the server, or the host of the scope's room, for a new seed, which
   * replaces the items: a game that lost track asks for a whole state this
   * way. What is shown stays until then, for everyone who holds the feed,
   * hooks too. Resolves once a seed asked for after this call arrived or was
   * refused, or none will come: the feed is let go, its access was revoked,
   * the connection is closed or not open yet, or the server ended the
   * session or refused it. A lost connection that is coming back is waited
   * for, and so is a room's host. It never rejects: the snapshot shows a
   * refusal.
   */
  refresh(): Promise<void>;
}

/** Where a holding's snapshots come from, and how it ends the store's hold. */
export interface HoldingSource<Snapshot> {
  /** The connection: each change of its state may change what the holding shows (a hello). */
  readonly connection: QuickdrawConnection;
  /** What the holding shows now: the same object while nothing it shows changed. */
  read(): Snapshot;
  /** Calls `changed` after each change of what `read` reads; returns the unsubscribe function. */
  listen(changed: () => void): () => void;
  /** Ends the store's hold of the row, scope or feed. */
  letGo(): void;
}

/**
 * A holding of what `source` reads. `listener` hears each new snapshot, at
 * most once a microtask, the first after this returns.
 */
export function holdingOf<Snapshot>(
  source: HoldingSource<Snapshot>,
  listener: (snapshot: Snapshot) => void,
): Holding<Snapshot> {
  const { read } = source;
  let released = false;
  let queued = false;
  let told: { readonly snapshot: Snapshot } | undefined;
  const tell = (): void => {
    queued = false;
    if (released) {
      return;
    }
    const snapshot = read();
    if (told === undefined || told.snapshot !== snapshot) {
      told = { snapshot };
      notifyEach([listener], (each) => {
        each(snapshot);
      });
    }
  };
  const changed = (): void => {
    if (!queued && !released) {
      queued = true;
      queueMicrotask(tell);
    }
  };
  const stopSource = source.listen(changed);
  const stopConnection = source.connection.subscribe(changed);
  // The first call, once the caller holds the holding.
  changed();
  // What it showed at its release: the store forgets the row, scope or feed after.
  let final: { readonly snapshot: Snapshot } | undefined;
  return Object.freeze({
    current: (): Snapshot => (final === undefined ? read() : final.snapshot),
    release(): void {
      if (!released) {
        final = { snapshot: read() };
        released = true;
        stopSource();
        stopConnection();
        source.letGo();
      }
    },
  });
}

/** A holding of what `source` reads that `refresh` asks for again, while it is held. */
export function refreshingOf<Snapshot>(
  source: HoldingSource<Snapshot>,
  refresh: () => Promise<void>,
  listener: (snapshot: Snapshot) => void,
): Holding<Snapshot> & Refreshable {
  let released = false;
  const letGo = (): void => {
    released = true;
    source.letGo();
  };
  return Object.freeze({
    ...holdingOf({ ...source, letGo }, listener),
    refresh: async (): Promise<void> => {
      if (!released) {
        await refresh();
      }
    },
  });
}
