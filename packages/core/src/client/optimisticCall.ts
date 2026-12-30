// One mutation call's optimistic update (RFC 0003 section 11.4): the layers
// and additions it opens in the overlay store (`optimistic.ts`) when it is
// sent, finished with its reply or dropped when it fails (an addition made
// with `onRefused: "keep"` stays, refused, with a `retry` that sends the
// same call again; finding F6.4). A failure that leaves the outcome unknown
// (`isUnknownOutcome`) refuses no addition yet: each waits for its scope's
// next load (`additions.ts`). An answer that is a "no" (`isRefused`) does what
// a refusal does, and the call still resolves with it. The default
// update of a mutation whose input has `id` and whose output is `"entity"`
// overlays the input's other fields on that row; a custom one writes
// through the `OptimisticCache` it is given (`patchEntity`, `removeEntity`,
// `patchItem`, `addItem`, `addEntity`). A mutation hook's attempt
// (`mutation.ts`) and a live store's (`mutationOf.ts`) are both
// `attemptMutation`.
//
// React-free, and TanStack-free.

import type { CollectionFacts } from "../contract/facts";
import { QuickdrawError } from "../protocol/errors";
import { isRecord } from "../protocol/guards";
import {
  entityScopes,
  newItem,
  type AddedRow,
  type AddItemOptions,
  type Refusal,
} from "./additions";
import { callData, failureOf, isNotModified, isUnknownOutcome } from "./call";
import type { QuickdrawConnection } from "./connection";
import type { MethodTarget } from "./members";
import type { OptimisticCache, OptimisticUpdate, Opened, StoreInternals } from "./optimistic";
import { rethrowLater } from "./watch";

// For the mutation hook (`mutation.ts`), which holds lint's ten imports.
export type { OptimisticCache, OptimisticUpdate } from "./optimistic";

/** A row as an update finds its input: any object with a string `id`. */
function isRow(value: unknown): value is AddedRow {
  return isRecord(value) && typeof value.id === "string";
}

/** The method a mutation calls, as its default optimistic update needs it. */
export interface OptimisticTarget {
  /** The service's name on the wire. */
  readonly service: string;
  /** True when the method's output is `"entity"`: its calls are optimistic by default. */
  readonly entityOutput: boolean;
  /** The collections of the service's contract, for `addEntity`. */
  readonly collections?: Readonly<Record<string, CollectionFacts>>;
}

/** `options.onRefused`, checked: true for `"keep"`. */
function keepsRefused(owner: string, options: AddItemOptions | undefined): boolean {
  const onRefused = options?.onRefused;
  if (onRefused !== undefined && onRefused !== "keep" && onRefused !== "drop") {
    throw new TypeError(`${owner}: onRefused is "keep" or "drop"`);
  }
  return onRefused === "keep";
}

function cacheFor(
  store: StoreInternals,
  target: OptimisticTarget,
  opened: Opened,
): OptimisticCache {
  const { service } = target;
  const fieldsOf = (fields: unknown): Readonly<Record<string, unknown>> =>
    isRecord(fields) ? { ...fields } : {};
  const addTo = (collection: string, scope: unknown, item: AddedRow, keep: boolean): void => {
    if (typeof scope !== "string" || scope === "") {
      throw new TypeError("addItem: the scope must be the scope's value, a non-empty string");
    }
    opened.additions.push(store.addItem(service, collection, scope, item, keep));
  };
  return Object.freeze({
    patchEntity(id: string, fields: Partial<Record<string, unknown>>): void {
      opened.layers.push(
        store.add(service, id, { collection: undefined, removed: false, fields: fieldsOf(fields) }),
      );
    },
    removeEntity(id: string): void {
      opened.layers.push(
        store.add(service, id, { collection: undefined, removed: true, fields: {} }),
      );
    },
    patchItem(collection: string, id: string, fields: Partial<Record<string, unknown>>): void {
      opened.layers.push(
        store.add(service, id, { collection, removed: false, fields: fieldsOf(fields) }),
      );
    },
    addItem(collection: string, scope: unknown, item: unknown, options?: AddItemOptions): void {
      addTo(collection, scope, newItem("addItem", item), keepsRefused("addItem", options));
    },
    addEntity(row: unknown, options?: AddItemOptions): void {
      const item = newItem("addEntity", row);
      const keep = keepsRefused("addEntity", options);
      for (const [collection, scope] of entityScopes(target.collections ?? {}, item)) {
        addTo(collection, scope, item, keep);
      }
    },
  });
}

/** The layers and additions a call opens: the custom update's, or the default's. */
function openLayers(
  store: StoreInternals,
  target: OptimisticTarget,
  optimistic: OptimisticUpdate<unknown> | undefined,
  input: unknown,
): Opened {
  const opened: Opened = { layers: [], additions: [] };
  const cache = cacheFor(store, target, opened);
  try {
    if (optimistic !== undefined) {
      optimistic(input, cache);
    } else if (target.entityOutput && isRow(input)) {
      const { id, ...fields } = input;
      cache.patchEntity(id, fields);
    }
  } catch (error) {
    store.discard(opened);
    throw error;
  }
  return opened;
}

/** How whoever makes a mutation's calls runs their optimistic updates. */
export interface MutationRun {
  /** Whether an answer is a "no", such as `{ error: "name_taken" }`: the app's own word for it. */
  readonly isRefused?: ((answer: unknown) => boolean) | undefined;
  /**
   * Sends the call again, for a refused item's `retry()`: a hook's through
   * its own mutation, so its `isPending` and its callbacks follow it
   * (`mutation.ts`), and a live store's as the user who made it
   * (`mutationOf.ts`). Default: the call is sent again directly.
   */
  readonly resend?: () => Promise<unknown>;
  /**
   * Runs what a failure does to the overlays (a refusal, or an unknown
   * outcome) when the mutation's own state turns to error, so a refused
   * item shows in the same render as the hook's error. Default: at once.
   */
  readonly onFailed?: (apply: () => void) => void;
}

/** Whether the app takes `answer` for a "no". A mistake in its function is reported as a listener's is, and says yes. */
function saysNo({ isRefused }: MutationRun, answer: unknown): boolean {
  try {
    return isRefused?.(answer) === true;
  } catch (error) {
    rethrowLater(error);
    return false;
  }
}

/**
 * Runs one mutation call with its optimistic layers in `store`: opens them,
 * sends the call with `send`, then finishes them with the reply or drops
 * them when the call fails. `send` is given `replied`, to call with the
 * reply's data the moment it arrives (`CallRequest.onReply`): a frame
 * handled after that is after the reply, even when the call's promise has
 * not settled yet, as on Node, where one read of the socket can hand over
 * the reply and the flush's frames together. A `send` that never calls it
 * has its layers finished when its promise resolves. A reply that is a "no"
 * (`run.isRefused`) drops them instead, as a failure does.
 */
export async function mutateOptimistically<T>(
  store: StoreInternals,
  target: OptimisticTarget,
  optimistic: false | OptimisticUpdate<unknown> | undefined,
  input: unknown,
  send: (replied: (data: T) => void) => Promise<T>,
  run: MutationRun = {},
): Promise<T> {
  const ignore = (): void => undefined;
  if (optimistic === false) {
    return await send(ignore);
  }
  const opened = openLayers(store, target, optimistic, input);
  if (opened.layers.length === 0 && opened.additions.length === 0) {
    return await send(ignore);
  }
  // Kept additions stay, refused; `retry` sends the same call again, its update adding them anew.
  const { isRefused } = run;
  const refusalOf = (error: QuickdrawError): Refusal => ({
    error,
    retry:
      run.resend ??
      (() => mutateOptimistically(store, target, optimistic, input, send, { isRefused })),
  });
  let finished = false;
  const replied = (data: T): void => {
    if (finished) {
      return;
    }
    finished = true;
    if (saysNo(run, data)) {
      store.refuse(opened, refusalOf(new QuickdrawError("CONFLICT", "The answer is a no", data)));
    } else {
      store.finish(opened, data);
    }
  };
  try {
    const data = await send(replied);
    replied(data);
    return data;
  } catch (error) {
    const refusal = refusalOf(failureOf(error));
    const apply = (): void => {
      if (isUnknownOutcome(error)) {
        // The server may have made the write: the scopes' next loads say (`additions.ts`).
        store.unknown(opened, refusal);
      } else {
        store.refuse(opened, refusal);
      }
    };
    if (run.onFailed === undefined) {
      apply();
    } else {
      run.onFailed(apply);
    }
    throw error;
  }
}

/** One attempt of a mutation: its input, its `optimistic` option, and how it runs. */
export interface MutationAttempt extends MutationRun {
  readonly input: unknown;
  readonly optimistic: false | OptimisticUpdate<unknown> | undefined;
}

/**
 * Makes one attempt of mutation `target` over `connection`: runs its
 * optimistic update in `store`, sends the call, and gives the reply to the
 * update the moment it arrives. Resolves with the output, or rejects with
 * the call's `QuickdrawError`, or with what the update threw, nothing sent.
 */
export async function attemptMutation<Output>(
  store: StoreInternals,
  connection: QuickdrawConnection,
  target: MethodTarget,
  { input, optimistic, ...run }: MutationAttempt,
): Promise<Output> {
  const { service, method, output, collections } = target;
  return await mutateOptimistically<Output>(
    store,
    { service, entityOutput: output === "entity", collections },
    optimistic,
    input,
    (replied) =>
      callData<Output>(connection, {
        service,
        method,
        input,
        kind: "mutation",
        onReply: (reply) => {
          if (!isNotModified(reply)) {
            replied(reply.d as Output);
          }
        },
      }),
    run,
  );
}
