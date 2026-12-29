// `holdPresence(store, { room }, listener)` (RFC 0003 sections 11.5 and
// 12.5): who is in an app room the connection's socket is in, without React,
// from the presence `usePresence` reads too (`presence.ts`). A method joins
// the socket to the room (`ctx.rooms.join`; `holdJoin` does it on every
// connection); until then, and after it leaves or the socket disconnects,
// nobody shows. It joins no room itself, and asks the server nothing.
//
// React-free, and TanStack-free.

import { awaitingHelloOf } from "../cacheSession";
import { holdingOf, type Holding } from "./holding";
import { liveCacheOf, type LiveStore } from "./liveStore";
import { NOBODY } from "./presence";

/** What `holdPresence` shows: the users of one app room. */
export interface HoldPresenceTarget {
  /** The room's name, as the method that joins it names it: a non-empty string. */
  readonly room: string;
}

/**
 * Calls `listener` with the ids of the users in `target.room`, as the server
 * last said, as that changes: the same array until it does. Throws a
 * `TypeError` for a room that is not a non-empty string.
 *
 * @example
 * const present = holdPresence(live, { room: `project:${projectId}` }, (userIds) => {
 *   drawFaces(userIds);
 * });
 */
export function holdPresence(
  store: LiveStore,
  target: HoldPresenceTarget,
  listener: (userIds: readonly string[]) => void,
): Holding<readonly string[]> {
  const { connection, presence } = store;
  const room: unknown = target.room;
  if (typeof room !== "string" || room === "") {
    throw new TypeError("holdPresence: room must be a non-empty string");
  }
  const cache = liveCacheOf(store);
  return holdingOf(
    {
      connection,
      // Awaiting new credentials' hello, it shows nobody the last user's socket saw.
      read: () => (awaitingHelloOf(connection, cache) ? NOBODY : presence.users(room)),
      listen: (changed) => presence.listen(room, changed),
      letGo: () => undefined,
    },
    listener,
  );
}
