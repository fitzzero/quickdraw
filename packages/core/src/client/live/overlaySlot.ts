// The overlays of a script's live store: none, until something that changes data brings them (`../mutationOf.ts`). So
// a page that only shows data loads nothing of the optimistic mutations (`../optimistic.ts`, `../additions.ts`,
// `../refused.ts`). From the start it remembers the last revisions of rows, because a mutation's layer ends by them:
// one that is made later has to know what came before it.
//
// React-free, and TanStack-free.

import type { Revision } from "../../protocol/envelope";
import type { ReadScope } from "../additions";
import { NO_OVERLAYS } from "../noOverlays";
import type { OverlayView, RefusedAddition, StoreInternals } from "../optimistic";
import type { RefusedItem } from "../refused";
import { rememberRevision, rowKey, type Revisions } from "../revisions";
import type { LiveOverlays } from "./host";

/** The overlays that a mutation brings: their store, and how a refused item is shown. */
export interface BroughtOverlays {
  readonly store: StoreInternals;
  items(refused: readonly RefusedAddition[]): readonly RefusedItem<unknown>[];
}

/** A live store's overlays, or the place where they will be. */
export interface OverlaySlot extends LiveOverlays {
  view(service: string): OverlayView;
  /** The items of refused additions, as a scope shows them. */
  items(refused: readonly RefusedAddition[]): readonly RefusedItem<unknown>[];
  /** The overlays, which `bring` makes the first time. */
  open(bring: (read: ReadScope, seen: Revisions) => BroughtOverlays): StoreInternals;
  reset(): void;
  stop(): void;
  start(): void;
}

const NONE: readonly never[] = Object.freeze([]);

/** The place for the overlays of a live store; `read` reads its collection scopes. */
export function createOverlaySlot(read: ReadScope): OverlaySlot {
  const seen: Revisions = new Map();
  const listeners = new Set<() => void>();
  let its: BroughtOverlays | undefined;
  return Object.freeze({
    observe(service: string, id: string, rev: Revision, readAt?: number): void {
      if (its !== undefined) {
        its.store.observe(service, id, rev, readAt);
      } else if (typeof rev === "number" && Number.isFinite(rev)) {
        rememberRevision(seen, rowKey(service, id), rev);
      }
    },
    now: () => its?.store.now() ?? 0,
    settle: (...told: Parameters<LiveOverlays["settle"]>) => its?.store.settle(...told),
    unchecked: () => its?.store.unchecked() ?? NONE,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    view: (service: string) => its?.store.view(service) ?? NO_OVERLAYS,
    items: (refused: readonly RefusedAddition[]) => its?.items(refused) ?? NONE,
    open(bring: (from: ReadScope, known: Revisions) => BroughtOverlays): StoreInternals {
      if (its === undefined) {
        its = bring(read, seen);
        its.store.subscribe(() => {
          for (const listener of [...listeners]) {
            listener();
          }
        });
      }
      return its.store;
    },
    reset(): void {
      seen.clear();
      its?.store.reset();
    },
    stop: () => its?.store.stop(),
    start: () => its?.store.start(),
  });
}
