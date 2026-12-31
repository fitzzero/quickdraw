"use client";

// How the typed client runs its services' `adminMeta` for `useAdminServices`
// (`admin.ts`): one TanStack query per service, made as
// `qd.<service>.admin.adminMeta.useQuery()` makes it (`hooks.ts`), under the
// same key, so the two share one cached result. It runs once the server's
// hello on the current credentials has arrived, and retries as every query
// does. A service whose `adminMeta` refused the user (`FORBIDDEN`,
// `UNAUTHENTICATED`) is not asked again (not on a remount, not after a
// reconnect) until the user's grant on that service changes: its access is
// the service grant, which the hello and `qd:access` carry (`adminGrants.ts`).

import { useQueries, type QueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback } from "react";
import type { AdminServiceMeta } from "../contract/kits/admin";
import type { AdminMetaQuery, AdminMetaState, UseAdminGrants, UseAdminRefresh } from "./admin";
import { grantOn, rememberAnswer, standingRefusal } from "./adminGrants";
import { shouldRetry } from "./call";
import {
  useAwaitingHello,
  useQueriesHello,
  useQuickdrawContext,
  useServiceAccess,
} from "./context";
import { shareKeepingVersion } from "./hooks";
import { methodKey } from "./keys";
import { fetchMethodQuery } from "./query";

/** The user's service-wide grants under the provider (`useServiceAccess`). */
export const useClientAdminGrants: UseAdminGrants = () =>
  useServiceAccess(useQuickdrawContext("useAdminServices").connection);

/** Reads the `adminMeta` of `queries` again in `queryClient`; never rejects. */
export async function refetchMeta(
  queryClient: QueryClient,
  queries: readonly AdminMetaQuery[],
): Promise<void> {
  await Promise.all(
    queries.map(({ serviceName, method }) =>
      queryClient.refetchQueries({
        queryKey: methodKey(serviceName, method, undefined),
        exact: true,
      }),
    ),
  );
}

/** Asks the typed client's `adminMeta` again, but for a service whose refusal stands. */
export const useClientAdminRefresh: UseAdminRefresh = (queries, enabled) => {
  const { connection, queryClient } = useQuickdrawContext("useAdminServices");
  const live = useQueriesHello(connection) !== null;
  return useCallback(async () => {
    if (enabled && live) {
      await refetchMeta(
        queryClient,
        queries.filter(
          ({ serviceName }) => standingRefusal(queryClient, connection, serviceName) === undefined,
        ),
      );
    }
  }, [connection, queryClient, queries, enabled, live]);
};

/** The typed client's `adminMeta` queries, under the provider it renders in. */
export function useClientAdminMeta(
  queries: readonly AdminMetaQuery[],
  enabled: boolean,
): readonly AdminMetaState[] {
  const { connection, queryClient } = useQuickdrawContext("useAdminServices");
  const live = useQueriesHello(connection) !== null;
  const awaiting = useAwaitingHello(connection, queryClient);
  const refusals = queries.map(({ serviceName }) =>
    standingRefusal(queryClient, connection, serviceName),
  );
  const states = useQueries(
    {
      queries: queries.map((query, index) => {
        const queryKey = methodKey(query.serviceName, query.method, undefined);
        return {
          queryKey,
          queryFn: async ({ signal }: { readonly signal: AbortSignal }) => {
            const grant = grantOn(connection, query.serviceName);
            try {
              const meta = await fetchMethodQuery<AdminServiceMeta>(
                connection,
                queryClient,
                {
                  service: query.serviceName,
                  method: query.method,
                  input: undefined,
                  key: queryKey,
                },
                signal,
              );
              rememberAnswer(queryClient, query.serviceName, grant, null);
              return meta;
            } catch (error) {
              rememberAnswer(queryClient, query.serviceName, grant, error);
              throw error;
            }
          },
          // Refused under the grant the user still holds: not asked again.
          enabled: live && enabled && refusals[index] === undefined,
          retry: shouldRetry,
          structuralSharing: shareKeepingVersion(undefined),
        };
      }),
      // A refusal that stands is the answer, also once TanStack has collected the refused query.
      // A new function each time: TanStack keeps the result while what it returns is equal.
      combine: (results: UseQueryResult<AdminServiceMeta>[]): AdminMetaState[] =>
        results.map(({ data, error }, index) => ({
          data,
          error: error ?? refusals[index]?.error ?? null,
        })),
    },
    queryClient,
  );
  // While new credentials await their hello, what is cached may be the last user's.
  return awaiting ? states.map(() => NOTHING_YET) : states;
}

const NOTHING_YET: AdminMetaState = Object.freeze({ data: undefined, error: null });
