// Sending collection frames (RFC 0003 sections 5.3 and 7.2), and the scopes a
// flush closes or resets rather than updates:
//
// - every frame goes to the scope's room as `qd:c { s, c, scope, rev,
//   deltas }`, and into the scope's resume buffer, except one that removes a
//   row nobody could place (a touch with `removed`, a `via` entry deleted
//   without its links read), which every subscribed scope gets: that one
//   raises the scope's resume floor instead, as `unnamed.ts` raises every
//   scope's of the collection, so a client resuming across it reads a page
//   rather than learn the row's id;
// - deleting the row a scope is anchored on (a chat, for its messages) sends
//   `qd:revoked { kind: "collection", reason: "anchor-deleted" }` to every
//   scope room keyed by that row's id and empties those rooms: the rows a
//   database cascade removed with it produce no tracked writes, so closing
//   the scope is the whole answer, and nothing else goes to it;
// - when the flush failed (this sink or another one), every scope its writes
//   name gets a `reset`, and a collection whose writes name no scope (a
//   touch, a `via` entry) resets every scope subscribed on this process, and
//   behind a cluster adapter on every other node (`unnamed.ts`);
// - a collection nobody on this process subscribes to (with rooms visible
//   here) reads and sends nothing: the scopes its writes name lose their
//   resume from before the flush, and a write that names none (a touch, a
//   `via` entry, an `affects` hop) costs the whole collection its resume.
//
// 4.1 offered these as hand-written calls (`emitCollectionReset`,
// `kickFromCollection`; 4.1 `src/server/collections.ts:300-318`).

import { collectionRoom, SERVER_EVENTS } from "../../contract/names";
import type { CollectionDelta, CollectionFrame, Revision } from "../../protocol/envelope";
import { modelKey } from "../storage";
import type { WriteRecord } from "../uow/types";
import { anchoredScopes, type BoundCollection, type CollectionHub } from "./bind";
import { groupOf } from "./scopes";
import { broadcastUnnamed } from "./unnamed";

type Io = NonNullable<CollectionHub["io"]>;

/**
 * Sends one scope's frame for a flush and keeps it for resumes; a `reset`
 * frame resets the buffer. `local` sends it to this process's sockets only:
 * a self scope's re-check, which every node makes for its own sockets
 * (`selfAccess.ts`). `unnamed`, a frame that removes a row nobody could
 * place, is not kept: it raises the scope's resume floor instead.
 */
export function sendFrame(
  hub: CollectionHub,
  io: Io | undefined,
  collection: BoundCollection,
  scope: string,
  rev: Revision,
  deltas: readonly CollectionDelta[],
  options: { readonly local?: boolean; readonly unnamed?: boolean } = {},
): void {
  if (deltas.length === 0) {
    return;
  }
  const s = collection.service.name;
  const room = collectionRoom(s, collection.name, scope);
  const frame: CollectionFrame = { s, c: collection.name, scope, rev, deltas };
  const target = options.local === true ? io?.local.to(room) : io?.to(room);
  target?.emit(SERVER_EVENTS.collection, frame);
  if (deltas.some((delta) => delta.t === "reset")) {
    hub.collections.buffer.reset(room, rev);
  } else if (options.unnamed === true) {
    hub.collections.buffer.skip(room, rev);
  } else {
    hub.collections.buffer.record(room, rev, deltas);
  }
}

/** Revokes every subscription to one scope whose anchor row was deleted, and empties its room. */
function closeScope(
  hub: CollectionHub,
  io: Io,
  collection: BoundCollection,
  scope: string,
  rev: Revision,
): void {
  const s = collection.service.name;
  const room = collectionRoom(s, collection.name, scope);
  hub.collections.buffer.reset(room, rev);
  const local = [...(io.sockets.adapter.rooms.get(room) ?? [])];
  if (local.length === 0 && hub.probe.local()) {
    return;
  }
  io.to(room).emit(SERVER_EVENTS.revoked, {
    kind: "collection",
    reason: "anchor-deleted",
    s,
    c: collection.name,
    scope,
  });
  for (const socketId of local) {
    const socket = io.sockets.sockets.get(socketId);
    if (socket !== undefined) {
      hub.collections.scopes.delete(socket, room);
    }
  }
  // Behind a cluster adapter, the other nodes' sockets leave too.
  io.in(room).socketsLeave(room);
}

/** Closes the scopes keyed by each row the flush deleted that collections are anchored on; returns their rooms. */
export function closeAnchors(
  hub: CollectionHub,
  io: Io,
  writes: readonly WriteRecord[],
  rev: Revision,
): Set<string> {
  const closed = new Set<string>();
  for (const [collection, scope] of anchoredScopes(hub.collections.routes, writes)) {
    if (scope !== undefined) {
      closed.add(collectionRoom(collection.service.name, collection.name, scope));
      closeScope(hub, io, collection, scope, rev);
    }
  }
  return closed;
}

/** A scope value a junction row holds, or `undefined`. */
function scopeValue(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * The scopes a write's values name in a collection, or `undefined` when they
 * name none: an entry's own write in a `via` collection (but a delete that
 * read its links names the scopes they held), and with `refreshEntry` a
 * junction write too, which changes its entry in every scope that holds it.
 */
function namedScopes(collection: BoundCollection, write: WriteRecord): string[] | undefined {
  const { scope } = collection;
  const junction = scope.kind === "via" && modelKey(write.model) === modelKey(scope.model);
  if (scope.kind === "via" && !junction) {
    const links = write.op === "delete" ? write.links?.[modelKey(scope.model)] : undefined;
    return links?.map((row) => row[scope.scope]).filter(scopeValue);
  }
  if (scope.kind === "via" && scope.refreshEntry) {
    return undefined;
  }
  const column = scope.kind === "column" ? scope.column : scope.scope;
  const named = [write.before?.[column], write.after?.[column]].filter(scopeValue);
  return named.length === 0 ? undefined : named;
}

/**
 * The flush changed a collection nobody here subscribes to: no frame, and no
 * resume from before it of the scopes it changed. `refresh` are rows only an
 * `affects` hop touched.
 */
export function skipTouched(
  hub: CollectionHub,
  collection: BoundCollection,
  writes: readonly WriteRecord[],
  refresh: readonly string[],
  rev: Revision,
): void {
  const s = collection.service.name;
  const { scope } = collection;
  const junction = scope.kind === "via" ? modelKey(scope.model) : undefined;
  const concerns = (write: WriteRecord): boolean => {
    const model = modelKey(write.model);
    return model === collection.model || model === junction;
  };
  let unnamed = refresh.length > 0;
  for (const write of writes.filter(concerns)) {
    const named = namedScopes(collection, write);
    unnamed ||= named === undefined;
    for (const value of named ?? []) {
      hub.collections.buffer.skip(collectionRoom(s, collection.name, value), rev);
    }
  }
  if (unnamed) {
    hub.collections.buffer.skipAll(groupOf(s, collection.name));
  }
}

/** Sends a `reset` to every scope the flush's writes touched: the flush failed. */
export function resetTouched(
  hub: CollectionHub,
  io: Io,
  writes: readonly WriteRecord[],
  rev: Revision,
): void {
  const touched = new Map<BoundCollection, Set<string>>();
  const unnamed = new Set<BoundCollection>();
  const { routes } = hub.collections;
  for (const write of writes) {
    const key = modelKey(write.model);
    for (const collection of [
      ...(routes.byModel.get(key) ?? []),
      ...(routes.byJunction.get(key) ?? []),
    ]) {
      const named = namedScopes(collection, write);
      if (named === undefined) {
        unnamed.add(collection);
      }
      const scopes =
        named ?? hub.collections.scopes.scopes(collection.service.name, collection.name);
      touched.set(collection, new Set([...(touched.get(collection) ?? []), ...scopes]));
    }
  }
  for (const [collection, scopes] of touched) {
    for (const scope of scopes) {
      sendFrame(hub, io, collection, scope, rev, [{ t: "reset" }]);
    }
  }
  for (const collection of unnamed) {
    const { name: s } = collection.service;
    broadcastUnnamed(hub, { s, c: collection.name, rev, removed: [], reset: true });
  }
}
