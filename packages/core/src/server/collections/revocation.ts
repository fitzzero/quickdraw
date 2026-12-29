// Revoking collection subscriptions (RFC 0003 section 4.4), beside the
// entity revocation of `emit/revocation.ts`, which calls this on every access
// change it handles. Each scope subscription records the rows its access is
// derived from (its anchors); when a flush may have changed someone's level
// on one, the scopes anchored there are authorized again (`access.ts`), for
// the user the change names or for everyone, one engine call per socket and
// collection:
//
// - no longer allowed: the socket leaves the scope's room and gets
//   `qd:revoked { kind: "collection", reason: "access", s, c, scope }`;
// - the flush deleted the anchor row: left alone, since the collection sink
//   closes that scope next with `reason: "anchor-deleted"`;
// - a lookup that fails denies, as everywhere else.
//
// A changed `serviceAccess` re-authorizes every scope of the user's sockets
// (a collection that `requires` a grant above the new one is revoked so),
// before the user's self scopes are reset, so a revoked one gets no reset;
// their resume floors go up before it, so a client resuming one while the
// re-authorization reads gets a page.
// A self scope has no anchors, since its user may always open it; when its
// items follow its service's policy, the same changes re-check them
// (`selfRecheck.ts`: a lost row is `removed`, or the scope resets, and a
// resume of one nobody here subscribes to reads a page). 4.1 left
// this to a hand-written `kickFromCollection`
// (4.1 `src/server/collections.ts:305-318`).

import { SERVER_EVENTS } from "../../contract/names";
import { recheck, settleAll, type RevocationHook } from "../emit/revocation";
import { describeError } from "../pipeline/metrics";
import type { QuickdrawServerSocket } from "../transports/types";
import { authorizeScopes } from "./access";
import type { BoundCollection, CollectionHub } from "./bind";
import { roomOf, type ScopeSubscription } from "./scopes";
import { raiseSelfFloors, recheckSelf, resetSelf } from "./selfRecheck";

type Found = ReadonlyMap<QuickdrawServerSocket, readonly ScopeSubscription[]>;

/** The scopes the principal may still subscribe to, or `undefined` when the lookup failed. */
async function allowedScopes(
  hub: CollectionHub,
  socket: QuickdrawServerSocket,
  collection: BoundCollection | undefined,
  scopes: readonly string[],
): Promise<Map<string, readonly string[]> | undefined> {
  const { principal } = socket.data;
  if (principal === null || collection === undefined) {
    return undefined;
  }
  try {
    return await authorizeScopes(hub, collection, principal, scopes);
  } catch (error) {
    hub.logger.error("Authorizing subscribers' collection scopes again failed; they are revoked", {
      category: "quickdraw.access",
      service: collection.service.name,
      collection: collection.name,
      error: describeError(error),
    });
    return undefined;
  }
}

/** True when the flush deleted the scope's anchor row, whose own revocation goes out next. */
function anchorDeleted(
  hub: CollectionHub,
  collection: BoundCollection | undefined,
  scope: string,
): boolean {
  const anchor = collection?.anchorService;
  return anchor !== undefined && hub.changeLog.removed(anchor.name, scope);
}

/** Authorizes one socket's subscriptions to one collection again (`recheck`), and applies the answers. */
async function reauthorize(
  hub: CollectionHub,
  socket: QuickdrawServerSocket,
  subscriptions: readonly ScopeSubscription[],
): Promise<void> {
  const [first] = subscriptions;
  if (first === undefined) {
    return;
  }
  const collection = hub.collections.routes.find(first.s, first.c);
  const { scopes } = hub.collections;
  await recheck(hub, socket, new Map(subscriptions.map((own) => [roomOf(own), own])), {
    current: (room) => scopes.get(socket, room),
    look: async (records) => {
      const asked = [...records.values()].map(({ scope }) => scope);
      const allowed = await allowedScopes(hub, socket, collection, asked);
      const found = new Map<string, ScopeSubscription>();
      for (const [room, record] of records) {
        const anchors = allowed?.get(record.scope);
        if (anchors !== undefined) {
          found.set(room, { ...record, anchors });
        }
      }
      return found;
    },
    apply: (answers) => {
      for (const { key: room, was, next } of answers) {
        const { s, c, scope } = was;
        if (anchorDeleted(hub, collection, scope)) {
          continue;
        }
        if (next !== undefined) {
          scopes.set(socket, next);
          continue;
        }
        scopes.delete(socket, room);
        socket.emit(SERVER_EVENTS.revoked, { kind: "collection", reason: "access", s, c, scope });
      }
    },
  });
}

/** Authorizes the given subscriptions again, one engine call per socket and collection. */
async function reauthorizeAll(hub: CollectionHub, found: Found): Promise<void> {
  const work: Promise<void>[] = [];
  for (const [socket, subscriptions] of found) {
    const byCollection = new Map<string, ScopeSubscription[]>();
    for (const subscription of subscriptions) {
      const key = `${subscription.s}\u0000${subscription.c}`;
      byCollection.set(key, [...(byCollection.get(key) ?? []), subscription]);
    }
    for (const own of byCollection.values()) {
      work.push(reauthorize(hub, socket, own));
    }
  }
  await settleAll(work);
}

/** The collection half of a dispatcher's revocation. */
export function createScopeRevocation(hub: CollectionHub): RevocationHook {
  return Object.freeze({
    changed: async (change) => {
      await settleAll([
        reauthorizeAll(hub, hub.collections.scopes.matching(change)),
        recheckSelf(hub, change),
      ]);
    },
    regranted: async (sockets, userId) => {
      // Before the reads below: a self scope resumed meanwhile reads a page, filtered anew.
      raiseSelfFloors(hub, userId);
      const found = new Map(
        sockets.map((socket) => [socket, hub.collections.scopes.entries(socket)]),
      );
      try {
        await reauthorizeAll(hub, found);
      } finally {
        // The self scopes still held: one the new grants no longer reach left its room above.
        await resetSelf(hub, sockets, userId);
      }
    },
  } satisfies RevocationHook);
}
