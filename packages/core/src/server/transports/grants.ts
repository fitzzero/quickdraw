// A user's service grants on the open sockets of a node, and how they change
// (RFC 0003 section 4.4): `server.access.refresh(userId)` on this node, or
// on another one behind a cluster adapter, which broadcasts what it read.
//
// Broadcasts are not ordered between or even within nodes, so the grants one
// carries are never given to a socket. What they lack is taken away at once,
// whether or not this node can read the user's grants; then the node reads
// them itself (`auth.loadServiceAccess`), which sets them. Reads overlap too,
// and `grantReads.ts` orders them, a `refresh` on this node included, so a
// node ends with what is stored. When the read fails, the sockets keep at
// most what they held.

import type { Logger } from "../../contract/logger";
import { SERVER_EVENTS, userRoom } from "../../contract/names";
import type { ClusterBroadcasts } from "../cluster/broadcasts";
import { onNodeEvent } from "../cluster/deployment";
import type { AdapterProbe } from "../emit/hub";
import { describeError } from "../pipeline/metrics";
import type { ServerAuth, ServiceGrants } from "./auth";
import {
  createGrantReads,
  lowerGrants,
  sameGrants,
  type FinishedRead,
  type GrantReads,
  type HeldGrants,
} from "./grantReads";
import type { LiveData } from "./pushes";
import type { QuickdrawIo, QuickdrawServerSocket } from "./types";

/** The server-to-server event reloaded grants are broadcast on behind a cluster adapter. */
export const GRANTS_EVENT = "quickdraw:grants";

const REGRANTS = new WeakMap<object, number>();

/**
 * How many times this process applied new grants to a user of the server
 * `io` serves (`access.refresh`, a written grant, another node's broadcast):
 * the server's in-process callers load the grants they hold again once it
 * rises (`../caller.ts`).
 */
export function regrantsOf(io: object): number {
  return REGRANTS.get(io) ?? 0;
}

/** This process's sockets of `userId`. */
function socketsOf(io: QuickdrawIo, userId: string): QuickdrawServerSocket[] {
  return [...(io.sockets.adapter.rooms.get(userRoom(userId)) ?? [])]
    .map((socketId) => io.sockets.sockets.get(socketId))
    .filter((socket) => socket !== undefined)
    .filter((socket) => socket.data.principal?.userId === userId);
}

/**
 * Puts the grants `next` makes of what each socket holds in the principal of
 * this process's sockets of `userId`; true when that changed any.
 */
function regrant(
  io: QuickdrawIo,
  userId: string,
  next: (held: HeldGrants) => ServiceGrants,
): boolean {
  REGRANTS.set(io, regrantsOf(io) + 1);
  let changed = false;
  for (const socket of socketsOf(io, userId)) {
    const { principal } = socket.data;
    if (principal !== null) {
      const serviceAccess = next(principal.serviceAccess);
      changed ||= !sameGrants(principal.serviceAccess, serviceAccess);
      socket.data.principal = { ...principal, serviceAccess };
    }
  }
  return changed;
}

/** What applying a user's grants on this node works with. */
export interface NodeGrants {
  readonly io: QuickdrawIo;
  readonly load: ServerAuth["loadServiceAccess"];
  readonly live: LiveData | undefined;
  readonly logger: Logger;
  /** The order of this node's reads of users' grants. */
  readonly reads: GrantReads;
}

/** What a server's `refreshGrants`, `listenForGrants` and `rereadAfterHandshake` share. */
export function nodeGrants(settings: Omit<NodeGrants, "reads">): NodeGrants {
  return Object.freeze({ ...settings, reads: createGrantReads() });
}

/** Applies what a read found, as its place among the user's reads allows; true when that changed a socket's grants. */
function applyRead(io: QuickdrawIo, userId: string, { may, grants }: FinishedRead): boolean {
  if (may === "nothing") {
    return false;
  }
  return regrant(io, userId, (held) => (may === "set" ? grants : lowerGrants(held, grants)));
}

/**
 * Reads `userId`'s grants for this node's sockets, which were told `told`
 * and hold at most that, and resolves their subscriptions again when that
 * changed them. Never rejects: false after a failure, which is logged and
 * leaves the sockets with what they hold.
 */
async function reread(node: NodeGrants, userId: string, told: HeldGrants): Promise<boolean> {
  const { io, load, live, logger } = node;
  const read = node.reads.begin(userId);
  let found: ServiceGrants;
  try {
    if (load === undefined) {
      throw new TypeError("this node has no auth.loadServiceAccess to read them with");
    }
    found = (await load(userId)) ?? {};
  } catch (error) {
    read.failed();
    logger.error(
      "Reading a user's changed grants failed; their sockets on this node got no new grant, and keep at most what they held until the grants are reloaded or the sockets reconnect",
      { category: "quickdraw.access", userId, error: describeError(error) },
    );
    return false;
  }
  const finished = read.done(found);
  const changed = applyRead(io, userId, finished);
  // The clients were told other grants, or may have been by a read that was overtaken.
  if (finished.may === "set" && (read.overlapped() || !sameGrants(found, told))) {
    io.local.to(userRoom(userId)).emit(SERVER_EVENTS.access, { serviceAccess: found });
  }
  try {
    if (changed) {
      await live?.regranted(userId);
    }
    return true;
  } catch (error) {
    logger.error("Resolving the subscriptions of a user whose grants changed failed", {
      category: "quickdraw.access",
      userId,
      error: describeError(error),
    });
    return false;
  }
}

/**
 * Applies grants another node reloaded, `sent`: what they lack is taken from
 * this node's sockets of the user at once, and the rest is up to this node's
 * own read, as `sent` may be older than what the sockets hold. Resolves with
 * whether `sent` is in effect here: before the read when it gives the sockets
 * nothing they do not hold, so a slow read holds up no removal.
 */
async function applySent(node: NodeGrants, userId: string, sent: ServiceGrants): Promise<boolean> {
  const { io, live, reads } = node;
  regrant(io, userId, (held) => lowerGrants(held, sent));
  const resolved = live?.regranted(userId);
  const sockets = socketsOf(io, userId);
  // Without a socket here nobody holds them; a read that is out may still be out of date.
  const applied =
    sockets.length > 0 || reads.reading(userId) ? reread(node, userId, sent) : undefined;
  const waits = !sockets.every(({ data }) => sameGrants(data.principal?.serviceAccess, sent));
  await resolved;
  return waits ? ((await applied) ?? true) : true;
}

/**
 * Listens for grants other nodes of its deployment reloaded, and applies
 * them to this node's sockets (`applySent`); the node that reloaded them
 * waits for the answer, sent once this node's subscriptions of the user are
 * resolved again. Another deployment's grants are answered and never applied.
 */
export function listenForGrants(node: NodeGrants): void {
  const { io, logger } = node;
  onNodeEvent(io, logger, GRANTS_EVENT, (broadcast, answer) => {
    const { userId, serviceAccess } = (broadcast ?? {}) as {
      readonly userId?: unknown;
      readonly serviceAccess?: unknown;
    };
    const grants = typeof serviceAccess === "object" && serviceAccess !== null;
    if (typeof userId !== "string" || userId.length === 0 || !grants) {
      answer(false);
      return;
    }
    applySent(node, userId, serviceAccess as ServiceGrants).then(answer, (error: unknown) => {
      answer(false);
      logger.error("Resolving the subscriptions of a user another node regranted failed", {
        category: "quickdraw.access",
        userId,
        error: describeError(error),
      });
    });
  });
}

/**
 * Reads a user's grants again for a socket that connected while grants were
 * applied on this node: the ones its handshake loaded may be older, and the
 * socket was in no room yet when they were applied. Call it before the
 * middleware that authenticates.
 */
export function rereadAfterHandshake(node: NodeGrants): void {
  const { io, load } = node;
  if (load === undefined) {
    return;
  }
  const began = new WeakMap<object, number>();
  io.use((socket, next) => {
    began.set(socket, regrantsOf(io));
    next();
  });
  io.on("connection", (socket) => {
    const { principal } = socket.data;
    if (principal !== null && began.get(socket) !== regrantsOf(io)) {
      void reread(node, principal.userId, principal.serviceAccess);
    }
  });
}

/** What `refreshGrants` works with besides the user. */
export interface GrantsContext extends NodeGrants {
  readonly probe: AdapterProbe;
  /** Sends the reloaded grants to the other nodes, behind a cluster adapter. */
  readonly broadcasts: ClusterBroadcasts;
}

/**
 * `server.access.refresh(userId)`: reloads the user's grants, applies them on
 * every node (broadcast behind a cluster adapter, resolving once every node
 * applied them, at most `cluster.timeoutMs`, and without waiting while the
 * broadcasts are degraded: `../cluster/broadcasts.ts`), sends them to the
 * user's sockets as `qd:access`, and resolves this node's subscriptions of
 * the user again. When a read that began later overtook this one, the grants
 * are the ones that found.
 */
export async function refreshGrants(
  context: GrantsContext,
  userId: string,
): Promise<ServiceGrants> {
  const { io, load, live, probe, reads } = context;
  if (load === undefined) {
    throw new TypeError("access.refresh needs auth.loadServiceAccess to reload a user's grants");
  }
  const read = reads.begin(userId);
  let found: ServiceGrants;
  try {
    found = (await load(userId)) ?? {};
  } catch (error) {
    read.failed();
    throw error;
  }
  const finished = read.done(found);
  const serviceAccess = finished.grants;
  const others = probe.local()
    ? undefined
    : context.broadcasts.broadcast(GRANTS_EVENT, { userId, serviceAccess });
  applyRead(io, userId, finished);
  io.to(userRoom(userId)).emit(SERVER_EVENTS.access, { serviceAccess });
  await Promise.all([others, live?.regranted(userId)]);
  return serviceAccess;
}
