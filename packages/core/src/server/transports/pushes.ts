// What a quickdraw server pushes on the app's request, and how the other
// nodes of a cluster hear of it (RFC 0003 sections 4.4 and 8.3):
//
// - `qd:rotate`: every client reconnects within a jitter window;
// - `server.access.refresh(userId)`: the user's grants are reloaded, put in
//   the principal of their sockets, told to their pages (`qd:access`), and their
//   entity subscriptions are resolved again (a lost `Admin` grant can end
//   them). Behind a cluster adapter the reloaded grants are broadcast, so
//   every node updates its own sockets of the user and tells their pages.
//   Messages about one user can arrive in another order than they were sent
//   in, so one only ever takes grants away, at once; what a user is given a
//   node reads itself (`auth.loadServiceAccess`), and ends with the newest
//   read (`grants.ts`);
// - `server.access.disconnectUser(userId, { sessionId? })`: the user's
//   sockets (of one session) are disconnected, on every node, and every
//   node's services hear of it (`onDisconnectUser`), with or without a socket.
//
// The adapter probe tells the live data whether rooms are local: true while
// the server runs the in-memory adapter it was created with. Every event to
// the other nodes carries this server's deployment, and a node applies only
// its own deployment's (`../cluster/deployment.ts`).

import type { Logger } from "../../contract/logger";
import { SERVER_EVENTS, userRoom } from "../../contract/names";
import { emitToNodes, onNodeEvent } from "../cluster/deployment";
import type { ClusterBroadcasts } from "../cluster/broadcasts";
import type { ClusterOptions } from "../cluster/revisions";
import type { UserDisconnect } from "../context";
import type { AdapterProbe } from "../emit/hub";
import { socketSessionExpiryOf, socketSessionOf } from "./auth";
import type { SocketExtension } from "./socketio";
import type { QuickdrawIo, QuickdrawServerSocket } from "./types";

export type { ClusterOptions } from "../cluster/revisions";
export { serveBroadcasts } from "../cluster/broadcasts";
export { registerClusterDeployment } from "../cluster/deployment";
export { registerClusterTimeout } from "../cluster/acks";
export { registerBinary } from "../cluster/binary";
export {
  followHandshakes,
  GRANTS_EVENT,
  listenForGrants,
  refreshGrants,
  regrantsOf,
} from "./grants";
export { nodeGrants } from "./grantState";

/** The server-to-server event `server.access.disconnectUser` is broadcast on behind a cluster adapter. */
export const DISCONNECT_USER_EVENT = "quickdraw:disconnect-user";

/** Options of `server.access.disconnectUser`. */
export interface DisconnectUserOptions {
  /** End only the sockets that authenticated with this session (`recordSocketSession`). */
  readonly sessionId?: string;
  /** Why, for the log and the services' `onDisconnectUser`. */
  readonly reason?: string;
}

/** What the socket server needs of its dispatcher's live data (`emit/live.ts`). */
export interface LiveData {
  readonly extension: SocketExtension;
  /** What a 4.x socket of the legacy shim gets instead of `extension`. */
  readonly legacyExtension: SocketExtension;
  attach(
    io: QuickdrawIo,
    probe: AdapterProbe,
    cluster?: ClusterOptions,
    broadcasts?: ClusterBroadcasts,
  ): void;
  regranted(userId: string): Promise<void>;
}

/**
 * The adapter probe of `io`: local while the server's adapter is the
 * in-memory one it was created with. An adapter given in the Socket.IO
 * options (`configured`) counts as a cluster adapter, like one an app sets
 * later with `io.adapter(...)` (`setupRedisAdapter`).
 */
export function adapterProbe(io: QuickdrawIo, configured: boolean): AdapterProbe {
  const initial = configured ? undefined : io.adapter();
  return Object.freeze({ local: () => initial !== undefined && io.adapter() === initial });
}

/** Sends `qd:rotate` to every client. */
export function rotate(io: QuickdrawIo, withinMs: number): void {
  if (typeof withinMs !== "number" || !Number.isFinite(withinMs) || withinMs < 0) {
    throw new TypeError("rotate: withinMs must be a number of milliseconds, 0 or more");
  }
  io.emit(SERVER_EVENTS.rotate, { withinMs });
}

/** Disconnects this process's sockets of `userId` (of one session, with `sessionId`); returns how many. */
function disconnectHere(io: QuickdrawIo, userId: string, sessionId: string | undefined): number {
  let ended = 0;
  for (const socketId of [...(io.sockets.adapter.rooms.get(userRoom(userId)) ?? [])]) {
    const socket = io.sockets.sockets.get(socketId);
    const own = socket?.data.principal?.userId === userId;
    if (
      socket !== undefined &&
      own &&
      (sessionId === undefined || socketSessionOf(socket) === sessionId)
    ) {
      socket.disconnect(true);
      ended += 1;
    }
  }
  return ended;
}

/** The longest delay a timer keeps: `setTimeout` fires a longer one at once. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Disconnects `socket` when the session it authenticated with expires
 * (`recordSocketSession` with an expiry, as `socketAuth` records it; the
 * 5.1 audit's AUTH-4): the client gets `io server disconnect` and does not
 * reconnect on its own, and its next connect is authenticated afresh. An
 * expiry past the longest timer is waited out in steps; the wait ends when
 * the socket disconnects. Never in the call itself, so the connection's
 * other listeners see the socket connect, then disconnect. Nothing for a
 * socket recorded without an expiry.
 */
export function endAtSessionExpiry(socket: QuickdrawServerSocket, logger: Logger): void {
  const expiresAt = socketSessionExpiryOf(socket);
  if (expiresAt === undefined) {
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  socket.once("disconnect", () => {
    clearTimeout(timer);
  });
  const wait = (): void => {
    timer = setTimeout(arm, Math.min(Math.max(expiresAt - Date.now(), 0), MAX_TIMER_MS));
    timer.unref();
  };
  const arm = (): void => {
    if (expiresAt > Date.now()) {
      wait();
      return;
    }
    logger.debug("Disconnected a socket whose session expired", {
      category: "quickdraw.socket",
      socketId: socket.id,
    });
    socket.disconnect(true);
  };
  wait();
}

/** Hears whose sockets this node was told to end, once it did: the services' `onDisconnectUser`. */
export type DisconnectListener = (gone: UserDisconnect) => void;

/** What is said of a disconnect, to the other nodes and to the services: only what the caller gave. */
function disconnectOf(
  userId: string,
  sessionId: string | undefined,
  reason: string | undefined,
): UserDisconnect {
  return Object.freeze({
    userId,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(reason === undefined ? {} : { reason }),
  });
}

/** A broadcast `disconnectUser`, read; `undefined` for anything else. */
function readDisconnect(value: unknown): UserDisconnect | undefined {
  const { userId, sessionId, reason } = (value ?? {}) as Readonly<Record<string, unknown>>;
  if (typeof userId !== "string" || userId.length === 0) {
    return undefined;
  }
  const text = (part: unknown): string | undefined => (typeof part === "string" ? part : undefined);
  return disconnectOf(userId, text(sessionId), text(reason));
}

/** What a disconnect works with besides the user. */
export interface DisconnectContext {
  readonly io: QuickdrawIo;
  readonly probe: AdapterProbe;
  readonly logger: Logger;
  /** `undefined` when no service has an `onDisconnectUser`. */
  readonly heard: DisconnectListener | undefined;
}

/**
 * `server.access.disconnectUser(userId, options)`: disconnects every socket
 * of the user on this node (only those of one session with `sessionId`), and,
 * behind a cluster adapter, tells every other node to do the same. For a
 * session the app revoked (`createAuthRoutes`' `onRevoke`): a socket keeps
 * the principal it authenticated with until it reconnects (or until its
 * session expires, when that was recorded: `endAtSessionExpiry`), and its
 * reconnect is authenticated afresh. `heard` is told on every node, also
 * where the user has no socket. Returns how many sockets this node ended.
 */
export function disconnectUser(
  { io, probe, logger, heard }: DisconnectContext,
  userId: string,
  options: DisconnectUserOptions = {},
): number {
  if (typeof userId !== "string" || userId.length === 0) {
    throw new TypeError("access.disconnectUser: pass the user's id");
  }
  const { sessionId, reason } = options;
  const gone = disconnectOf(userId, sessionId, reason);
  if (!probe.local()) {
    emitToNodes(io, DISCONNECT_USER_EVENT, gone);
  }
  const ended = disconnectHere(io, userId, sessionId);
  logger.info("Disconnected a user's sockets", {
    category: "quickdraw.socket",
    ...gone,
    sockets: ended,
  });
  heard?.(gone);
  return ended;
}

/** Listens for `disconnectUser` broadcasts from other nodes of its deployment, and ends this node's sockets they name. */
export function listenForDisconnects({
  io,
  logger,
  heard,
}: Omit<DisconnectContext, "probe">): void {
  onNodeEvent(io, logger, DISCONNECT_USER_EVENT, (broadcast) => {
    const request = readDisconnect(broadcast);
    if (request !== undefined) {
      disconnectHere(io, request.userId, request.sessionId);
      heard?.(request);
    }
  });
}
