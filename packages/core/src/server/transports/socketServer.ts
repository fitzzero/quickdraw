// The Socket.IO server of a quickdraw server: the parser, the protocol and
// authentication middlewares, the rate limiter and the connection handler,
// the dispatcher's live data (entity subscriptions), plus the two pushes a
// server sends on the app's request, `qd:rotate` and `qd:access`.

import type { Server as HttpServer } from "node:http";
import { Server, type ServerOptions } from "socket.io";
import {
  MAX_ENTITY_IDS_PER_SOCKET,
  MAX_PEER_LINKS,
  MAX_PEER_MESSAGE_BYTES,
  MAX_SCOPES_PER_SOCKET,
  MAX_SUBSCRIBE_IDS,
  MAX_TOPICS_PER_SOCKET,
  PEER_RELAY_BURST,
  PEER_RELAY_BYTES_BURST,
  PEER_RELAY_BYTES_PER_SECOND,
  PEER_RELAY_RATE,
  PROTOCOL_VERSION,
  type HelloPeerLimits,
} from "../../protocol/version";
import { QUICKDRAW_VERSION } from "../../version";
import { createReplyMeter } from "./ack";
import type { ResolvePrincipal, ServerAuth, ServiceGrants } from "./auth";
import {
  applySocketRateLimit,
  authMiddleware,
  protocolMiddleware,
  type SocketLimitContext,
  type SocketRateLimitOptions,
} from "./middleware";
import {
  adapterProbe,
  disconnectUser,
  listenForDisconnects,
  followHandshakes,
  listenForGrants,
  nodeGrants,
  refreshGrants,
  regrantsOf,
  registerBinary,
  registerClusterDeployment,
  registerClusterTimeout,
  rotate,
  serveBroadcasts,
  type ClusterOptions,
  type DisconnectListener,
  type DisconnectUserOptions,
  type LiveData,
} from "./pushes";
import {
  onConnection,
  type ConnectionSettings,
  type ServerHello,
  type SocketExtension,
} from "./socketio";
import type { QuickdrawIo, SocketContext } from "./types";

export type { SocketRateLimitOptions } from "./middleware";
export type { ClusterOptions, DisconnectUserOptions } from "./pushes";
export type { QuickdrawIo } from "./types";
export { resolveLegacyWire, type LegacyWireOptions } from "./legacy";
// `createServer` checks the deployment before anything starts, within its import budget.
export { checkKeyPrefix } from "../cluster/deployment";

/**
 * Socket.IO server options `createServer` passes through; it sets `parser`
 * and `cors` itself, and refuses `connectionStateRecovery`: a recovered
 * socket would come back with its principal and rooms without
 * authenticating again.
 */
export type SocketOptions = Partial<
  Omit<ServerOptions, "parser" | "cors" | "connectionStateRecovery">
>;

/** Socket.IO's CORS setting for the handshake and polling requests. */
export type SocketCors = Partial<ServerOptions>["cors"];

/** Settings of {@link createSocketServer}. */
export interface SocketServerSettings extends Omit<SocketContext, "meter"> {
  readonly resolvePrincipal: ResolvePrincipal;
  readonly loadServiceAccess: ServerAuth["loadServiceAccess"];
  readonly binary: boolean;
  /** The legacy shim's settings, or `undefined` when 4.x clients are refused. */
  readonly legacyWire: ConnectionSettings["legacyWire"] | undefined;
  readonly cors: SocketCors;
  readonly socket: SocketOptions | undefined;
  readonly rateLimit: SocketRateLimitOptions | false;
  readonly extensions: readonly SocketExtension[];
  /** The dispatcher's live data: its extension serves `qd:sub`, and it is given the server. */
  readonly live?: LiveData;
  /** Where a cluster's shared state lives, behind a cluster adapter (`createServer`'s `cluster`). */
  readonly cluster?: ClusterOptions;
  /** The dispatcher's loop watch, which counts the rate limiter's refusals too. */
  readonly loops?: SocketLimitContext["loops"];
  /** Whether the server serves peer links (`createServer`'s `peers`): its hello says so. */
  readonly peers?: boolean;
  /** Told whenever a user's sockets are ended on request, here or on another node. */
  readonly onDisconnectUser?: DisconnectListener | undefined;
}

/** The Socket.IO side of a quickdraw server. */
export interface SocketServer {
  readonly io: QuickdrawIo;
  /** Tells every client to reconnect at a random moment within `withinMs`. */
  rotate(withinMs: number): void;
  /** Reloads `userId`'s service grants into their sockets' principals and sends them `qd:access`. */
  refresh(userId: string): Promise<ServiceGrants>;
  /**
   * How many times this process applied new grants to a user (`refresh`,
   * another node's broadcast): the server's in-process callers load the
   * grants they hold again once it rises.
   */
  regrants(): number;
  /** Disconnects `userId`'s sockets (of one session) on every node; returns how many this node ended. */
  disconnectUser(userId: string, options?: DisconnectUserOptions): number;
  /** Stops what runs in the background (a degraded node's probes): the server closes. */
  stop(): void;
}

/** What `qd:hello` announces of peer links, on a server that serves them. */
const PEER_LIMITS: HelloPeerLimits = Object.freeze({
  maxLinks: MAX_PEER_LINKS,
  maxMessageBytes: MAX_PEER_MESSAGE_BYTES,
  relayRate: PEER_RELAY_RATE,
  relayBurst: PEER_RELAY_BURST,
  relayBytesPerSecond: PEER_RELAY_BYTES_PER_SECOND,
  relayBytesBurst: PEER_RELAY_BYTES_BURST,
});

/** The optional features a server announces: `binary` and `peer`, when on. */
function featuresOf(settings: SocketServerSettings): readonly string[] {
  return Object.freeze([
    ...(settings.binary ? ["binary"] : []),
    ...(settings.peers === true ? ["peer"] : []),
  ]);
}

/** The part of `qd:hello` every socket of the server shares; `onConnection` adds the principal's. */
function helloFrame(settings: SocketServerSettings): ServerHello {
  const { limits } = settings.dispatcher;
  return Object.freeze({
    protocol: PROTOCOL_VERSION,
    server: QUICKDRAW_VERSION,
    // New each time a server starts: a client tells a restart from a blip by it.
    serverId: crypto.randomUUID(),
    limits: Object.freeze({
      maxInFlightQueries: limits.maxInFlightQueries,
      maxQueuedQueries: limits.maxQueuedQueries,
      maxSubscribeIds: MAX_SUBSCRIBE_IDS,
      callTimeoutMs: limits.callTimeoutMs,
      subscriptions: Object.freeze({
        maxInFlight: limits.subscriptions.maxInFlight,
        maxQueued: limits.subscriptions.maxQueued,
        maxEntityIds: MAX_ENTITY_IDS_PER_SOCKET,
        maxScopes: MAX_SCOPES_PER_SOCKET,
        maxTopics: MAX_TOPICS_PER_SOCKET,
      }),
      ...(settings.peers === true ? { peers: PEER_LIMITS } : {}),
    }),
    features: featuresOf(settings),
  });
}

/** Attaches a Socket.IO server to `httpServer` and serves the dispatcher over it. */
export function createSocketServer(
  httpServer: HttpServer,
  settings: SocketServerSettings,
): SocketServer {
  const meter = createReplyMeter(settings.binary);
  const io: QuickdrawIo = new Server(httpServer, {
    ...settings.socket,
    ...(settings.cors === undefined ? {} : { cors: settings.cors }),
    ...(meter.parser === undefined ? {} : { parser: meter.parser }),
  });
  // Before anything sends to or hears from the other nodes: every event carries the deployment.
  registerClusterDeployment(io, settings.cluster);
  // `setupRedisAdapter` gives the adapter it builds this request timeout.
  registerClusterTimeout(io, settings.cluster?.timeoutMs);
  // A stream push to the other nodes carries its items' binary values beside them.
  registerBinary(io, settings.binary);
  const context: SocketContext = {
    dispatcher: settings.dispatcher,
    logger: settings.logger,
    meter,
  };
  const probe = adapterProbe(io, settings.socket?.adapter !== undefined);
  const broadcasts = serveBroadcasts(io, settings.logger, settings.cluster?.timeoutMs);
  settings.live?.attach(io, probe, settings.cluster, broadcasts);
  const grants = nodeGrants({
    io,
    load: settings.loadServiceAccess,
    live: settings.live,
    logger: settings.logger,
  });
  listenForGrants(grants);
  const disconnects = { io, probe, logger: settings.logger, heard: settings.onDisconnectUser };
  listenForDisconnects(disconnects);
  io.use(protocolMiddleware(settings.legacyWire !== undefined, context));
  io.use(authMiddleware(followHandshakes(grants, settings.resolvePrincipal), context));
  // Before the connection handler: the limiter's `socket.use` middleware must
  // come before the legacy shim's, so it counts each 4.x call before it runs.
  if (settings.rateLimit !== false) {
    applySocketRateLimit(io, settings.rateLimit, { ...context, loops: settings.loops });
  }
  io.on(
    "connection",
    onConnection({
      ...context,
      hello: helloFrame(settings),
      extensions:
        settings.live === undefined
          ? settings.extensions
          : [...settings.extensions, settings.live.extension],
      legacyExtensions: settings.live === undefined ? [] : [settings.live.legacyExtension],
      legacyCallers: new Set(),
      // A server that refuses 4.x clients has no 4.x socket to read it.
      legacyWire: settings.legacyWire ?? { aliases: new Map() },
    }),
  );
  return {
    io,
    rotate: (withinMs) => rotate(io, withinMs),
    refresh: (userId) => refreshGrants({ ...grants, probe, broadcasts }, userId),
    regrants: () => regrantsOf(io),
    disconnectUser: (userId, options) => disconnectUser(disconnects, userId, options),
    stop: () => {
      broadcasts.close();
    },
  };
}
