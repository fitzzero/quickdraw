// A script's live data (RFC 0003 section 11.5), on `./client/core`: the live
// stores of one connection (`stores.ts`), over a cache of their own
// (`memoryCache.ts`) instead of a TanStack `QueryClient`, for code that has
// neither React nor TanStack Query: a Node script, a CLI, a worker. It holds
// rows, collection scopes and stream feeds as the hooks do, and a script
// reads them through the holdings (`holdCollection.ts`, `holdEntity.ts`,
// `holdStream.ts`). The queries a script holds (`holdQuery.ts`) are beside
// it, made when the first one is (`queries.ts`).
//
// - One per connection (`liveStoreOf`), as `liveDataOf` keeps one per
//   connection and `QueryClient`: two on one socket would unsubscribe each
//   other's rows and scopes. For the same reason a connection whose live
//   data a `QueryClient` holds (a provider's) takes no live store, and the
//   other way round (`owner.ts`).
// - It follows the connection as the hooks' live data does
//   (`followConnection`): what it holds is resumed on each connect once the
//   user is known, loaded again from scratch for another user, and its
//   timers stop when the connection closes. Make it before `open()`, so it
//   follows the first hello.
// - The session is the connection's cache session (`../cacheSession.ts`)
//   over this cache: another user's hello, or a session the server ended,
//   removes every entry, held or not, before the stores load what they hold
//   again, and while new credentials await their hello the holdings show
//   nothing of what is cached. The same user's new credentials read nothing
//   again; the stores resume what they hold on the connect.
// - It has overlays of its own (`../optimistic.ts`), which its mutations
//   (`../mutationOf.ts`) open and its holdings show, as a `QueryClient` has
//   for the hooks. They go with the entries when the session empties the
//   cache, and the wait for what is finished to expire stops while the
//   connection is closed, so it keeps no script running.
//
// React-free, and TanStack-free.

import { cacheSessionOf, type CacheSession } from "../cacheSession";
import type { QuickdrawConnection } from "../connection";
import { listenToFrames } from "./demux";
import { createMemoryCache, type MemoryCache } from "./memoryCache";
import { createOverlaySlot, type OverlaySlot } from "./overlaySlot";
import { claimLive } from "./owner";
import { createStores, followConnection, type LiveData } from "./stores";

/** Tells a live store from a `QueryClient`'s live data in the types: no object has it. */
declare const LIVE_STORE: unique symbol;

/**
 * A script's live data: the stores of its connection, over a cache of their
 * own. Whatever takes a {@link LiveData} takes it; what holds rows, scopes
 * and queries takes nothing else (`liveStoreOf` makes one).
 */
export interface LiveStore extends LiveData {
  readonly [LIVE_STORE]: true;
}

/** What a live store works over: its cache, the overlays of its mutations, and its cache's session. */
interface Backing {
  readonly cache: MemoryCache;
  readonly overlays: OverlaySlot;
  readonly session: CacheSession;
}

const stores = new WeakMap<QuickdrawConnection, LiveStore>();
const backings = new WeakMap<LiveStore, Backing>();

function createLiveStore(connection: QuickdrawConnection): LiveStore {
  const cache = createMemoryCache();
  const overlays = createOverlaySlot((key) => cache.get(key));
  const live = createStores({ connection, cache, overlays }, cache) as LiveStore;
  listenToFrames(connection.socket, live);
  // Made once `followConnection` listens to the socket, and the same one after.
  const session = (): CacheSession =>
    cacheSessionOf(connection, cache, {
      empty: () => {
        cache.clear();
        overlays.reset();
      },
      refresh: () => undefined,
    });
  followConnection(connection, session, live);
  connection.subscribe(() => {
    if (connection.getState().status === "idle") {
      overlays.stop();
    } else {
      overlays.start();
    }
  });
  backings.set(live, { cache, overlays, session: session() });
  return live;
}

/**
 * The live store of `connection`, made on first use and kept as long as the
 * connection: its rows, collection scopes and stream feeds, held through
 * `holdCollection`, `holdEntity` and `holdStream`, which show at once what
 * its mutations (`mutationOf`) send. Make it before `connection.open()`.
 * Throws for a connection whose live data a `QueryClient` holds (a
 * `QuickdrawProvider`'s): the two would unsubscribe each other's rows and
 * scopes on the one socket.
 *
 * @example
 * const connection = createQuickdrawConnection({ url, auth: token });
 * const live = liveStoreOf(connection);
 * connection.open();
 */
export function liveStoreOf(connection: QuickdrawConnection): LiveStore {
  const made = stores.get(connection);
  if (made !== undefined) {
    return made;
  }
  claimLive(connection, "store");
  const store = createLiveStore(connection);
  stores.set(connection, store);
  return store;
}

function backingOf(store: LiveStore): Backing {
  const backing = backings.get(store);
  if (backing === undefined) {
    throw new TypeError(
      "not a live store (liveStoreOf). In a page, rows, collections, queries and mutations are the hooks'; its live data is for channelOf, onEvent, holdStream, holdJoin and holdPresence",
    );
  }
  return backing;
}

/** The cache of `store`: what its holdings read and listen to. Not on `./client/core`. */
export function liveCacheOf(store: LiveStore): MemoryCache {
  return backingOf(store).cache;
}

/** The overlays of `store`: what its mutations open, and its holdings show. Not on `./client/core`. */
export function liveOverlaysOf(store: LiveStore): OverlaySlot {
  return backingOf(store).overlays;
}

/** The session of `store`'s cache: what each hello means for what it holds. Not on `./client/core`. */
export function liveSessionOf(store: LiveStore): CacheSession {
  return backingOf(store).session;
}
