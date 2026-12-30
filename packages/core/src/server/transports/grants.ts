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
//
// A node tells its own pages alone (`qd:access`), each what its socket holds,
// right after it set that. So no page hears of grants that its node does not
// give it yet, or still gives it.

import { SERVER_EVENTS, userRoom } from "../../contract/names";
import type { ClusterBroadcasts } from "../cluster/broadcasts";
import { onNodeEvent } from "../cluster/deployment";
import type { AdapterProbe } from "../emit/hub";
import { describeError } from "../pipeline/metrics";
import type { ResolvePrincipal, ServiceGrants } from "./auth";
import {
  lowerGrants,
  sameGrants,
  type FinishedRead,
  type GrantRead,
  type HeldGrants,
} from "./grantReads";
import type { NodeGrants } from "./grantState";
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

/** Counts one more application of new grants, for the in-process callers. */
function countRegrant(io: QuickdrawIo): void {
  REGRANTS.set(io, regrantsOf(io) + 1);
}

/** The sockets whose grants a step changed; their pages are told. */
type Changed = ReadonlySet<QuickdrawServerSocket>;

/** This process's sockets of `userId`. */
export function socketsOf(io: QuickdrawIo, userId: string): QuickdrawServerSocket[] {
  return [...(io.sockets.adapter.rooms.get(userRoom(userId)) ?? [])]
    .map((socketId) => io.sockets.sockets.get(socketId))
    .filter((socket) => socket !== undefined)
    .filter((socket) => socket.data.principal?.userId === userId);
}

/**
 * Tells the page of `socket` which grants the socket holds; nothing once it
 * has left, as its page may be back on another one. Never throws, so telling
 * a page holds up neither the other sockets' grants nor their subscriptions.
 */
function tell({ logger }: NodeGrants, socket: QuickdrawServerSocket): void {
  if (!socket.connected) {
    return;
  }
  const { principal } = socket.data;
  try {
    socket.emit(SERVER_EVENTS.access, { serviceAccess: principal?.serviceAccess ?? {} });
  } catch (error) {
    logger.error("Telling a page which grants its user holds now failed", {
      category: "quickdraw.access",
      userId: principal?.userId,
      error: describeError(error),
    });
  }
}

/** Tells the pages of `sockets` that `told` does not name. */
function tellOthers(
  node: NodeGrants,
  sockets: readonly QuickdrawServerSocket[],
  told: Changed,
): void {
  for (const socket of sockets) {
    if (!told.has(socket)) {
      tell(node, socket);
    }
  }
}

/**
 * Puts the grants `next` makes of what each socket holds in the principal of
 * this process's sockets of `userId`. Tells the page of each socket that this
 * changed, and returns those sockets.
 */
function regrant(
  node: NodeGrants,
  userId: string,
  next: (held: HeldGrants) => ServiceGrants,
): Changed {
  const changed = new Set<QuickdrawServerSocket>();
  for (const socket of socketsOf(node.io, userId)) {
    const { principal } = socket.data;
    if (principal !== null) {
      const serviceAccess = next(principal.serviceAccess);
      socket.data.principal = { ...principal, serviceAccess };
      if (!sameGrants(principal.serviceAccess, serviceAccess)) {
        changed.add(socket);
        tell(node, socket);
      }
    }
  }
  return changed;
}

/** Applies what a read found, as its place among the user's reads allows; returns the sockets it changed (`regrant`). */
function applyRead(node: NodeGrants, userId: string, { may, grants }: FinishedRead): Changed {
  if (may === "nothing") {
    return new Set();
  }
  return regrant(node, userId, (held) => (may === "set" ? grants : lowerGrants(held, grants)));
}

/**
 * Reads `userId`'s grants (`read`) for this node's sockets, and resolves their
 * subscriptions again when that changed them, after the pass the message
 * itself made. The pages of `waiting` hear once the read is over, whatever it
 * found. Never rejects: false after a failure, which is logged and leaves the
 * sockets with what they hold.
 */
async function reread(
  node: NodeGrants,
  userId: string,
  read: GrantRead,
  waiting: readonly QuickdrawServerSocket[] = [],
): Promise<boolean> {
  const { load, logger, passes } = node;
  let found: ServiceGrants;
  try {
    if (load === undefined) {
      throw new TypeError("this node has no auth.loadServiceAccess to read them with");
    }
    found = (await load(userId)) ?? {};
  } catch (error) {
    read.failed();
    tellOthers(node, waiting, new Set());
    logger.error(
      "Reading a user's changed grants failed; this read gave their sockets on this node nothing, and they keep what they hold until another read finds the grants or the sockets reconnect",
      { category: "quickdraw.access", userId, error: describeError(error) },
    );
    return false;
  }
  const changed = applyRead(node, userId, read.done(found));
  tellOthers(node, waiting, changed);
  try {
    if (changed.size > 0) {
      await passes.after(userId);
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
 * own read, as `sent` may be older than what the sockets hold. A page that
 * loses something hears at once, and so does one whose socket holds `sent`
 * already; the others hear after the read, when their sockets hold what they
 * are given. Resolves with whether `sent` is in effect
 * here: before the read when it gives the sockets nothing they do not hold,
 * so a slow read holds up no removal.
 */
async function applySent(node: NodeGrants, userId: string, sent: ServiceGrants): Promise<boolean> {
  const { io, handshakes, passes, reads } = node;
  handshakes.applied(userId);
  countRegrant(io);
  const lowered = regrant(node, userId, (held) => lowerGrants(held, sent));
  const resolved = passes.now(userId);
  const sockets = socketsOf(io, userId);
  const holdsSent = ({ data }: QuickdrawServerSocket): boolean =>
    sameGrants(data.principal?.serviceAccess, sent);
  tellOthers(node, sockets.filter(holdsSent), lowered);
  const waiting = sockets.filter((socket) => !lowered.has(socket) && !holdsSent(socket));
  // Without a socket here nobody holds them; a read that is out may still be out of date.
  const applied =
    sockets.length > 0 || reads.reading(userId)
      ? reread(node, userId, reads.begin(userId), waiting)
      : undefined;
  const waits = !sockets.every(holdsSent);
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
 * `resolve`, which authenticates `node`'s handshakes, with a second read for
 * a socket whose own user's grants were reloaded, here or on another node,
 * during its handshake: the ones it loaded may be older (`Handshakes` in
 * `grantState.ts`). When that read fails, a socket keeps what it brought
 * until another one finds the grants.
 */
export function followHandshakes(node: NodeGrants, resolve: ResolvePrincipal): ResolvePrincipal {
  const { io, load, handshakes, reads } = node;
  if (load === undefined) {
    return resolve;
  }
  io.on("connection", (socket) => {
    const { principal } = socket.data;
    if (handshakes.connected(socket) && principal !== null) {
      const { userId } = principal;
      void reread(node, userId, reads.beginAgain(userId));
    }
  });
  return handshakes.following(resolve);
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
 * broadcasts are degraded: `../cluster/broadcasts.ts`), and resolves this
 * node's subscriptions of the user again. Every node tells its own pages of
 * the user (`qd:access`), also when nothing changed: an app may call this to
 * have them load again. When a read that began later overtook this one, the
 * grants are the ones that found.
 */
export async function refreshGrants(
  context: GrantsContext,
  userId: string,
): Promise<ServiceGrants> {
  const { handshakes, io, load, passes, probe, reads } = context;
  if (load === undefined) {
    throw new TypeError("access.refresh needs auth.loadServiceAccess to reload a user's grants");
  }
  handshakes.applied(userId);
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
  countRegrant(io);
  tellOthers(context, socketsOf(io, userId), applyRead(context, userId, finished));
  await Promise.all([others, passes.now(userId)]);
  return serviceAccess;
}
