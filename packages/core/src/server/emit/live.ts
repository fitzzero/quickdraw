// The live data of one dispatcher (RFC 0003 sections 4.4, 5.3, 6, 7, 11.3
// and 12.5): entity subscriptions, collection scopes and change topics, the
// frames flushes send them, revocation, "not modified" versions, and the
// realtime half (presence, streams, channels and typed room events). A
// dispatcher makes one; `createServer` attaches its Socket.IO server and
// serves `qd:sub`, `qd:col:sub`, `qd:col:items`, `qd:watch`, `qd:stream:sub`
// and `qd:ch` with it. Without a server the sinks still keep the change log,
// so in-process callers get versions too.

import type { AnyContract } from "../../contract/defineContract";
import { createLiveCollections } from "../collections/live";
import {
  createRealtime,
  type HostLeave,
  type HostLeaveHandler,
  type HostLeaveHook,
  type Presence,
  type Realtime,
  type RoomLeave,
  type RoomLeaveHandler,
  type RoomLeaveHook,
  type ServerRooms,
  type StreamHandle,
} from "../realtime/realtime";
import { createPeerLinks, type PeerLinks } from "../realtime/peers";
import { createTopics } from "../topics";
import { createEntitySinks } from "./entitySink";
import { entitySubscriptions } from "./extension";
import { createHub, drain, track, type AdapterProbe, type Hub, type HubOptions } from "./hub";
import { createRevocation, listenForChanges, listenForReconnects, reconnect } from "./revocation";
import { createVersionSource } from "./versions";

export type {
  HostLeave,
  HostLeaveHandler,
  HostLeaveHook,
  Presence,
  RoomLeave,
  RoomLeaveHandler,
  RoomLeaveHook,
  ServerRooms,
  StreamHandle,
};
export type { ChangeLogOptions } from "./changeLog";

type Sinks = ReturnType<typeof createEntitySinks>;

type Collections = ReturnType<typeof createLiveCollections>;

/** The live data of one dispatcher. */
export interface Live {
  /** Records the rows a flush touched in the change log; goes before the access sink. */
  readonly intake: Sinks["intake"];
  /** Sends the flush's entity frames; goes after the access sink. */
  readonly emit: Sinks["emit"];
  /** Sends the flush's collection deltas; goes after `emit`. */
  readonly collections: Collections["sink"];
  /** Sends `qd:changed` for the flush's change topics; goes after `collections`. */
  readonly topics: ReturnType<typeof createTopics>["sink"];
  /** "Not modified" for queries returning one projection row: the dispatcher's default `versions`. */
  readonly versions: ReturnType<typeof createVersionSource>;
  /**
   * Serves `qd:sub`, `qd:unsub`, `qd:col:sub`, `qd:col:items`,
   * `qd:col:unsub`, `qd:watch`, `qd:unwatch`, `qd:stream:sub`,
   * `qd:stream:unsub` and `qd:ch` on every v5 socket.
   */
  readonly extension: ReturnType<typeof entitySubscriptions>;
  /**
   * What a 4.x socket gets instead: it leaves the app rooms its calls through
   * the legacy shim joined when it disconnects. None of the v5 events are served.
   */
  readonly legacyExtension: Realtime["legacyExtension"];
  /** Presence, streams, channels and typed room events: `ctx.rooms`, `ctx.presence`, `qd.stream`. */
  readonly realtime: Realtime;
  /** Peer links' signalling and relay: served only by a server created with `peers: true`. */
  readonly peers: PeerLinks;
  /** The revisions flushes take and reads claim: the process's clock, or a cluster's shared counter. */
  readonly revisions: Hub["revisions"];
  /**
   * Gives the live data its Socket.IO server: frames go out on it, and
   * access changes broadcast by other nodes arrive on it. What such a change
   * names is evicted from the access cache (`cacheMs`) before it is resolved
   * again. `cluster` says where a cluster's shared state lives, and
   * `broadcasts` sends access changes to the other nodes.
   */
  attach(
    io: NonNullable<Hub["io"]>,
    probe: AdapterProbe,
    cluster?: Hub["cluster"],
    broadcasts?: Hub["broadcasts"],
  ): void;
  /**
   * Re-resolves the subscriptions of `userId`'s sockets on this process after
   * their grants changed, reading the user's levels afresh.
   */
  regranted(userId: string): Promise<void>;
  /** Has the pages of whoever a write may have taken something from connect anew, on every server. */
  reconnect(taken: Parameters<typeof reconnect>[1]): void;
  /** Sends a `reset` to one scope of a collection: `dispatcher.collections.reset`. */
  resetCollection(contract: AnyContract, collection: string, scope: string): void;
  /** Resolves once the work the live data started for sockets' events has settled: a server's `close()`. */
  drain(): Promise<void>;
  /** Makes `drain` wait for `work` too: what a service does once a user was disconnected. */
  track(work: Promise<unknown>): void;
  /** The sockets in a room of the attached server, for the kits (`KitRuntime.occupancy`). */
  readonly occupancy: Realtime["occupancy"];
}

/**
 * Creates a dispatcher's live data. Throws a `TypeError` for an `affects` it
 * cannot follow, or a collection anchor it cannot authorize through.
 */
export function createLive(
  options: HubOptions & {
    /** The dispatcher's `onCollectionReadStart` and `onCollectionRead`; `undefined` when it has neither. */
    readonly collectionReads?: Parameters<typeof createLiveCollections>[1];
  },
): Live {
  const hub = createHub(options);
  const collections = createLiveCollections(hub, options.collectionReads);
  const topics = createTopics(collections.hub);
  const sinks = createEntitySinks(hub);
  const peers = createPeerLinks(hub);
  const realtime = createRealtime(hub, peers);
  const revocation = createRevocation(hub, [
    collections.revocation,
    topics.revocation,
    realtime.revocation,
  ]);
  const entities = entitySubscriptions(hub);
  options.policies.onAccessChanged((change) => revocation.changed(change, false));
  return Object.freeze({
    intake: sinks.intake,
    emit: sinks.emit,
    collections: collections.sink,
    topics: topics.sink,
    versions: createVersionSource(hub),
    extension: (...args: Parameters<typeof entities>): void => {
      entities(...args);
      collections.extension(...args);
      topics.extension(...args);
      realtime.extension(...args);
    },
    legacyExtension: realtime.legacyExtension,
    realtime,
    peers,
    revisions: hub.revisions,
    attach(
      io: NonNullable<Hub["io"]>,
      probe: AdapterProbe,
      cluster?: Hub["cluster"],
      broadcasts?: Hub["broadcasts"],
    ): void {
      hub.io = io;
      hub.probe = probe;
      hub.cluster = cluster;
      hub.broadcasts = broadcasts;
      collections.listen();
      realtime.listen();
      listenForChanges(hub, revocation, options.policies.forget);
      listenForReconnects(hub, options.policies.forget);
    },
    regranted: (userId: string) => {
      // The grants may come with writes this node's cache has not seen: read the user's levels afresh.
      options.policies.forget({ userId });
      return revocation.regranted(userId);
    },
    reconnect: (taken: Parameters<typeof reconnect>[1]) => reconnect(hub, taken),
    resetCollection: (contract: AnyContract, collection: string, scope: string) => {
      collections.reset(contract, collection, scope);
    },
    occupancy: realtime.occupancy,
    drain: () => drain(hub),
    track: (work: Promise<unknown>) => {
      track(hub, work);
    },
  });
}

const LIVES = new WeakMap<object, Live>();

/** Marks `dispatcher` as having `live` for its live data. */
export function registerLive(dispatcher: object, live: Live): void {
  LIVES.set(dispatcher, live);
}

/** The live data of a dispatcher `createDispatcher` returned. */
export function liveOf(dispatcher: object): Live | undefined {
  return LIVES.get(dispatcher);
}
