// When a query that changed is read again (RFC 0003 section 11.3), for the
// invalidation coordinator of a `QueryClient` (`coordinator.ts`) and the
// queries a live store holds (`live/queries.ts`) alike: one read in flight,
// and at most one owed behind it, however many changes arrive.
//
// - Idle and outside a window: it is read now, and a window opens (250 ms
//   by default).
// - Inside the window, a change is remembered, and served when it ends.
// - While a read is in flight, a change makes the query dirty: one more read
//   follows once that one settles, data or error, since it may have been
//   taken before the change. A read in flight is never cancelled for it.
//
// Clients that reconnect together (a server restart) spread their reads at
// random over up to 2 s (`askAfterReconnect`), not to ask in one burst.
//
// React-free, and TanStack-free.

/** How long after a refetch further invalidations of the key are served together, by default. */
export const DEFAULT_INVALIDATION_WINDOW_MS = 250;

/** The longest random delay of a refetch after a reconnect, by default. */
export const RECONNECT_JITTER_MS = 2000;

export type Timer = ReturnType<typeof setTimeout>;

/** The query a {@link Pace} reads. */
export interface PacedQuery {
  /** True while a read of it is in flight. */
  reading(): boolean;
  /** Reads it, while none is in flight; false when it does not, and no window opens. */
  read(): boolean;
  /** The window ended with nothing owed. */
  rested?(): void;
}

/** The reads one query is owed. */
export interface Pace {
  /** It changed. `windowMs` is the window its next read opens. */
  changed(windowMs?: number): void;
  /** A read of it settled. */
  settled(): void;
  /** True while a read is owed. */
  owes(): boolean;
  /** Ends the window, and forgets what is owed. */
  stop(): void;
}

/** The pace of `query`. */
export function createPace(query: PacedQuery): Pace {
  let nextWindowMs = DEFAULT_INVALIDATION_WINDOW_MS;
  let window: Timer | undefined;
  /** It changed during the window. */
  let pending = false;
  /** It changed during a read. */
  let dirty = false;
  const serve = (): void => {
    if (query.reading()) {
      dirty = true;
    } else if (query.read()) {
      window = setTimeout(() => {
        window = undefined;
        if (pending) {
          pending = false;
          serve();
        } else if (!dirty) {
          query.rested?.();
        }
      }, nextWindowMs);
    }
  };
  const ask = (): void => {
    if (window === undefined) {
      serve();
    } else {
      pending = true;
    }
  };
  return Object.freeze({
    changed(windowMs = DEFAULT_INVALIDATION_WINDOW_MS): void {
      nextWindowMs = windowMs;
      ask();
    },
    settled(): void {
      if (dirty) {
        dirty = false;
        ask();
      }
    },
    owes: () => pending || dirty,
    stop(): void {
      clearTimeout(window);
      window = undefined;
      pending = false;
      dirty = false;
    },
  });
}

/**
 * A reconnect's jitter, checked: `value`, or 2,000 ms when it is
 * `undefined`. Throws a `TypeError` naming `owner` for anything but a finite
 * number of milliseconds, 0 or more.
 */
export function reconnectJitter(owner: string, value: number | undefined): number {
  const jitterMs = value ?? RECONNECT_JITTER_MS;
  if (typeof jitterMs !== "number" || !Number.isFinite(jitterMs) || jitterMs < 0) {
    throw new TypeError(`${owner} must be a number of milliseconds, 0 or more`);
  }
  return jitterMs;
}

/** A query as {@link askAfterReconnect} asks for it. */
export interface ReconnectingQuery {
  /** True while a read of it is in flight. */
  reading(): boolean;
  /** When it was last answered, with data or an error, in epoch milliseconds; 0 for never. */
  answeredAt(): number;
  /** Asks for it, if it is still wanted. */
  ask(): void;
}

/** One query's pending refetch after a reconnect. */
export interface DelayedRefetch {
  readonly timer: Timer;
  /** The newest reconnect waiting on this timer, in epoch milliseconds. */
  since: number;
}

/**
 * The connection has just come back: asks for `query` after a random delay
 * of up to `jitterMs` (at once for 0), unless by then it is being read, or
 * it was answered since. Keyed by `key` in `delayed`: a query already
 * waiting on a timer keeps that one timer (moving its `since` forward so a
 * second reconnect or a changed-grants hello does not ask twice, nor skip a
 * query read before it).
 */
export function askAfterReconnect<Key>(
  key: Key,
  query: ReconnectingQuery,
  jitterMs: number,
  delayed: Map<Key, DelayedRefetch>,
): void {
  const since = Date.now();
  const ask = (cutoff: number): void => {
    // Strictly later: an answer that landed in the reconnect's millisecond may be from before it.
    if (!query.reading() && query.answeredAt() <= cutoff) {
      query.ask();
    }
  };
  const existing = delayed.get(key);
  if (jitterMs === 0) {
    if (existing !== undefined) {
      clearTimeout(existing.timer);
      delayed.delete(key);
    }
    ask(since);
    return;
  }
  if (existing !== undefined) {
    existing.since = since;
    return;
  }
  const entry: DelayedRefetch = {
    since,
    timer: setTimeout(() => {
      if (delayed.get(key) === entry) {
        delayed.delete(key);
      }
      ask(entry.since);
    }, Math.random() * jitterMs),
  };
  delayed.set(key, entry);
}

/** Stops every timer in `delayed`. */
export function stopDelayed<Key>(delayed: Map<Key, DelayedRefetch>): void {
  for (const { timer } of delayed.values()) {
    clearTimeout(timer);
  }
  delayed.clear();
}
