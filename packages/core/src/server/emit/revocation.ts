// Revocation (RFC 0003 section 4.4). Each live subscription records the rows
// its level is derived from: its anchors. When a flush may have changed
// someone's level on an anchor (`dispatcher.access.onAccessChanged`), the
// subscriptions anchored there are resolved again, for the user the change
// names or for everyone:
//
// - below `Read` now: the socket leaves the row's room and gets
//   `qd:revoked { kind: "entity", reason: "access", s, id }`; a row this
//   process's flush deleted is left alone, since its own removal frame (`r`)
//   goes out next. Its subscribers stay in its room, and a create of that id
//   (reported as an access change too) resolves them again before the new
//   row's first frame;
// - another level: the socket moves to that level's room, and gets the row
//   again (`u`) when the two levels see different fields;
// - a lookup that fails denies, as everywhere else.
//
// In 4.1 a subscriber's tier was fixed when it subscribed and an access
// change took effect on re-subscribe (4.1 `src/server/BaseService.ts:171-175`).
// The access sink runs before the entity sink, so a socket a flush revokes
// never gets that flush's frames.
//
// Several nodes behind a cluster adapter each index their own sockets: a
// node broadcasts every access change it flushes (`serverSideEmit`), and each
// node re-resolves its own sockets. A changed `serviceAccess`
// (`server.access.refresh`) re-resolves the user's subscriptions the same way.
// Collection scopes, change topic watches and stream feeds are authorized
// again alongside, through the hooks they give (`collections/revocation.ts`,
// `topicRevocation.ts`, `realtime/streamRevocation.ts`). The access sink
// waits for every socket's re-resolution, a failed one included
// (`settleAll`), before the flush moves on to its frames: one socket's
// failure must not let a demoted socket receive them (the 5.1 audit's
// DATA-I1). All of them check a subscription through `recheck`, which says
// whose answer counts when two checks of it overlap.

import { SERVER_EVENTS, userRoom } from "../../contract/names";
import type { AccessChange } from "../access/changes";
import { onNodeEvent } from "../cluster/deployment";
import { describeError } from "../pipeline/metrics";
import type { QuickdrawServerSocket } from "../transports/types";
import type { Hub } from "./hub";
import { projectRow } from "./projection";
import { anchorsOf, resolveAccess, subscriberLevel } from "./resolve";
import type { EntitySubscription, SubscriptionEntry } from "./subscriptions";
import { strip } from "./tiers";

/** The server-to-server event an access change is broadcast on behind a cluster adapter. */
export const ACCESS_CHANGED_EVENT = "quickdraw:access-changed";

type Entries = readonly SubscriptionEntry[];

/**
 * By record, a row its page is still to be sent: the levels the page may have
 * it at, of which one or more see other fields than the record's. The socket
 * was in each one's room and got its frames, so all of them count until the
 * row was sent for that record.
 */
const OWED = new WeakMap<EntitySubscription, ReadonlySet<EntitySubscription["level"]>>();

/**
 * Sends the rows a page is `owed`, each given with the record it is owed for:
 * whole, at a new revision. A write may reach the page while the row is
 * read, at a later revision, and the client then drops this one as older. So
 * until it is sent, that write's frame is whole too (`resending` in
 * `subscriptions.ts`): either one leaves the page the fields of its level.
 * While checks of one user keep coming faster than the row is read, the page
 * gets it once they stop.
 */
async function resend(
  hub: Hub,
  socket: QuickdrawServerSocket,
  service: string,
  owed: ReadonlyMap<string, EntitySubscription>,
): Promise<void> {
  const target = hub.registry.services.get(service);
  const projection = target?.projections.get("entity");
  if (owed.size === 0 || target?.model === undefined || projection === undefined) {
    return;
  }
  const ids = [...owed.keys()];
  // Before the claim: a flush that takes a later revision finds it.
  const sent = hub.subscriptions.resending(service, ids);
  try {
    // Claimed before the read: behind a cluster's counter, no older than any frame the client holds.
    const rev = await hub.revisions.claim();
    const rows =
      (await hub.storage?.findMany(target.model, {
        where: { id: { in: ids } },
        select: projection.select,
      })) ?? [];
    for (const row of rows) {
      const id = typeof row.id === "string" ? row.id : "";
      const subscription = hub.subscriptions.get(socket, service, id);
      // Owed for another record by now: a later check answered, and sends the row once it may.
      if (subscription === undefined || (OWED.has(subscription) && subscription !== owed.get(id))) {
        continue;
      }
      const data = projectRow(projection, row);
      if (typeof data === "object" && data !== null) {
        OWED.delete(subscription);
        const hidden = projection.tiers.hidden(subscription.level);
        const d = strip(data as Readonly<Record<string, unknown>>, hidden);
        socket.emit(SERVER_EVENTS.entity, { t: "u", s: service, id, rev, d });
      }
    }
  } finally {
    sent();
  }
}

/**
 * Ends a subscription the principal may no longer read, unless the row is
 * deleted as far as this process's change log knows: the intake sink records
 * each flush before access is resolved, so a row created again counts as
 * existing. For a change another node broadcast, the log is trusted only
 * when the broadcast carried its row's state (`trustLog`), which was
 * recorded first: otherwise this process's log may be behind that node's
 * writes, and the change is never skipped.
 */
function revoke(
  hub: Hub,
  socket: QuickdrawServerSocket,
  entry: { readonly service: string; readonly id: string },
  trustLog: boolean,
): void {
  const { service, id } = entry;
  if (trustLog && hub.changeLog.removed(service, id)) {
    return;
  }
  if (hub.subscriptions.delete(socket, service, id) !== undefined) {
    socket.emit(SERVER_EVENTS.revoked, { kind: "entity", reason: "access", s: service, id });
  }
}

/** True when two levels see different fields of the service's entity. */
function seesOther(hub: Hub, service: string, a: string, b: string): boolean {
  const tiers = hub.registry.services.get(service)?.projections.get("entity")?.tiers;
  if (tiers === undefined || a === b) {
    return false;
  }
  const group = (level: string) =>
    tiers.groups.findIndex((tier) => tier.levels.some((l) => l === level));
  return group(a) !== group(b);
}

/** What overlapping checks of one subscription share, whichever record it has now. */
interface Order {
  /** How many of them began. */
  begun: number;
  /** Of those that answered, the one that began last. */
  answered: number;
  /** Which of them is the last second look; 0 without one. */
  second: number;
}

/**
 * By record, the order of its checks. A check that keeps a subscription
 * records it anew, and the order goes with it only while a later check is
 * out. Without it an older check that is still out is dropped, and a
 * subscription nobody checks takes no memory here.
 */
const ORDERS = new WeakMap<object, Order>();

/** A subscription's record: the rows its access is derived from (`anchorKey`s). */
interface Anchored {
  readonly anchors?: readonly string[];
}

/** What a check found of a subscription. */
export interface Answer<R> {
  readonly key: string;
  /** Its record until now. */
  readonly was: R;
  /** The record it gets, or `undefined` when it is over. */
  readonly next: R | undefined;
  /** A second look is out, and it may be over then: tell its page nothing yet. */
  readonly waits: boolean;
}

/** One kind of subscription of a socket, each under a key (a row's id, a room), as a check reads and changes it. */
export interface Checked<R extends Anchored> {
  /** The socket's record of the subscription now, or `undefined` once it ended. */
  readonly current: (key: string) => R | undefined;
  /**
   * Looks the subscriptions up: the new record of each that stays. One it
   * leaves out is over, each of them after a lookup that failed. Never rejects.
   */
  readonly look: (records: ReadonlyMap<string, R>) => Promise<ReadonlyMap<string, R>>;
  /** Applies the answers that count, before it returns; only what it sends may take longer. */
  readonly apply: (answers: readonly Answer<R>[]) => void | Promise<void>;
}

/** Begins a check of the subscription recorded as `record`: its order, and the check's place in it. */
function begin(record: object): { readonly order: Order; readonly turn: number } {
  const order = ORDERS.get(record) ?? { begun: 0, answered: 0, second: 0 };
  ORDERS.set(record, order);
  order.begun += 1;
  return { order, turn: order.begun };
}

/** True when `next` hangs on a row `was` did not, of a service with an access change since the first `since`. */
function missed(hub: Hub, since: number, was: Anchored, next: Anchored): boolean {
  const before = was.anchors ?? [];
  const added = (next.anchors ?? []).filter((anchor) => !before.includes(anchor));
  return added.length > 0 && hub.subscriptions.heardSince(since, added);
}

/**
 * Checks a socket's subscriptions of one kind, looked up together, and
 * applies the answers that count. A flush's changes wait for the flush
 * before, but one another node broadcast, a reload of grants or a write an
 * `onAccessChanged` listener makes waits for nothing, so checks of one
 * subscription overlap, and may answer in another order than they began in. A
 * check reads what is stored when it begins or later, and a change begins one
 * of each subscription it finds, so the last one to begin is new enough:
 *
 * - An answer counts unless a check that began later has answered. None waits
 *   for another, so one that never answers holds up nobody else's.
 * - A change finds subscriptions by the rows they are recorded under. A check
 *   that finds one on another row (a task that moved to another project)
 *   records it there, and looks again when that row may have changed since
 *   the check began. Its answer is in force at once, but it tells the page
 *   nothing until the second look or a later check has answered: the
 *   subscription may be over by then.
 *
 * A subscription that ended meanwhile, or that the client made anew, is left
 * alone: a subscribe settles its own races (`race.ts`).
 */
export async function recheck<R extends Anchored>(
  hub: Hub,
  socket: QuickdrawServerSocket,
  records: ReadonlyMap<string, R>,
  kind: Checked<R>,
): Promise<void> {
  // Both before the lookup: what counts is when a check began.
  const since = hub.subscriptions.accessChanges;
  const turns = [...records].map(([key, record]) => ({ key, ...begin(record) }));
  const found = await kind.look(records);
  const answers: Answer<R>[] = [];
  const again = new Map<string, R>();
  for (const { key, order, turn } of socket.connected ? turns : []) {
    const was = kind.current(key);
    // Ended, made anew by the client, or answered by a check that began later.
    if (was === undefined || ORDERS.get(was) !== order || order.answered > turn) {
      continue;
    }
    order.answered = turn;
    const next = found.get(key);
    if (next !== undefined && missed(hub, since, was, next)) {
      again.set(key, next);
      // It begins below, in this tick.
      order.second = order.begun + 1;
    }
    // Nobody needs the order any more once the last one to begin has answered.
    if (next !== undefined && turn < order.begun) {
      ORDERS.set(next, order);
    }
    answers.push({ key, was, next, waits: next !== undefined && turn < order.second });
  }
  const applied = kind.apply(answers);
  await (again.size > 0 ? settleAll([applied, recheck(hub, socket, again, kind)]) : applied);
}

/** The rows `ids` that stay, each at the level and anchors it has now: none without a principal, or after a failed lookup. */
async function lookRows(
  hub: Hub,
  socket: QuickdrawServerSocket,
  service: string,
  ids: readonly string[],
): Promise<Map<string, EntitySubscription>> {
  const { principal } = socket.data;
  const target = hub.registry.services.get(service);
  const found = new Map<string, EntitySubscription>();
  if (principal === null || target === undefined) {
    return found;
  }
  try {
    const access = await resolveAccess(hub, target, principal, ids);
    for (const id of ids) {
      const level = subscriberLevel(access, id);
      if (level !== undefined) {
        found.set(id, { level, anchors: anchorsOf(access, service, id) });
      }
    }
  } catch (error) {
    hub.logger.error(
      "Resolving subscribers' access again failed; their subscriptions are revoked",
      {
        category: "quickdraw.access",
        service,
        error: describeError(error),
      },
    );
  }
  return found;
}

/** Checks one socket's subscriptions to one service, and applies the new levels. */
async function reresolve(
  hub: Hub,
  socket: QuickdrawServerSocket,
  service: string,
  entries: Entries,
  trustLog: boolean,
): Promise<void> {
  const records = new Map(entries.map(({ id, subscription }) => [id, subscription]));
  await recheck(hub, socket, records, {
    current: (id) => hub.subscriptions.get(socket, service, id),
    look: async (asked) => await lookRows(hub, socket, service, [...asked.keys()]),
    apply: async (answers) => {
      const owed = new Map<string, EntitySubscription>();
      for (const { key: id, was, next, waits } of answers) {
        if (next === undefined) {
          revoke(hub, socket, { service, id }, trustLog);
          continue;
        }
        hub.subscriptions.set(socket, service, id, next);
        // Against the record until now, not the one this check began with: another may have moved it.
        const levels = new Set(OWED.get(was)).add(was.level);
        if ([...levels].some((level) => seesOther(hub, service, next.level, level))) {
          OWED.set(next, levels);
          if (!waits) {
            owed.set(id, next);
          }
        }
      }
      await resend(hub, socket, service, owed);
    },
  });
}

/**
 * Resolves the given subscriptions again, one engine call per socket and
 * service. `trustLog` unless the change came from another node without its
 * row's state.
 */
async function reresolveAll(
  hub: Hub,
  found: ReadonlyMap<QuickdrawServerSocket, Entries>,
  trustLog: boolean,
): Promise<void> {
  const work: Promise<void>[] = [];
  for (const [socket, entries] of found) {
    const byService = new Map<string, SubscriptionEntry[]>();
    for (const entry of entries) {
      byService.set(entry.service, [...(byService.get(entry.service) ?? []), entry]);
    }
    for (const [service, own] of byService) {
      work.push(reresolve(hub, socket, service, own, trustLog));
    }
  }
  await settleAll(work);
}

/**
 * Waits for every piece of `work` to settle, then rejects with the first
 * failure, if any: unlike `Promise.all`, it never moves on while some of the
 * work still runs.
 */
export async function settleAll(work: Iterable<unknown>): Promise<void> {
  const results = await Promise.allSettled(work);
  const failed = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failed !== undefined) {
    throw failed.reason instanceof Error
      ? failed.reason
      : new Error("A re-resolution failed", { cause: failed.reason });
  }
}

/**
 * An access change as it travels between nodes: with its row's state as the
 * flushing node's change log has it (the revision of its last write, and
 * whether that write deleted it), which the receiving node records in its
 * own log before resolving anything.
 */
export interface BroadcastChange extends AccessChange {
  readonly rev?: number;
  readonly removed?: boolean;
}

/** `change` with its row's state from this process's change log, for the other nodes. */
function withRowState(hub: Hub, change: AccessChange): BroadcastChange {
  const { service, id } = change;
  if (id === undefined) {
    return change;
  }
  return {
    ...change,
    rev: hub.changeLog.lastChange(service, id),
    removed: hub.changeLog.removed(service, id),
  };
}

/**
 * Broadcasts a change this process flushed and waits until every other node
 * has re-resolved what it concerns (each answers once it is done), at most
 * `cluster.timeoutMs`: the access sinks run before the frame sinks, so a
 * flush that revokes a subscription on another node sends that flush's
 * frames only once the subscription is gone there too. The wait holds this
 * node's later flushes too, so it is skipped while Valkey is not connected,
 * and after a node failed to answer in time until every node answers a
 * probe again (`../cluster/broadcasts.ts`): the frames then go out at once,
 * and a slower node may still hold a socket the change revoked.
 */
async function broadcastChange(hub: Hub, change: BroadcastChange): Promise<void> {
  await hub.broadcasts?.broadcast(ACCESS_CHANGED_EVENT, change);
}

/** What the subscriptions of a dispatcher do when access changes. */
export interface Revocation {
  /**
   * Re-resolves the subscriptions `change` concerns on this process. A change
   * this process flushed (`remote` false) is also broadcast to the other
   * nodes, behind a cluster adapter, with its row's state, and resolves once
   * they re-resolved theirs too (`broadcastChange`).
   */
  changed(change: BroadcastChange, remote: boolean): Promise<void>;
  /** Re-resolves every subscription of `userId`'s sockets on this process: their grants changed. */
  regranted(userId: string): Promise<void>;
}

/** More subscriptions an access change re-resolves: the collection scopes, the change topics, the stream feeds. */
export interface RevocationHook {
  /** Re-resolves the subscriptions `change` concerns on this process. */
  changed(change: AccessChange): Promise<void>;
  /**
   * Re-resolves every subscription of these sockets, whose user's grants
   * changed: `userId`'s, whose sockets on this process they are (none when
   * the user has none here).
   */
  regranted(sockets: readonly QuickdrawServerSocket[], userId: string): Promise<void>;
}

/**
 * The revocation of one dispatcher's subscriptions; `hooks` re-resolve the
 * collection scopes and the change topics alongside.
 */
export function createRevocation(hub: Hub, hooks: readonly RevocationHook[] = []): Revocation {
  return Object.freeze({
    async changed(change: BroadcastChange, remote: boolean): Promise<void> {
      hub.subscriptions.hear(change.service);
      const others =
        !remote && hub.io !== undefined && !hub.probe.local()
          ? broadcastChange(hub, withRowState(hub, change))
          : undefined;
      const trustLog = !remote || change.removed !== undefined;
      await settleAll([
        others,
        reresolveAll(hub, hub.subscriptions.matching(change), trustLog),
        ...hooks.map(async (hook) => await hook.changed(change)),
      ]);
    },
    async regranted(userId: string): Promise<void> {
      hub.subscriptions.accessChanges += 1;
      const { io } = hub;
      const found = new Map<QuickdrawServerSocket, Entries>();
      for (const socketId of io?.sockets.adapter.rooms.get(userRoom(userId)) ?? []) {
        const socket = io?.sockets.sockets.get(socketId);
        if (socket?.data.principal?.userId === userId) {
          found.set(socket, [...hub.subscriptions.entries(socket)]);
        }
      }
      const sockets = [...found.keys()];
      await settleAll([
        reresolveAll(hub, found, true),
        ...hooks.map(async (hook) => await hook.regranted(sockets, userId)),
      ]);
    },
  });
}

/** The row state a broadcast change carries, `{ rev, removed }`, when both are well formed. */
function rowStateOf(value: Readonly<Record<string, unknown>>): Partial<BroadcastChange> {
  const { rev, removed } = value;
  return Number.isSafeInteger(rev) && typeof removed === "boolean"
    ? { rev: rev as number, removed }
    : {};
}

/**
 * The access change another node broadcast, `{ service, id?, userId? }` with
 * its row's state when it names a row, or `undefined` for anything else.
 */
function readChange(value: unknown): BroadcastChange | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const fields = value as Readonly<Record<string, unknown>>;
  const { service, id, userId } = fields;
  if (typeof service !== "string" || service.length === 0) {
    return undefined;
  }
  const named = typeof id === "string" && id.length > 0;
  return {
    service,
    ...(named ? { id, ...rowStateOf(fields) } : {}),
    ...(typeof userId === "string" && userId.length > 0 ? { userId } : {}),
  };
}

/** Records the row state a broadcast change carries in this process's change log. */
function recordRowState(hub: Hub, change: BroadcastChange): void {
  if (change.id !== undefined && change.rev !== undefined && change.removed !== undefined) {
    hub.changeLog.record(change.service, change.id, change.rev, change.removed);
  }
}

/**
 * Listens for the access changes other nodes broadcast, on the server the
 * hub was given: each records its row's state in this process's change log,
 * has `forget` evict what it names from the access cache (that node's write
 * changed it), is resolved again, and is answered once it is (the flushing
 * node waits for every node's answer before it sends the flush's frames).
 */
export function listenForChanges(
  hub: Hub,
  revocation: Revocation,
  forget: (change: AccessChange) => void,
): void {
  if (hub.io === undefined) {
    return;
  }
  // Another deployment's change is answered and never applied (`../cluster/deployment.ts`).
  onNodeEvent(hub.io, hub.logger, ACCESS_CHANGED_EVENT, (broadcast, answer) => {
    const change = readChange(broadcast);
    if (change === undefined) {
      answer(false);
      return;
    }
    recordRowState(hub, change);
    forget(change);
    revocation.changed(change, true).then(
      () => {
        answer(true);
      },
      (error: unknown) => {
        answer(false);
        hub.logger.error("Revoking for an access change another node broadcast failed", {
          category: "quickdraw.access",
          service: change.service,
          error: describeError(error),
        });
      },
    );
  });
}
