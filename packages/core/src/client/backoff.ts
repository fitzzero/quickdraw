// Rate-limit backoff per kind of work (RFC 0003 section 11.1). A `RATE_LIMITED`
// answer pauses that kind of work for its `retryAfterMs` plus random jitter,
// so clients told to wait the same time do not all retry at the same instant.
// Ported from 4.1's provider (4.1 `src/client/QuickdrawProvider.tsx:269-287`),
// which paused every read for one shared window. Here each kind has its own:
// a full query queue says nothing about mutations, and subscription events run
// in their own per-socket lane on the server (section 8.2).
//
// React-free: the connection owns one and puts its windows in its state.

import type { MethodKind } from "../contract/methods";
import type { QuickdrawError } from "../protocol/errors";
import { isRecord } from "../protocol/guards";

/** The kinds of work that back off separately: method calls by kind, and subscription events. */
export type BackoffKind = MethodKind | "subscription";

/** When each kind's backoff ends, in epoch milliseconds; a kind that is not backing off is absent. */
export type BackoffWindows = Readonly<Partial<Record<BackoffKind, number>>>;

/** The wait when a `RATE_LIMITED` answer carries no `retryAfterMs`, as in 4.1. */
export const DEFAULT_BACKOFF_MS = 5000;

/** The shortest and longest wait, before jitter. */
const MIN_BACKOFF_MS = 250;
const MAX_BACKOFF_MS = 5 * 60 * 1000;

/** Jitter adds up to this share of the wait. */
const JITTER_RATIO = 0.5;

/** The backoff windows of one connection. */
export interface Backoff {
  /** Starts or extends `kind`'s window: `retryAfterMs` (or the default) plus up to half again at random. */
  report(kind: BackoffKind, retryAfterMs?: number): void;
  /** How long `kind` still backs off, in milliseconds; 0 when it does not. */
  remaining(kind: BackoffKind): number;
  /** The windows in effect. */
  windows(): BackoffWindows;
  /** Ends every window and its timer. */
  clear(): void;
}

/** The `retryAfterMs` a `RATE_LIMITED` or transient refusal error carries in its data, if it carries one. */
export function retryAfterOf(error: QuickdrawError): number | undefined {
  const retryAfterMs: unknown = isRecord(error.data) ? error.data.retryAfterMs : undefined;
  return typeof retryAfterMs === "number" ? retryAfterMs : undefined;
}

/** Subscription refusal codes that are final and must not retry automatically. */
export const FINAL_SUBSCRIPTION_REFUSALS: ReadonlySet<string> = new Set([
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION",
  "UNAUTHENTICATED",
]);

/** True when `code` is a final subscription refusal that must not retry automatically. */
export function isFinalSubscriptionRefusal(code: string): boolean {
  return FINAL_SUBSCRIPTION_REFUSALS.has(code);
}

/** Backoff steps in milliseconds before jitter for retrying a held subscription on a non-final refusal. */
export const REFUSAL_RETRY_STEPS_MS: readonly number[] = Object.freeze([
  1_000, 3_000, 10_000, 30_000,
]);

/**
 * How long to wait before retrying a held subscription after a non-final
 * refusal (`attempt` 0, 1, 2, 3+ → ~1 s, 3 s, 10 s, 30 s with bounded jitter),
 * honoring a larger explicit `retryAfterMs` in `error.data` (capped at `MAX_BACKOFF_MS`).
 */
export function refusalRetryDelayMs(
  attempt: number,
  error?: QuickdrawError,
  random: () => number = Math.random,
): number {
  const index = Math.min(Math.max(0, Math.floor(attempt)), REFUSAL_RETRY_STEPS_MS.length - 1);
  const step = REFUSAL_RETRY_STEPS_MS[index] ?? 30_000;
  const jittered = step * (0.85 + 0.3 * random());
  const explicit = error === undefined ? undefined : retryAfterOf(error);
  if (explicit !== undefined && Number.isFinite(explicit) && explicit > 0) {
    return Math.min(Math.max(jittered, explicit), MAX_BACKOFF_MS);
  }
  return jittered;
}

function waitFor(retryAfterMs: number | undefined): number {
  const wait =
    typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs)
      ? retryAfterMs
      : DEFAULT_BACKOFF_MS;
  return Math.min(Math.max(wait, MIN_BACKOFF_MS), MAX_BACKOFF_MS);
}

/**
 * Creates the backoff windows of one connection. `onChange` is called with
 * the windows whenever one starts, is extended or ends.
 */
export function createBackoff(onChange: (windows: BackoffWindows) => void): Backoff {
  const until = new Map<BackoffKind, number>();
  const timers = new Map<BackoffKind, ReturnType<typeof setTimeout>>();

  const windows = (): BackoffWindows => Object.freeze(Object.fromEntries(until));

  function end(kind: BackoffKind): void {
    timers.delete(kind);
    until.delete(kind);
    onChange(windows());
  }

  return Object.freeze({
    report(kind: BackoffKind, retryAfterMs?: number): void {
      const wait = waitFor(retryAfterMs);
      const delay = wait + Math.random() * wait * JITTER_RATIO;
      const ends = Date.now() + delay;
      if (ends <= (until.get(kind) ?? 0)) {
        return;
      }
      clearTimeout(timers.get(kind));
      until.set(kind, ends);
      timers.set(
        kind,
        setTimeout(() => {
          end(kind);
        }, delay),
      );
      onChange(windows());
    },
    remaining(kind: BackoffKind): number {
      const ends = until.get(kind);
      return ends === undefined ? 0 : Math.max(0, ends - Date.now());
    },
    windows,
    clear(): void {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
      if (until.size > 0) {
        until.clear();
        onChange(windows());
      }
    },
  });
}
