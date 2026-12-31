// The live entities of one connection and cache (RFC 0003 sections 6 and
// 11.5): rows subscribed by id, kept current by `qd:e` frames, cached
// under `["qd", service, "e", id]`.
//
// - Subscriptions are counted per row (`registry.ts`): the first holding of
//   a row asks for it, and a tick after the last ends, `qd:unsub` is sent,
//   or its `qd:sub` never is when it still waits in the lane.
// - The rows asked for in one tick go out together: one `qd:sub` per
//   service per microtask, carrying the revision held for each id, at most
//   the server's `maxSubscribeIds` (500) ids each, through the connection's
//   lane. Ported from 4.1's batcher
//   (4.1 `src/client/QuickdrawProvider.tsx:84-163`), which sent no
//   revisions and one event per service.
// - An answer is taken for the holding that asked. A row let go of and held
//   again asks anew, and an answer that was still on its way for the holding
//   before says nothing about it.
// - Replies and frames apply by revision (`entities.ts`), and each one's
//   revision is reported to the overlay store, which ends optimistic layers.
// - A batch refused with `RATE_LIMITED` is sent again once the
//   subscription backoff ends; one that got no answer is sent again after
//   5 s while the socket is up, and on the next connect otherwise. A final
//   refusal (`FORBIDDEN`, `NOT_FOUND`, `VALIDATION`, `UNAUTHENTICATED`) is
//   shown on each row and stands until the next connect or `refresh`. Any
//   other refusal (`INTERNAL`, `TIMEOUT`, ...) keeps the cached row and
//   retries with jittered 1 s, 3 s, 10 s, 30 s backoff (honoring
//   `retryAfterMs`). Those waits end when the connection closes or no row is
//   held any more.
// - Every connect asks for every held row again with the revision held, so
//   an unchanged row is answered "not modified" and keeps its data.
// - A different user on the connection (`forget`) drops every row and asks
//   for them again without revisions.
//
// React-free and TanStack-free: the live data has one per connection and
// cache (`stores.ts`), and routes frames to it (`demux.ts`).

import { CLIENT_EVENTS } from "../../contract/names";
import { fromWire, type QuickdrawError } from "../../protocol/errors";
import { isFinalSubscriptionRefusal, refusalRetryDelayMs, retryAfterOf } from "../backoff";
import { entityKey } from "../keys";
import {
  EMPTY_ENTITY,
  applyEntityFrame,
  applyEntityResult,
  entityResultOf,
  failedEntity,
  heldRevision,
  isEntityFrame,
  revokedEntity,
  type EntityChange,
  type EntityEntry,
} from "./entities";
import {
  chunks,
  limitsOf,
  malformed,
  readEntry,
  request,
  writeEntry,
  type LiveHost,
  type Outcome,
} from "./host";
import { createRegistry, type Registry } from "./registry";
import { answeredOrGone, createWaits, type Waits } from "./waits";

/** The live entities of one connection and cache. */
export interface EntityStore {
  /** Holds rows `ids` of `service` for one user of them; returns the release. */
  subscribe(service: string, ids: readonly string[]): () => void;
  /**
   * Asks for held row `id` of `service` again, with the revision held; what
   * the row shows stays until the answer. Resolves once a request sent after
   * this call was answered, whatever the answer, or none will be: nobody holds
   * the row, or no connection is coming (`answeredOrGone`).
   */
  refresh(service: string, id: string): Promise<void>;
  /** A `qd:e` frame arrived. */
  receive(frame: unknown): void;
  /** The server ended the subscription to a row (`qd:revoked`). */
  revoked(service: string, id: string): void;
  /** The socket connected: asks for every held row again, with the revisions held. */
  resume(): void;
  /** Another user acts on the connection now: drops every row and asks for each again. */
  forget(): void;
  /** The connection closed: stops every retry. The next connect asks for every held row again. */
  stop(): void;
  /** How many rows are held. */
  size(): number;
}

/** A held row. */
interface Row {
  readonly service: string;
  readonly id: string;
  /** Who waits for an answer about it (`refresh`), by the number of the batch that asked. */
  readonly waits: Waits;
  /** Consecutive non-final refusals since the last good answer, frame, reconnect, or user switch. */
  refusalAttempt: number;
  /** Raised on each new request, frame, or revocation so superseded refusal timers become no-ops. */
  retryGen: number;
}

interface State {
  readonly host: LiveHost;
  readonly registry: Registry<Row>;
  /** The ids to ask for at the next flush, by service. */
  readonly wanted: Map<string, Set<string>>;
  /** The ids to unsubscribe at the next flush, by service. */
  readonly leaving: Map<string, Set<string>>;
  scheduled: boolean;
  /** Raised by `forget`: answers to batches sent before are dropped. */
  epoch: number;
  /** How many batches were sent. */
  batches: number;
  /** The waits before batches are sent again. */
  readonly retries: Set<ReturnType<typeof setTimeout>>;
}

/** One `qd:sub` batch in flight. */
interface Batch {
  /** The rows it asked for, in request order. */
  readonly rows: readonly Row[];
  readonly epoch: number;
  /** Its number: the store's batches are counted from 1. */
  readonly turn: number;
  /** The overlay clock when it was sent. */
  readonly readAt: number;
}

function rowKey(service: string, id: string): string {
  return `${service}\u0000${id}`;
}

function add(map: Map<string, Set<string>>, service: string, id: string): void {
  const ids = map.get(service) ?? new Set<string>();
  ids.add(id);
  map.set(service, ids);
}

function schedule(state: State): void {
  if (!state.scheduled) {
    state.scheduled = true;
    queueMicrotask(() => {
      flush(state);
    });
  }
}

/** Asks for row `id` at the next flush. */
function want(state: State, service: string, id: string): void {
  state.leaving.get(service)?.delete(id);
  add(state.wanted, service, id);
  schedule(state);
}

function entryOf(state: State, service: string, id: string): EntityEntry {
  return readEntry<EntityEntry>(state.host, entityKey(service, id)) ?? EMPTY_ENTITY;
}

/** Writes a change of row `id`, and asks for the row when the change says so. */
function commit(state: State, row: Row, before: EntityEntry, change: EntityChange<unknown>): void {
  if (change.entry !== before) {
    writeEntry(state.host, entityKey(row.service, row.id), change.entry);
  }
  if (change.request) {
    want(state, row.service, row.id);
  }
}

function heldRow(state: State, service: string, id: string): Row | undefined {
  return state.registry.get(rowKey(service, id));
}

/** True while the row is held as it was when it was asked for: held again since, it asked anew. */
function stillHeld(state: State, row: Row): boolean {
  return heldRow(state, row.service, row.id) === row;
}

/** Shows `error` on every held row of the batch; their rows stay. */
function refuse(state: State, batch: Batch, error: QuickdrawError): void {
  for (const row of batch.rows) {
    if (stillHeld(state, row)) {
      const before = entryOf(state, row.service, row.id);
      commit(state, row, before, { entry: failedEntity(before, error), request: false });
    }
  }
}

/** Asks for the held `rows` of `epoch` again after `delayMs`, skipping any superseded by a newer send or revocation. */
function retryRows(state: State, rows: readonly Row[], epoch: number, delayMs: number): void {
  const expected = rows.map((row) => [row, row.retryGen] as const);
  const timer = setTimeout(() => {
    state.retries.delete(timer);
    if (epoch !== state.epoch) {
      return;
    }
    for (const [row, gen] of expected) {
      if (stillHeld(state, row) && row.retryGen === gen) {
        want(state, row.service, row.id);
      }
    }
  }, delayMs);
  state.retries.add(timer);
}

/** Schedules non-final refusal retries for held `entries`, coalescing rows at the same backoff attempt and retry hint. */
function scheduleRefusalRetries(
  state: State,
  entries: readonly (readonly [Row, QuickdrawError])[],
  epoch: number,
): void {
  const groups = new Map<
    string,
    { readonly rows: Row[]; readonly attempt: number; readonly error: QuickdrawError }
  >();
  for (const [row, error] of entries) {
    if (stillHeld(state, row)) {
      const attempt = row.refusalAttempt;
      row.refusalAttempt += 1;
      const hint = retryAfterOf(error);
      const validHint = hint !== undefined && Number.isFinite(hint) && hint > 0 ? hint : "";
      const key = `${String(attempt)}\u0000${String(validHint)}`;
      const group = groups.get(key);
      if (group === undefined) {
        groups.set(key, { rows: [row], attempt, error });
      } else {
        group.rows.push(row);
      }
    }
  }
  for (const { rows, attempt, error } of groups.values()) {
    retryRows(state, rows, epoch, refusalRetryDelayMs(attempt, error));
  }
}

/** Stops every wait before a batch is sent again. */
function stopRetries(state: State): void {
  for (const timer of state.retries) {
    clearTimeout(timer);
  }
  state.retries.clear();
}

/**
 * Applies each id's answer of a batch, in request order. `ids` are those the
 * batch named when it was sent, which `results` answers one by one: a row let
 * go of while the batch waited in the lane is not among them.
 */
function apply(
  state: State,
  batch: Batch,
  ids: readonly string[],
  results: readonly unknown[],
): void {
  const byId = new Map(ids.map((id, position) => [id, results[position]]));
  const transient: (readonly [Row, QuickdrawError])[] = [];
  batch.rows.forEach((row) => {
    if (!stillHeld(state, row)) {
      return;
    }
    const result = entityResultOf(byId.get(row.id));
    if (result.ok) {
      row.refusalAttempt = 0;
      row.retryGen += 1;
      // A reply: it ends an optimistic layer only when the batch was sent after the call's reply.
      state.host.overlays.observe(row.service, row.id, result.rev, batch.readAt);
    }
    const before = entryOf(state, row.service, row.id);
    commit(state, row, before, applyEntityResult(before, result, batch.readAt));
    if (!result.ok) {
      const error = fromWire(result.e);
      if (isFinalSubscriptionRefusal(error.code)) {
        row.refusalAttempt = 0;
        row.retryGen += 1;
      } else {
        transient.push([row, error]);
      }
    }
  });
  if (transient.length > 0) {
    scheduleRefusalRetries(state, transient, batch.epoch);
  }
}

function answered(state: State, batch: Batch, outcome: Outcome): void {
  if (batch.epoch !== state.epoch || outcome.kind === "offline" || outcome.kind === "left") {
    // Dropped by `forget`, sent again with every held row on the next connect, or held no more.
    return;
  }
  if (outcome.kind === "retry") {
    retryRows(state, batch.rows, batch.epoch, outcome.delayMs);
    return;
  }
  if (outcome.kind === "refused") {
    refuse(state, batch, outcome.error);
    if (isFinalSubscriptionRefusal(outcome.error.code)) {
      for (const row of batch.rows) {
        if (stillHeld(state, row)) {
          row.refusalAttempt = 0;
          row.retryGen += 1;
        }
      }
    } else {
      scheduleRefusalRetries(
        state,
        batch.rows.map((row) => [row, outcome.error] as const),
        batch.epoch,
      );
    }
  } else if (Array.isArray(outcome.reply.r)) {
    const { ids } = outcome.frame as { readonly ids: readonly string[] };
    apply(state, batch, ids, outcome.reply.r as readonly unknown[]);
  } else {
    const error = malformed("qd:sub");
    refuse(state, batch, error);
    scheduleRefusalRetries(
      state,
      batch.rows.map((row) => [row, error] as const),
      batch.epoch,
    );
  }
  for (const row of batch.rows) {
    row.waits.answered(batch.turn);
  }
}

/** Sends one `qd:sub` for held `rows` of `service`, with the revision held for each. */
function send(state: State, service: string, rows: readonly Row[]): void {
  for (const row of rows) {
    row.retryGen += 1;
  }
  const ids = rows.map((row) => row.id);
  const revs = ids.map((id) => heldRevision(entryOf(state, service, id)));
  state.batches += 1;
  const batch: Batch = {
    rows,
    epoch: state.epoch,
    turn: state.batches,
    readAt: state.host.overlays.now(),
  };
  const frame = revs.some((rev) => rev !== null) ? { s: service, ids, revs } : { s: service, ids };
  request(state.host, CLIENT_EVENTS.sub, frame, (outcome) => {
    answered(state, batch, outcome);
  });
}

function flush(state: State): void {
  state.scheduled = false;
  const { socket, subscriptionLane } = state.host.connection;
  const { maxSubscribeIds } = limitsOf(state.host);
  for (const [service, ids] of state.leaving) {
    for (const run of chunks([...ids], maxSubscribeIds)) {
      subscriptionLane.leave(CLIENT_EVENTS.unsub, { s: service, ids: run });
    }
  }
  state.leaving.clear();
  const wanted = [...state.wanted];
  state.wanted.clear();
  if (!socket.connected) {
    // Every held row is asked for on the next connect.
    return;
  }
  for (const [service, ids] of wanted) {
    const held = [...ids].flatMap((id) => heldRow(state, service, id) ?? []);
    for (const run of chunks(held, maxSubscribeIds)) {
      send(state, service, run);
    }
  }
}

function receive(state: State, frame: unknown): void {
  if (!isEntityFrame(frame)) {
    return;
  }
  const row = heldRow(state, frame.s, frame.id);
  if (row === undefined) {
    return;
  }
  state.host.overlays.observe(row.service, row.id, frame.rev);
  const before = entryOf(state, row.service, row.id);
  const change = applyEntityFrame(before, frame);
  if (change.entry !== before) {
    row.refusalAttempt = 0;
    row.retryGen += 1;
  }
  commit(state, row, before, change);
}

/** Creates the live entities of `host`. */
export function createEntityStore(host: LiveHost): EntityStore {
  const state: State = {
    host,
    registry: createRegistry<Row>((row) => {
      state.wanted.get(row.service)?.delete(row.id);
      add(state.leaving, row.service, row.id);
      schedule(state);
      state.host.cache.release(entityKey(row.service, row.id));
      row.waits.end();
      if (state.registry.held().length === 0) {
        stopRetries(state);
      }
    }),
    wanted: new Map(),
    leaving: new Map(),
    scheduled: false,
    epoch: 0,
    batches: 0,
    retries: new Set(),
  };
  return Object.freeze({
    subscribe(service: string, ids: readonly string[]): () => void {
      const holdings = [...new Set(ids)].map((id) => {
        const holding = state.registry.acquire(rowKey(service, id), () => ({
          service,
          id,
          waits: createWaits(),
          refusalAttempt: 0,
          retryGen: 0,
        }));
        if (holding.isNew) {
          state.host.cache.hold(entityKey(service, id));
          want(state, service, id);
        }
        return holding;
      });
      return () => {
        for (const holding of holdings) {
          holding.release();
        }
      };
    },
    async refresh(service: string, id: string): Promise<void> {
      const row = heldRow(state, service, id);
      if (row !== undefined) {
        row.refusalAttempt = 0;
        await answeredOrGone(host.connection, (done) => {
          row.waits.after(state.batches, done);
          want(state, service, id);
        });
      }
    },
    receive: (frame: unknown) => {
      receive(state, frame);
    },
    revoked(service: string, id: string): void {
      const row = heldRow(state, service, id);
      if (row !== undefined) {
        row.refusalAttempt = 0;
        row.retryGen += 1;
        const before = entryOf(state, service, id);
        commit(state, row, before, { entry: revokedEntity(before), request: false });
      }
    },
    resume(): void {
      stopRetries(state);
      for (const row of state.registry.settled()) {
        row.refusalAttempt = 0;
        want(state, row.service, row.id);
      }
    },
    forget(): void {
      state.epoch += 1;
      stopRetries(state);
      for (const row of state.registry.settled()) {
        row.refusalAttempt = 0;
        writeEntry(state.host, entityKey(row.service, row.id), EMPTY_ENTITY);
        want(state, row.service, row.id);
      }
    },
    stop(): void {
      stopRetries(state);
    },
    size: () => state.registry.held().length,
  });
}
