// The mock client's `qd.<service>.admin` (`mockClient.ts`): the same
// namespace as the typed client's (`../client/admin.ts`), holding the mocked
// members of the admin methods, so `qd.task.admin.adminList.mockResolvedValue`
// sets the same stub as `qd.task.adminList`. `useAdminServices` on a mock
// client asks each `adminMeta` stub the session's grants allow (`$session`,
// `serviceAccess`) at once, on the mock's cache, so a component test lists
// services with `adminMeta.mockResolvedValue(meta)`. A stub that refused is
// asked again as the typed client asks a server: once the session's grant on
// the service, or its user, is another one. A new answer set on the stub and
// a reset forget the refusal too.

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
import { isAdminRefusal, type AdminRefusal } from "../client/adminGrants";
import { refetchMeta } from "../client/adminMeta";
import { methodKey } from "../client/keys";
import type { ContractFacts } from "../contract/facts";
import type { MockStore } from "./mockLive";
import { refusalsIn } from "./mockRefusals";
import { sessionIn, useSessionScope } from "./mockScope";

/** The mock client's `admin` member of a contract's service, on the mock's cache, with its session's grants. */
export function mockAdminNamespace(
  contract: ContractFacts,
  methods: Readonly<Record<string, object>>,
  queryClient: QueryClient,
  store: MockStore,
): Readonly<Record<string, object>> {
  const useMockAdminMeta: UseAdminMeta = (queries: readonly AdminMetaQuery[], enabled: boolean) => {
    const scope = useSessionScope(store);
    const session = () => sessionIn(store, scope);
    // Another user or grant renders this again.
    useSyncExternalStore(store.subscribe, session, session);
    const { grant, standing, isHeld, remember } = refusalsIn(queryClient, store, scope);
    const refusals = queries.map(standing);
    // A new answer of the stub forgets a refusal without a render, so what was rendered is looked up again.
    const refusalAt = (query: AdminMetaQuery, index: number): AdminRefusal | undefined => {
      const refusal = refusals[index];
      return refusal !== undefined && isHeld(query, refusal) ? refusal : undefined;
    };
    return useQueries(
      {
        queries: queries.map((query, index) => ({
          queryKey: methodKey(query.serviceName, query.method, undefined),
          queryFn: async () => {
            const asked = grant(query.serviceName);
            try {
              const meta = await query.member.call();
              remember(query, asked, null);
              return meta;
            } catch (error) {
              remember(query, asked, error);
              throw error;
            }
          },
          enabled: () => enabled && refusalAt(query, index) === undefined,
          retry: false,
        })),
        combine: (results: UseQueryResult<unknown>[]): AdminMetaState[] =>
          queries.map((query, index) => {
            const result = results[index];
            const error = refusalAt(query, index)?.error ?? result?.error ?? null;
            // TanStack keeps the last data beside an error: one who is refused sees none of it.
            const data = isAdminRefusal(error) ? undefined : result?.data;
            return {
              data: data as AdminMetaState["data"],
              error: error as AdminMetaState["error"],
            };
          }),
      },
      queryClient,
    );
  };
  const useMockGrants: UseAdminGrants = () => {
    // Under a `$Provider` with a `session` prop, that session's grants (`mockScope.ts`).
    const scope = useSessionScope(store);
    const grants = () => {
      const session = sessionIn(store, scope);
      return session.isKnown ? session.serviceAccess : null;
    };
    return useSyncExternalStore(store.subscribe, grants, grants);
  };
  const useMockRefresh: UseAdminRefresh = (queries, enabled) => {
    const scope = useSessionScope(store);
    return useCallback(async () => {
      if (enabled) {
        const { standing } = refusalsIn(queryClient, store, scope);
        // As on the typed client, one whose refusal stands is not asked again.
        await refetchMeta(
          queryClient,
          queries.filter((query) => standing(query) === undefined),
        );
      }
    }, [queries, enabled, scope]);
  };
  return adminNamespace(contract, methods, {
    useMeta: useMockAdminMeta,
    useGrants: useMockGrants,
    useRefresh: useMockRefresh,
  });
}
