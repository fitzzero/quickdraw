// Where a holding of a row, a collection scope or a query (`holdEntity.ts`,
// `holdCollection.ts`, `holdQuery.ts`) reads what it shows (RFC 0003 section
// 11.5): the entry a live store keeps of it, with the overlays of the
// store's optimistic mutations. It listens to both.
//
// An overlay makes a new view for its whole service, so what is shown is
// compared with what was shown last (`same.ts`): a change that shows nothing
// new, such as an item added to another scope, gives the same snapshot again,
// and `holding.ts` calls no listener for it.
//
// React-free, and TanStack-free.

import { awaitingHelloOf, userOf } from "../cacheSession";
import { NO_OVERLAYS } from "../noOverlays";
import type { OverlayView } from "../optimistic";
import type { HoldingSource } from "./holding";
import type { LiveKey } from "./host";
import { liveCacheOf, liveOverlaysOf, type LiveStore } from "./liveStore";
import { sameRow, unlessSame } from "./same";

/** What a snapshot is made of. */
export interface Seen<Entry> {
  /** The entry under the key: `undefined` before its first write, and while new credentials await their hello. */
  readonly entry: Entry | undefined;
  /** The overlays of the entry's service: none while new credentials await their hello. */
  readonly overlays: OverlayView;
  /** The user the connection acts for, whom a view selects its rows for. */
  readonly userId: string | null;
}

/** Where an entry is kept. */
export interface EntryPlace<Entry> {
  get(): Entry | undefined;
  /** Calls `changed` whenever `get` may return something else; returns the unsubscribe function. */
  listen(changed: () => void): () => void;
}

/**
 * What a holding of the entry at `place`, of `service`, reads and listens to:
 * the entry and the service's overlays. `show` makes a snapshot of what it
 * finds.
 */
export function seenSource<Entry, Snapshot extends object>(
  store: LiveStore,
  service: string,
  place: EntryPlace<Entry>,
  show: (seen: Seen<Entry>) => Snapshot,
): Omit<HoldingSource<Snapshot>, "letGo"> {
  const cache = liveCacheOf(store);
  const overlays = liveOverlaysOf(store);
  const { connection } = store;
  let last: { readonly seen: Seen<Entry>; readonly snapshot: Snapshot } | undefined;
  return {
    connection,
    read(): Snapshot {
      // Awaiting new credentials' hello, it shows nothing cached or sent: it may be the last user's.
      const awaiting = awaitingHelloOf(connection, cache);
      const seen: Seen<Entry> = {
        entry: awaiting ? undefined : place.get(),
        overlays: awaiting ? NO_OVERLAYS : overlays.view(service),
        userId: userOf(connection.getState().hello),
      };
      if (last === undefined || !sameRow(last.seen, seen)) {
        last = { seen, snapshot: unlessSame(last?.snapshot, show(seen)) };
      }
      return last.snapshot;
    },
    listen(changed: () => void): () => void {
      const stops = [place.listen(changed), overlays.subscribe(changed)];
      return () => {
        for (const stop of stops) {
          stop();
        }
      };
    },
  };
}

/** What a holding of the row or scope the store keeps under `key` reads and listens to (`seenSource`). */
export function entrySource<Entry, Snapshot extends object>(
  store: LiveStore,
  key: LiveKey,
  show: (seen: Seen<Entry>) => Snapshot,
): Omit<HoldingSource<Snapshot>, "letGo"> {
  const cache = liveCacheOf(store);
  const [, service] = key;
  const place = {
    get: () => cache.get(key) as Entry | undefined,
    listen: (changed: () => void) => cache.listen(key, changed),
  };
  return seenSource(store, service, place, show);
}
