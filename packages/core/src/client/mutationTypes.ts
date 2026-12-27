// What a contract says about its mutations, for whoever makes them: the
// typed client's hooks (`clientTypes.ts`) and a live store's `mutationOf`
// (`mutationOf.ts`). Nothing here names a TanStack type, so the declarations
// of `./client/core` may hold it.

import type { AnyContract } from "../contract/defineContract";
import type {
  CollectionName,
  EntityOf,
  InputOf,
  ItemOf,
  KindOf,
  MethodName,
  ScopeOf,
} from "../contract/infer";
import type { OptimisticCache } from "./optimistic";

/** The names of a contract's mutations. */
export type MutationName<C extends AnyContract> = {
  readonly [M in MethodName<C>]: KindOf<C, M> extends "mutation" ? M : never;
}[MethodName<C>];

/** What a mutation's `mutate` takes: its input, which may be left out when the method accepts `undefined`. */
export type MutationVariables<C extends AnyContract, M extends MethodName<C>> =
  undefined extends InputOf<C, M> ? InputOf<C, M> | void : InputOf<C, M>;

/**
 * What a custom optimistic update of a mutation of contract `C` writes
 * through: layers over its entity's rows and its collections' items, and
 * items added to its collections' scopes.
 */
export type OptimisticCacheOf<C extends AnyContract> = OptimisticCache<
  EntityOf<C>,
  { readonly [K in CollectionName<C>]: ItemOf<C, K> },
  { readonly [K in CollectionName<C>]: ScopeOf<C, K> }
>;
