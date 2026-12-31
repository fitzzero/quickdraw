// One query a script holds (RFC 0003 sections 11.3 and 11.5): the server's
// last answer to a contract's method and input, kept current by the rules
// the query hooks follow, in the same code:
//
// - what a read sends, and what it keeps, is `../queryRead.ts`'s; a change
//   of its topic asks for it again (`../watching.ts`), as `queries.ts` does
//   when the connection or the user's access changed; and when it is read is
//   `../pacing.ts`'s: one read in flight, and at most one after it, however
//   often it was asked for;
// - it is read only while queries may run (`queriesHelloIn`): asked for
//   before the user is known, or during a `RATE_LIMITED` backoff, it is due,
//   and read once they may;
// - a read that fails `INTERNAL` is tried once more, a second later, as
//   TanStack does for the hooks (`shouldRetry`);
// - an answer that equals the last one keeps its object (`../share.ts`), so
//   nobody is told of it. The last answer stays beside a later error, unless
//   that is a refusal; with none to show, a new read shows as loading.
//
// React-free, and TanStack-free.

import { failureOf, shouldRetry } from "../call";
import type { QuickdrawConnection } from "../connection";
import type { MethodTarget } from "../members";
import {
  RECONNECT_JITTER_MS,
  askAfterReconnect,
  createPace,
  stopDelayed,
  type DelayedRefetch,
  type Pace,
} from "../pacing";
import { queriesHelloIn, readQuery } from "../queryRead";
import { shareAnswer } from "../share";
import { notifyEach } from "../watch";
import { readAfterJoin, topicOf, watchTopic, watchedModelsOf } from "../watching";
import { UNREAD, type QueryEntry } from "./queryEntry";
import { answeredOrGone, createWaits, type Waits } from "./waits";

/** How long after an `INTERNAL` a read is tried once more: TanStack's first `retryDelay`. */
const RETRY_DELAY_MS = 1000;

/** The query to hold, and what its reads go over. */
export interface QuerySource {
  readonly connection: QuickdrawConnection;
  readonly target: MethodTarget;
  readonly input: unknown;
  /** Its key as text (`hashKey`). */
  readonly key: string;
  /** The clock of the overlays shown over its rows. */
  readonly now: () => number;
}

/** A query held from `openQuery` until `close`. */
export interface HeldQuery {
  readonly service: string;
  get(): QueryEntry;
  /** True while a read of it is in flight. */
  isReading(): boolean;
  /** Calls `changed` whenever `get` or `isReading` may return something else; returns the unsubscribe function. */
  listen(changed: () => void): () => void;
  /** Reads it by its pace, or once queries may run. */
  ask(): void;
  /** Asks for it; resolves once a read sent after the call is answered, or none will be (`answeredOrGone`). */
  refresh(): Promise<void>;
  /**
   * Makes `updater`, or what it makes of the last answer when it is a
   * function, the answer (`undefined` writes nothing), and returns the one it
   * then has. A read in flight may have been taken before: one more follows it.
   */
  write(updater: unknown): unknown;
  /** Asks for it if it is due: queries may run again. */
  resume(): void;
  /** The connection is back: asks for it within 2 s, unless it is read by then. */
  reconnected(): void;
  /** Ends the read in flight and what is owed: it is due. */
  suspend(): void;
  /** Another user acts on the connection: takes its answer away, and it is due. */
  forget(): void;
  /** Nobody holds it any more. */
  close(): void;
}

interface State extends QuerySource {
  readonly topic: string | undefined;
  readonly pace: Pace;
  readonly waits: Waits;
  readonly listeners: Set<() => void>;
  /** The delay before it is read after a reconnect, at most one at a time. */
  readonly delayed: Map<number, DelayedRefetch>;
  entry: QueryEntry;
  /** The read in flight. */
  reading: AbortController | undefined;
  /** It is owed a read once queries may run. */
  due: boolean;
  closed: boolean;
  /** How many reads were sent. */
  turn: number;
  /** When a read last settled, in epoch milliseconds. */
  answeredAt: number;
}

/** Makes `entry` what is known. A holding compares what it shows, so one with nothing new is told to nobody. */
function show(state: State, entry: QueryEntry): void {
  state.entry = entry;
  notifyEach(state.listeners, (listener) => {
    listener();
  });
}

/** Resolves after `ms`, or as soon as `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** The server's answer to `read`, asked for once more after an `INTERNAL`. */
async function answerTo(state: State, read: AbortController, failures = 0): Promise<unknown> {
  const { connection, target, input, topic, key, now } = state;
  const { service, method, output } = target;
  const { signal } = read;
  const cache = {
    get: () => state.entry.data,
    forget: () => {
      // Told with its refusal, once the read settles; one that was dropped takes nothing away.
      if (state.reading === read) {
        state.entry = UNREAD;
      }
    },
    now,
  };
  try {
    await readAfterJoin(connection, { service, topic, key }, signal);
    return await readQuery(connection, cache, { service, method, input, output }, signal);
  } catch (error) {
    if (signal.aborted || !shouldRetry(failures, error)) {
      throw error;
    }
    await pause(RETRY_DELAY_MS, signal);
    return await answerTo(state, read, failures + 1);
  }
}

/** Reads it now; false, and due, while queries may not run. */
function startRead(state: State): boolean {
  state.due = queriesHelloIn(state.connection.getState()) === null;
  if (state.due) {
    return false;
  }
  const read = new AbortController();
  state.reading = read;
  state.turn += 1;
  const { turn } = state;
  show(state, state.entry.answered ? state.entry : UNREAD);
  const settle = (entryOf: () => QueryEntry): void => {
    if (state.reading === read) {
      state.reading = undefined;
      state.answeredAt = Date.now();
      show(state, entryOf());
      state.waits.answered(turn);
      state.pace.settled();
    }
  };
  answerTo(state, read).then(
    (received) => {
      settle(() => ({
        answered: true,
        data: shareAnswer(state.entry.data, received),
        error: null,
      }));
    },
    (failure: unknown) => {
      const error = failureOf(failure);
      settle(() => {
        // Read again once the backoff ends.
        state.due ||= error.code === "RATE_LIMITED";
        return { ...state.entry, error };
      });
    },
  );
  return true;
}

function ask(state: State): void {
  if (state.closed) {
    return;
  }
  if (queriesHelloIn(state.connection.getState()) === null) {
    state.due = true;
  } else {
    state.pace.changed();
  }
}

function write(state: State, updater: unknown): unknown {
  const held = state.entry.data;
  const written =
    typeof updater === "function" ? (updater as (last: unknown) => unknown)(held) : updater;
  if (written !== undefined) {
    show(state, { answered: true, data: shareAnswer(held, written), error: null });
    if (state.reading !== undefined) {
      state.pace.changed();
    }
  }
  return state.entry.data;
}

function suspend(state: State): void {
  const { reading } = state;
  state.reading = undefined;
  reading?.abort();
  state.pace.stop();
  stopDelayed(state.delayed);
  state.due = true;
}

/** Holds the query of `source`: watches its topic, and reads it. */
export function openQuery(source: QuerySource): HeldQuery {
  const { connection, target, input, key } = source;
  const { service } = target;
  const topic = topicOf(target, input);
  const state: State = {
    ...source,
    topic,
    pace: createPace({
      reading: () => state.reading !== undefined,
      read: () => startRead(state),
    }),
    waits: createWaits(),
    listeners: new Set(),
    delayed: new Map(),
    entry: UNREAD,
    reading: undefined,
    due: false,
    closed: false,
    turn: 0,
    answeredAt: 0,
  };
  const askNow = (): void => {
    ask(state);
  };
  const models = watchedModelsOf(target);
  const watched = { service, key, models, wasRead: () => state.turn > 0, changed: askNow };
  // Joined first, so its first read waits for the answer to the join.
  const unwatch = topic === undefined ? undefined : watchTopic(connection, { ...watched, topic });
  askNow();
  return Object.freeze({
    service,
    get: () => state.entry,
    isReading: () => state.reading !== undefined,
    listen(changed: () => void): () => void {
      state.listeners.add(changed);
      return () => {
        state.listeners.delete(changed);
      };
    },
    ask: askNow,
    refresh: () =>
      answeredOrGone(connection, (done) => {
        state.waits.after(state.turn, done);
        askNow();
      }),
    write: (updater: unknown) => write(state, updater),
    resume(): void {
      if (state.due) {
        askNow();
      }
    },
    reconnected(): void {
      const query = {
        reading: () => state.reading !== undefined,
        answeredAt: () => state.answeredAt,
        ask: askNow,
      };
      askAfterReconnect(0, query, RECONNECT_JITTER_MS, state.delayed);
    },
    suspend: () => {
      suspend(state);
    },
    forget(): void {
      suspend(state);
      show(state, UNREAD);
    },
    close(): void {
      state.closed = true;
      unwatch?.();
      suspend(state);
      state.waits.end();
    },
  });
}
