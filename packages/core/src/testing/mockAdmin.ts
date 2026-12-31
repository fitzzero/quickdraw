// The mock client's `qd.<service>.admin` (`mockClient.ts`): the same
// namespace as the typed client's (`../client/admin.ts`), holding the mocked
// members of the admin methods, so `qd.task.admin.adminList.mockResolvedValue`
// sets the same stub as `qd.task.adminList`. `useAdminServices` on a mock
// client asks each `adminMeta` stub the session's grants allow (`$session`,
// `serviceAccess`) at once, on the mock's cache, so a component test lists
// services with `adminMeta.mockResolvedValue(meta)`.

import { useQueries, type QueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import {
  adminNamespace,
  type AdminMetaQuery,
  type AdminMetaState,
  type UseAdminGrants,
  type UseAdminMeta,
  type UseAdminRefresh,
} from "../client/admin";
import { isAdminRefusal } from "../client/adminGrants";
import { refetchMeta } from "../client/adminMeta";
import { methodKey } from "../client/keys";
import type { ContractFacts } from "../contract/facts";
import type { MockStore } from "./mockLive";
import { sessionIn, useSessionScope } from "./mockScope";

function statesOf(results: UseQueryResult<unknown>[]): AdminMetaState[] {
  return results.map((result) => ({
    data: result.data as AdminMetaState["data"],
    error: result.error,
  }));
}

/** The mock client's `admin` member of a contract's service, on the mock's cache, with its session's grants. */
export function mockAdminNamespace(
  contract: ContractFacts,
  methods: Readonly<Record<string, object>>,
  queryClient: QueryClient,
  store: MockStore,
): Readonly<Record<string, object>> {
  const useMockAdminMeta: UseAdminMeta = (queries: readonly AdminMetaQuery[], enabled: boolean) =>
    useQueries(
      {
        queries: queries.map((query) => ({
          queryKey: methodKey(query.serviceName, query.method, undefined),
          queryFn: () => query.member.call(),
          enabled,
          retry: false,
        })),
        combine: statesOf,
      },
      queryClient,
    );
  const useMockGrants: UseAdminGrants = () => {
    // Under a `$Provider` with a `session` prop, that session's grants (`mockScope.ts`).
    const scope = useSessionScope(store);
    const grants = () => {
      const session = sessionIn(store, scope);
      return session.isKnown ? session.serviceAccess : null;
    };
    return useSyncExternalStore(store.subscribe, grants, grants);
  };
  const useMockRefresh: UseAdminRefresh = (queries, enabled) =>
    useCallback(async () => {
      if (enabled) {
        const errorOf = ({ serviceName, method }: AdminMetaQuery): unknown =>
          queryClient.getQueryState(methodKey(serviceName, method, undefined))?.error;
        // As on the typed client, one that refused is not asked again.
        await refetchMeta(
          queryClient,
          queries.filter((query) => !isAdminRefusal(errorOf(query))),
        );
      }
    }, [queries, enabled]);
  return adminNamespace(contract, methods, {
    useMeta: useMockAdminMeta,
    useGrants: useMockGrants,
    useRefresh: useMockRefresh,
  });
}
