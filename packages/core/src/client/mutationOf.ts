// `mutationOf(store, { contract, method, optimistic })` (RFC 0003 sections
// 11.4 and 11.5): a contract's mutation for a client without React, shown at
// once in what `holdCollection` and `holdEntity` hold of the same live
// store. What `useMutation` is to a typed client, made of the same code: the
// optimistic update and the call (`optimisticCall.ts`), the overlays
// (`optimistic.ts`), and whom a call is made as (`issuer.ts`).
//
// - It holds no state: the holdings show what is on its way (`pending`,
//   `checking`) and what was refused (`refused`), and `mutateAsync`'s
//   promise says how a call ended.
// - A call is made as the user of the moment it is sent, and a refused
//   item's `retry()` sends it again as that user only: once another user
//   acts on the connection, or while new credentials await their hello, it
//   fails `CANCELLED`, never sent.
//
// React-free, and TanStack-free.

import type { AnyContract } from "../contract/defineContract";
import type { OutputOf } from "../contract/infer";
import { QuickdrawError } from "../protocol/errors";
import { bringOverlays } from "./bringOverlays";
import { targetOf } from "./callMethod";
import { checkTicket, ticketOf, type Ticket } from "./issuer";
import { liveOverlaysOf, type LiveStore } from "./live/liveStore";
import type { MutationName, MutationVariables, OptimisticCacheOf } from "./mutationTypes";
import { attemptMutation, type OptimisticUpdate } from "./optimisticCall";
import { rethrowLater } from "./watch";

/** The mutation {@link mutationOf} makes, and what it shows at once. */
export interface MutationTarget<C extends AnyContract, M extends MutationName<C>> {
  readonly contract: C;
  readonly method: M;
  /**
   * The mutation's optimistic update, as `useMutation`'s: `false` for none,
   * or a function that shows its own through `cache` (`patchEntity`,
   * `removeEntity`, `patchItem`, `addItem`, `addEntity`). Left out, a
   * mutation whose input has `id` and whose output is `"entity"` shows its
   * input's other fields over that row from the moment it is sent.
   */
  readonly optimistic?: false | OptimisticUpdate<MutationVariables<C, M>, OptimisticCacheOf<C>>;
  /**
   * Says that an answer is a "no", such as `{ error: "name_taken" }`: what was
   * shown at once then goes at once too, as after an error, and an item added
   * with `{ onRefused: "keep" }` moves to `refused`, with a `CONFLICT` whose
   * `data` is the answer. `mutateAsync` still resolves with that answer. Left
   * out, every answer is a yes.
   */
  readonly isRefused?: (answer: OutputOf<C, M>) => boolean;
}

/** A contract's mutation, over one live store. */
export interface LiveMutation<C extends AnyContract, M extends MutationName<C>> {
  /**
   * Sends it, and returns nothing: a failure shows in what the update did,
   * taken back or, for an item added with `{ onRefused: "keep" }`, in its
   * scope's `refused`. An error the update itself throws is reported, as a
   * listener's is, and nothing is sent.
   */
  mutate(input: MutationVariables<C, M>): void;
  /**
   * Sends it: resolves with the output, or rejects with the call's
   * `QuickdrawError`, or with what the update threw, nothing sent.
   */
  mutateAsync(input: MutationVariables<C, M>): Promise<OutputOf<C, M>>;
}

/**
 * Mutation `target.method` of `target.contract`, sent over the connection of
 * `store` and shown at once in what `store` holds. Throws a `TypeError` for
 * a method the contract does not declare, and for a query.
 *
 * @example
 * const rename = mutationOf(live, { contract: task, method: "update" });
 * rename.mutate({ id, title });
 * const row = await rename.mutateAsync({ id, title });
 */
export function mutationOf<C extends AnyContract, M extends MutationName<C>>(
  store: LiveStore,
  target: MutationTarget<C, M>,
): LiveMutation<C, M> {
  const { connection } = store;
  const overlays = liveOverlaysOf(store).open(bringOverlays);
  const method = targetOf("mutationOf", target.contract, target.method);
  if (method.kind !== "mutation") {
    throw new TypeError(`mutationOf: ${method.service}.${method.method} is a query`);
  }
  const optimistic = target.optimistic as false | OptimisticUpdate<unknown> | undefined;
  const isRefused = target.isRefused as ((answer: unknown) => boolean) | undefined;
  /** Sends the call with `ticket`, its own: checked first, and handed on to its `retry()`. */
  const send = async (input: unknown, ticket: Ticket): Promise<OutputOf<C, M>> => {
    checkTicket(ticket, connection);
    return await attemptMutation<OutputOf<C, M>>(overlays, connection, method, {
      input,
      optimistic,
      isRefused,
      resend: async () => await send(input, ticket),
    });
  };
  const mutateAsync = async (input: MutationVariables<C, M>): Promise<OutputOf<C, M>> =>
    await send(input, ticketOf(connection));
  return Object.freeze({
    mutate(input: MutationVariables<C, M>): void {
      mutateAsync(input).catch((error: unknown) => {
        if (!(error instanceof QuickdrawError)) {
          rethrowLater(error);
        }
      });
    },
    mutateAsync,
  });
}
