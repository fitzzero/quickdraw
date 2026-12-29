// One `qd:sub` batch (RFC 0003 sections 4.3 and 6). It replaces 4.1's
// `subscribe` and `batchSubscribe` (4.1 `src/server/BaseService.ts:176-283`),
// which joined a row's rooms before reading the row (`:204-213`, `:252-264`),
// so a socket could sit in the room of a row that did not exist. Here a batch
// goes, in this order:
//
// 1. authorize every id in one engine call, which also gives the rows each
//    level is anchored on; an id below `Read` is `FORBIDDEN` and never read;
// 2. take the revision before any row is read: the last one taken, so reads
//    do not push revisions ahead of the clock (`currentRev`); behind a
//    cluster's counter, the counter's last one (`cluster/revisions.ts`);
// 3. find which held rows are unchanged ("not modified"): one narrow read of
//    the service's `versionColumn`, or the change log. A revision doesn't say
//    at which level the client got the row, so none is when the service's
//    levels see different fields: such a row is read again;
// 4. read the other allowed rows in one `findMany` with the entity
//    projection's select;
// 5. put the socket in the room of each row found, for its level, and record
//    the subscription and its anchors on `socket.data`. Access stands still
//    then: what changed while the rows were read is resolved first, as in
//    step 6, so no frame reaches the socket for a level it lost. A socket
//    holds at most `MAX_ENTITY_IDS_PER_SOCKET` rows (the 5.1 audit's COLL-4):
//    a batch whose new rows would pass it is refused whole, `CONFLICT`,
//    before step 1, and a row batches running at once left no room for is
//    answered `CONFLICT` here; a row held already never counts again;
// 6. settle the races: an access change while the batch ran (or a replaced
//    principal: new grants) re-resolves the rows it is about to answer, and
//    those it found lost so far, with the socket's principal as it is then,
//    never the one the batch began with (the 5.1 audit's LIVE-1: a demoted
//    Admin joined the Admin room and kept it), so a lowered grant denies, a
//    raised one answers at its level, and a row lost by one change and given
//    back by the next is read and joined after all; another identity, or
//    none, denies every row. A flush that touched
//    such a row after the revision (its frame may have gone out before the
//    join) re-reads that row (behind a cluster's counter, any flush on any
//    node: every one of them). So does a level that sees other fields: a
//    frame for the level before may have reached the page, and a client
//    keeps the newer revision. For the same reason a flush sends the rows
//    whole from the join to the answer. Then, while access keeps changing, the rows
//    are resolved again, at most `MAX_RECHECKS` times; a row that was still
//    moving is denied. A subscription the batch recorded and someone else
//    ended meanwhile (revocation, a disconnect) is `FORBIDDEN`. One someone
//    else recorded anew (a newer resolution, another batch of the page) is
//    theirs to change, and answered at its level, unless the batch finds the
//    row lost, which ends it: they may still be settling. A row the client
//    unsubscribed from meanwhile is answered all the same, so it is resolved
//    again too. One that is `FORBIDDEN` while the page still holds it from
//    before was lost by a change nobody heard yet: that change's check ends
//    it, or sends the row when it is back by then (`denied`);
// 7. answer each id: its row stripped for its level, "not modified", or why
//    not.
//
// Revocation finds a socket through the anchors its subscriptions record, so
// an access change made after a row was joined with its current anchors
// reaches the batch's subscription by itself; the rechecks cover changes
// made before that, on anchors the batch had not recorded yet.

import type { EntityResult, Revision } from "../../protocol/envelope";
import { currentRev } from "../rev";
import type { StorageRow } from "../storage";
import type { QuickdrawServerSocket } from "../transports/types";
import type { Hub, LiveService } from "./hub";
import { projectRow } from "./projection";
import { anchorsOf, resolveAccess, subscriberLevel } from "./resolve";
import { TOO_MANY_ROWS, type EntitySubscription } from "./subscriptions";
import { strip } from "./tiers";
import { rowVersions, sameAtEveryLevel, unchangedRows } from "./versions";

/** How often a subscribe resolves access again after its reads, while access keeps changing. */
export const MAX_RECHECKS = 3;

/** A `qd:sub` frame, read. */
export interface SubscribeRequest {
  readonly s: string;
  /** The ids, in request order; an id may repeat. */
  readonly ids: readonly string[];
  /** The revision the client holds, for each id it sent one for. */
  readonly held: ReadonlyMap<string, Revision>;
}

/** A `qd:sub` whose turn came. */
interface SubscribeAsk extends SubscribeRequest {
  /** Per id, how often the socket had unsubscribed from it when the frame arrived. */
  readonly unsubscribes: ReadonlyMap<string, number>;
}

/** One answered id: its level and anchors, the row read (none for "not modified", or not read yet), and the revision. */
interface Answer {
  readonly access: EntitySubscription;
  readonly row: StorageRow | undefined;
  readonly rev: Revision;
}

interface Batch {
  readonly hub: Hub;
  readonly socket: QuickdrawServerSocket;
  readonly target: LiveService;
  /** The principal the batch began with: step 1 resolves with it. */
  readonly principal: NonNullable<QuickdrawServerSocket["data"]["principal"]>;
  /** The access changes the process had seen when the batch last resolved access. */
  checkedAt: number;
  /** The socket's principal when the batch last resolved access. */
  resolvedWith: QuickdrawServerSocket["data"]["principal"];
  /** Per id, how often the socket had unsubscribed from it when the batch's frame arrived. */
  readonly unsubscribes: ReadonlyMap<string, number>;
  /** Per id, the socket's subscription when the batch began, if it had one. */
  readonly before: ReadonlyMap<string, EntitySubscription | undefined>;
  /** The rows found lost so far: looked up again with the others while access moves. */
  readonly denied: Set<string>;
  /** Answered rows the socket could not hold: past `MAX_ENTITY_IDS_PER_SOCKET` (`CONFLICT`). */
  readonly refused: Set<string>;
  readonly answers: Map<string, Answer>;
  /** Whether the batch put the socket in its rows' rooms (step 5). */
  entered: boolean;
  /** Ends what `join` noted: until the batch is answered, a flush sends its rows whole. */
  answered: () => void;
  /** The subscription the batch recorded for each row it joined, while the batch manages it. */
  readonly joined: Map<string, EntitySubscription>;
  /** The rows whose level or anchors the last recheck changed, or that it found lost while access moved. */
  moving: ReadonlySet<string>;
  /** The rows a frame for another level may have reached the page for since they were read: read again. */
  readonly overtaken: Set<string>;
}

const FORBIDDEN: EntityResult = Object.freeze({
  ok: false,
  e: Object.freeze({ code: "FORBIDDEN", message: "Insufficient permissions" }),
});

const NOT_FOUND: EntityResult = Object.freeze({
  ok: false,
  e: Object.freeze({ code: "NOT_FOUND", message: "No such row" }),
});

const CONFLICT: EntityResult = Object.freeze({
  ok: false,
  e: Object.freeze({ code: "CONFLICT", message: TOO_MANY_ROWS }),
});

/** The rows `ids`, read in one query with the entity projection's select. */
async function readRows(
  hub: Hub,
  target: LiveService,
  ids: readonly string[],
): Promise<Map<string, StorageRow>> {
  const projection = target.service.projections.get("entity");
  if (ids.length === 0 || projection === undefined || hub.storage === undefined) {
    return new Map();
  }
  const rows = await hub.storage.findMany(target.model, {
    where: { id: { in: [...ids] } },
    select: projection.select,
  });
  return new Map(rows.flatMap((row) => (typeof row.id === "string" ? [[row.id, row]] : [])));
}

/** True while the socket's subscription to the row is still the one the batch recorded. */
function isOwn(batch: Batch, id: string): boolean {
  const own = batch.joined.get(id);
  const current = batch.hub.subscriptions.get(batch.socket, batch.target.service.name, id);
  return own !== undefined && current === own;
}

/**
 * True once the batch may not put the socket in the row's room any more: the
 * socket is gone (indexed after its disconnect, it would stay in the index
 * forever), or the client unsubscribed from the row since it asked.
 */
function withdrawn(batch: Batch, id: string): boolean {
  const { hub, socket, target } = batch;
  const unsubscribes = hub.subscriptions.unsubscribes(socket, target.service.name, id);
  return !socket.connected || unsubscribes !== batch.unsubscribes.get(id);
}

/** Joins the room of one row to answer, unless the client withdrew it (`join`). */
function enter(batch: Batch, id: string, access: EntitySubscription): void {
  const { hub, socket, target } = batch;
  const service = target.service.name;
  if (withdrawn(batch, id)) {
    return;
  }
  if (!hub.subscriptions.hasRoom(socket, service, id)) {
    // Batches running at once filled the socket meanwhile.
    batch.answers.delete(id);
    batch.refused.add(id);
    return;
  }
  const held = hub.subscriptions.get(socket, service, id);
  if (held !== undefined && held !== batch.before.get(id)) {
    batch.overtaken.add(id);
  }
  hub.subscriptions.set(socket, service, id, access);
  batch.joined.set(id, access);
}

/**
 * Step 5: joins the room of each answered row, unless the client withdrew
 * it. A row the page held already, whose subscription was recorded anew since
 * the batch began, is read again: a check answered, and may have sent the row
 * for another level at a newer revision.
 *
 * From here to the answer a flush sends these rows whole, as it does a row
 * that is sent again (`resend` in `revocation.ts`). Its frame can reach the
 * page first, at a newer revision, and the client then drops the answer: a
 * patch would go onto whatever the page had before.
 */
function join(batch: Batch): void {
  const { hub, target } = batch;
  batch.entered = true;
  // Of every row the batch may still join: one found lost so far can join later.
  const ids = [...batch.answers.keys(), ...batch.denied];
  batch.answered = hub.subscriptions.resending(target.service.name, ids);
  for (const [id, { access }] of [...batch.answers]) {
    enter(batch, id, access);
  }
}

/** Answers the id with `result`, and ends the subscription the batch made; another's is left alone. */
function retract(batch: Batch, id: string, result: "denied" | "missing"): void {
  if (isOwn(batch, id)) {
    batch.hub.subscriptions.delete(batch.socket, batch.target.service.name, id);
  }
  batch.joined.delete(id);
  batch.answers.delete(id);
  if (result === "denied") {
    batch.denied.add(id);
  }
}

/**
 * Takes a subscription the batch does not own, if any, for its own: what
 * ends the row ends it too. Not once the client unsubscribed: one it has now
 * belongs to a later batch.
 */
function takeOver(batch: Batch, id: string): void {
  if (withdrawn(batch, id)) {
    return;
  }
  const current = batch.hub.subscriptions.get(batch.socket, batch.target.service.name, id);
  if (current !== undefined) {
    batch.joined.set(id, current);
  }
}

/**
 * A row the batch answers whose subscription is not the batch's (any more).
 * One the client unsubscribed from keeps its answer. Ended by someone else
 * (revocation, a disconnect): `FORBIDDEN`. Recorded anew by someone else
 * (revocation, or another batch): answered at its level.
 */
function release(batch: Batch, id: string, answer: Answer): void {
  batch.joined.delete(id);
  if (withdrawn(batch, id)) {
    return;
  }
  const current = batch.hub.subscriptions.get(batch.socket, batch.target.service.name, id);
  if (current === undefined) {
    retract(batch, id, "denied");
  } else {
    batch.answers.set(id, { ...answer, access: current });
  }
}

/** Releases every row to answer whose subscription is not the batch's. */
function releaseTaken(batch: Batch): void {
  for (const [id, answer] of [...batch.answers]) {
    if (!isOwn(batch, id)) {
      release(batch, id, answer);
    }
  }
}

function sameSubscription(a: EntitySubscription | undefined, b: EntitySubscription): boolean {
  return (
    a !== undefined &&
    a.level === b.level &&
    a.anchors.length === b.anchors.length &&
    a.anchors.every((anchor, index) => anchor === b.anchors[index])
  );
}

/** True when access changed, or the socket's principal was replaced, since the batch last resolved it. */
function accessMoved(batch: Batch): boolean {
  return (
    batch.hub.subscriptions.accessChanges !== batch.checkedAt ||
    batch.socket.data.principal !== batch.resolvedWith
  );
}

/** True when the two levels see other fields of the service's rows. */
function seesOther(batch: Batch, a: EntitySubscription["level"], b: typeof a): boolean {
  const tiers = batch.target.service.projections.get("entity")?.tiers;
  return tiers !== undefined && tiers.label(a) !== tiers.label(b);
}

/**
 * What a recheck does with one row to answer, which it found at `next`, or
 * lost (`undefined`). True when the row still moves: its record changed, or
 * it is lost and access moved again, so that someone else's record of it may
 * be the newer answer.
 */
function settleRow(
  batch: Batch,
  id: string,
  answer: Answer,
  next: EntitySubscription | undefined,
): boolean {
  const { hub, socket, target } = batch;
  const left = !batch.entered || withdrawn(batch, id);
  if (batch.entered && !isOwn(batch, id)) {
    release(batch, id, answer);
    if (next === undefined) {
      if (!left && accessMoved(batch)) {
        return true;
      }
      takeOver(batch, id);
    }
  }
  if (next === undefined) {
    retract(batch, id, "denied");
    return false;
  }
  if (left) {
    // Not in its room, or no longer: nothing to record, and the answer has the level of now.
    batch.answers.set(id, { ...answer, access: next });
    return false;
  }
  const own = batch.joined.get(id);
  if (own === undefined || sameSubscription(own, next)) {
    return false;
  }
  if (seesOther(batch, own.level, next.level)) {
    batch.overtaken.add(id);
  }
  hub.subscriptions.set(socket, target.service.name, id, next);
  batch.joined.set(id, next);
  batch.answers.set(id, { ...answer, access: next });
  return true;
}

/**
 * A row found lost so far that a recheck found at `next`: it is answered
 * after all, read with the rows that are read again. True when it joined its
 * room only now: it may have missed a change on its anchors.
 */
function readmit(batch: Batch, id: string, next: EntitySubscription): boolean {
  batch.denied.delete(id);
  batch.overtaken.add(id);
  batch.answers.set(id, { access: next, row: undefined, rev: 0 });
  if (batch.entered) {
    enter(batch, id, next);
  }
  return batch.joined.has(id);
}

/**
 * Step 6: access changed since the batch last resolved it, so the rows to
 * answer, and those found lost so far, are resolved again, with the socket's principal as it is now: the
 * same user's current grants, and nothing for another identity or none.
 */
async function recheckAccess(batch: Batch): Promise<void> {
  const { hub, target, principal, socket } = batch;
  if (!accessMoved(batch)) {
    return;
  }
  batch.checkedAt = hub.subscriptions.accessChanges;
  const now = socket.data.principal;
  batch.resolvedWith = now;
  batch.moving = new Set();
  const lost = [...batch.denied];
  const ids = [...batch.answers.keys(), ...lost];
  if (ids.length === 0 || !socket.connected) {
    return;
  }
  const access =
    now !== null && now.userId === principal.userId
      ? await resolveAccess(hub, target.service, now, ids)
      : undefined;
  const found = (id: string): EntitySubscription | undefined => {
    const level = access === undefined ? undefined : subscriberLevel(access, id);
    return access === undefined || level === undefined
      ? undefined
      : { level, anchors: anchorsOf(access, target.service.name, id) };
  };
  const moving = new Set<string>();
  for (const [id, answer] of [...batch.answers]) {
    if (settleRow(batch, id, answer, found(id))) {
      moving.add(id);
    }
  }
  for (const id of lost) {
    const next = found(id);
    if (next !== undefined && readmit(batch, id, next)) {
      moving.add(id);
    }
  }
  batch.moving = moving;
}

/**
 * The rows to answer that a flush may have touched after they were read, or
 * whose level sees other fields now, and the revision to read them again at.
 * This process's change log names the first; it sees only this process's
 * flushes, so behind a cluster's counter every row is read again once any
 * node took a revision since.
 */
async function staleRows(
  batch: Batch,
): Promise<{ readonly stale: string[]; readonly fresh: Revision }> {
  const { hub, target, overtaken } = batch;
  if (hub.revisions.shared()) {
    const revs = [...batch.answers].flatMap(([id, { rev }]) => (overtaken.has(id) ? [] : [rev]));
    const moved = revs.length > 0 ? await hub.revisions.movedPast(Math.min(...revs)) : undefined;
    if (moved !== undefined) {
      return { stale: [...batch.answers.keys()], fresh: moved };
    }
    const fresh = overtaken.size > 0 ? await hub.revisions.claim() : currentRev();
    return { stale: [...overtaken], fresh };
  }
  const touched = (id: string, rev: Revision): boolean =>
    overtaken.has(id) || hub.changeLog.lastChange(target.service.name, id) > rev;
  const stale = [...batch.answers].flatMap(([id, { rev }]) => (touched(id, rev) ? [id] : []));
  return { stale, fresh: currentRev() };
}

/** Step 6: those rows are read again, at the newer revision. */
async function rereadStale(batch: Batch): Promise<void> {
  const { stale, fresh } = await staleRows(batch);
  batch.overtaken.clear();
  if (stale.length === 0) {
    return;
  }
  const rows = await readRows(batch.hub, batch.target, stale);
  for (const id of stale) {
    const row = rows.get(id);
    const answer = batch.answers.get(id);
    if (row === undefined || answer === undefined) {
      retract(batch, id, "missing");
      continue;
    }
    batch.answers.set(id, { access: answer.access, row, rev: fresh });
  }
}

/** Steps 5 and 6. */
async function settleRaces(batch: Batch): Promise<void> {
  const { hub } = batch;
  // First, so the socket enters no room at a level it lost while the rows were read.
  let rounds = 0;
  for (; rounds < MAX_RECHECKS && accessMoved(batch); rounds += 1) {
    await recheckAccess(batch);
  }
  join(batch);
  await recheckAccess(batch);
  await rereadStale(batch);
  for (; rounds < MAX_RECHECKS && accessMoved(batch); rounds += 1) {
    await recheckAccess(batch);
    if (batch.overtaken.size > 0) {
      await rereadStale(batch);
    }
  }
  if (accessMoved(batch)) {
    // Access changed during the last check too: a row it gave new anchors may have missed a change on them.
    for (const id of batch.moving) {
      if (batch.answers.has(id)) {
        takeOver(batch, id);
        retract(batch, id, "denied");
      }
    }
  }
  releaseTaken(batch);
  for (const id of batch.denied) {
    if (!withdrawn(batch, id)) {
      hub.subscriptions.denied(batch.socket, batch.target.service.name, id);
    }
  }
}

/** Steps 1 to 4. */
async function answerBatch(batch: Batch, held: ReadonlyMap<string, Revision>): Promise<void> {
  const { hub, target, principal } = batch;
  const ids = [...batch.unsubscribes.keys()];
  const access = await resolveAccess(hub, target.service, principal, ids);
  const allowed = new Set(ids.filter((id) => subscriberLevel(access, id) !== undefined));
  for (const id of ids) {
    if (!allowed.has(id)) {
      batch.denied.add(id);
    }
  }
  const claimed = hub.revisions.claim();
  const rev = typeof claimed === "number" ? claimed : await claimed;
  const comparable = sameAtEveryLevel(target.service);
  const heldAllowed = new Map([...held].filter(([id]) => comparable && allowed.has(id)));
  const versions = await rowVersions(hub, target.service, [...heldAllowed.keys()]);
  const unchanged = unchangedRows(versions, heldAllowed);
  const toRead = [...allowed].filter((id) => !unchanged.has(id) && !versions.missing.has(id));
  const rows = await readRows(hub, target, toRead);
  for (const id of allowed) {
    const level = subscriberLevel(access, id);
    const row = rows.get(id);
    if (level !== undefined && (row !== undefined || unchanged.has(id))) {
      const anchors = anchorsOf(access, target.service.name, id);
      batch.answers.set(id, { access: { level, anchors }, row, rev });
    }
  }
}

function resultOf(batch: Batch, id: string): EntityResult {
  if (batch.denied.has(id)) {
    return FORBIDDEN;
  }
  if (batch.refused.has(id)) {
    return CONFLICT;
  }
  const found = batch.answers.get(id);
  if (found === undefined) {
    return NOT_FOUND;
  }
  if (found.row === undefined) {
    return { ok: true, nm: true, rev: found.rev };
  }
  const projection = batch.target.service.projections.get("entity");
  const data = projection === undefined ? found.row : projectRow(projection, found.row);
  const hidden = projection?.tiers.hidden(found.access.level);
  const isRow = typeof data === "object" && data !== null && hidden !== undefined;
  return {
    ok: true,
    d: isRow ? strip(data as Readonly<Record<string, unknown>>, hidden) : data,
    rev: found.rev,
  };
}

/**
 * Answers one `qd:sub` batch of a socket with a principal, one result per
 * requested id in request order. Rejects when a lookup or read fails; the
 * subscriptions the batch made are then ended.
 */
export async function subscribe(
  hub: Hub,
  socket: QuickdrawServerSocket,
  target: LiveService,
  request: SubscribeAsk,
): Promise<EntityResult[]> {
  const { principal } = socket.data;
  if (principal === null) {
    throw new TypeError("subscribe: the socket has no principal");
  }
  const service = target.service.name;
  // At most MAX_ENTITY_IDS_PER_SOCKET rows a socket: the whole batch is refused before any read.
  hub.subscriptions.checkRoom(socket, service, request.ids);
  const batch: Batch = {
    hub,
    socket,
    target,
    principal,
    checkedAt: hub.subscriptions.accessChanges,
    resolvedWith: principal,
    unsubscribes: request.unsubscribes,
    before: new Map(request.ids.map((id) => [id, hub.subscriptions.get(socket, service, id)])),
    denied: new Set(),
    refused: new Set(),
    answers: new Map(),
    entered: false,
    answered: () => undefined,
    joined: new Map(),
    moving: new Set(),
    overtaken: new Set(),
  };
  try {
    await answerBatch(batch, request.held);
    await settleRaces(batch);
  } catch (error) {
    for (const id of [...batch.joined.keys()]) {
      retract(batch, id, "missing");
    }
    throw error;
  } finally {
    batch.answered();
  }
  return request.ids.map((id) => resultOf(batch, id));
}
