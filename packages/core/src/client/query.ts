// How a query hook (and a prefetch) reads into a `QueryClient`'s cache: by
// the rules of `queryRead.ts`, with the result cached under the query's key
// as the one held, and the clock of the client's overlays
// (`queryOverlays.ts`). A refused read takes the cached result out of its
// query, so `data` never holds what the user may no longer read beside the
// error (TanStack keeps the last data on an error).
//
// React-free: it reads the cache through the `QueryClient` it is given.

import type { QueryClient } from "@tanstack/react-query";
import type { QuickdrawConnection } from "./connection";
import type { MethodQueryKey } from "./keys";
import { overlaysOf } from "./queryOverlays";
import { readQuery, type QueryRequest } from "./queryRead";

/** A query to fetch: the call, the key its result is cached under, and the method's output. */
export interface MethodQuery extends QueryRequest {
  readonly key: MethodQueryKey;
}

/** Takes the cached result out of the query of `key`: its read was refused. */
function forgetResult(queryClient: QueryClient, key: MethodQueryKey): void {
  const cached = queryClient.getQueryCache().find({ queryKey: key, exact: true });
  if (cached !== undefined && cached.state.data !== undefined) {
    cached.setState({ ...cached.state, data: undefined });
  }
}

/**
 * Fetches a query's result for `queryClient`'s cache, once the server's
 * hello has named the user: sends the version of the cached result as `v`,
 * resolves with the cached result itself when the server answers "not
 * modified", and calls once more without a version when that result left
 * the cache meanwhile. A refusal (`FORBIDDEN`, `UNAUTHENTICATED`,
 * `NOT_FOUND`) also takes the cached result out of the query.
 */
export async function fetchMethodQuery<Output>(
  connection: QuickdrawConnection,
  queryClient: QueryClient,
  query: MethodQuery,
  signal?: AbortSignal,
): Promise<Output> {
  const cache = {
    get: () => queryClient.getQueryData(query.key),
    forget: () => {
      forgetResult(queryClient, query.key);
    },
    now: () => overlaysOf(queryClient).now(),
  };
  return await readQuery<Output>(connection, cache, query, signal);
}
