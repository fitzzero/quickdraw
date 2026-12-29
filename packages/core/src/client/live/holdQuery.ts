// `holdQuery(store, { contract, method, input }, listener)` (RFC 0003
// sections 11.3 and 11.5): a contract's query, held in a script's live store
// (`liveStore.ts`) and shown as `useQuery` shows it: read once the user is
// known, asked for again whenever what its contract method `watch`es has
// changed and after a lost connection, one question at a time
// (`heldQuery.ts`), with what the store's mutations (`../mutationOf.ts`) show
// at once laid over the rows it returns. See `holding.ts` for when the
// listener is called.
//
// React-free, and TanStack-free.

import type { AnyContract } from "../../contract/defineContract";
import type { KindOf, MethodName, OutputOf } from "../../contract/infer";
import { targetOf, type MethodInput } from "../callMethod";
import { seenSource } from "./entryHolding";
import { refreshingOf, type QueryHolding, type QuerySnapshot } from "./holding";
import type { LiveStore } from "./liveStore";
import { queriesOf } from "./queries";
import { UNREAD, shownQuery, type QueryEntry } from "./queryEntry";

/** The names of a contract's queries. */
export type QueryName<C extends AnyContract> = {
  readonly [M in MethodName<C>]: KindOf<C, M> extends "query" ? M : never;
}[MethodName<C>];

/** What `holdQuery` holds: a contract's query, with one input. */
export type HoldQueryTarget<C extends AnyContract, M extends QueryName<C>> = {
  readonly contract: C;
  readonly method: M;
} & MethodInput<C, M>;

/**
 * Holds query `target.method` of `target.contract` with `target.input` in
 * `store`, and calls `listener` with what it shows as that changes. For
 * another input, hold another query. While something holds this one already,
 * the new holding shows the last answer, however old, and asks nothing: call
 * its `refresh()` when the contract gives the query no `watch`. Throws a
 * `TypeError` for a method the contract does not declare, and for a mutation.
 *
 * @example
 * const stats = holdQuery(live, { contract: task, method: "stats", input: { projectId } }, ({ data, error }) => {
 *   if (data) draw(data);
 *   else if (error) showProblem(error, stats.refresh);
 * });
 */
export function holdQuery<C extends AnyContract, M extends QueryName<C>>(
  store: LiveStore,
  target: HoldQueryTarget<C, M>,
  listener: (snapshot: QuerySnapshot<OutputOf<C, M>>) => void,
): QueryHolding<OutputOf<C, M>> {
  const method = targetOf("holdQuery", target.contract, target.method);
  if (method.kind !== "query") {
    throw new TypeError(`holdQuery: ${method.service}.${method.method} is a mutation`);
  }
  const { entry: query, release } = queriesOf(store).hold(method, target.input);
  const source = seenSource<QueryEntry, QuerySnapshot<unknown>>(
    store,
    method.service,
    query,
    ({ entry = UNREAD, overlays }) => shownQuery(entry, method.output, overlays),
  );
  return refreshingOf(
    { ...source, letGo: release },
    query.refresh,
    listener as (snapshot: QuerySnapshot<unknown>) => void,
  ) as QueryHolding<OutputOf<C, M>>;
}
