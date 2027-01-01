// Whom a mock client's `adminMeta` stubs refused, and under which grant, for
// `useAdminServices` on a mock (`mockAdmin.ts`): the typed client's rule
// (`../client/adminGrants.ts`) over the mock's session. A `$Provider` with a
// `session` prop has its own refusals, since it shows its own user.

import type { QueryClient } from "@tanstack/react-query";
import type { AdminMetaQuery } from "../client/admin";
import { refusalsOf, rememberAnswer, type AdminRefusal } from "../client/adminGrants";
import type { MockStore } from "./mockLive";
import { sessionIn, type SessionScope } from "./mockScope";
import type { SessionState } from "./mockTypes";

/** Whose refusals a mock's cache has: its own session's (the cache), and those of its `$Provider`s' sessions. */
const owners = new WeakMap<QueryClient, Set<object>>();

/** The key a method's refusal is held under. */
const refusalKey = (service: string, method: string): string => `${service}.${method}`;

/** The user's grant on `service` in a mock's session, and whose it is: `grantOn` of the typed client. */
function mockGrantOn({ serviceAccess, userId }: SessionState, service: string): string {
  const level = Object.hasOwn(serviceAccess, service) && serviceAccess[service];
  return `${String(level)} ${String(userId)}`;
}

/**
 * Forgets who was refused: by one method, whose stub got a new answer, or
 * by all of them, on a reset.
 */
export function forgetMockRefusals(
  queryClient: QueryClient,
  target?: { readonly service: string; readonly method: string },
): void {
  for (const owner of owners.get(queryClient) ?? []) {
    if (target === undefined) {
      refusalsOf(owner).clear();
    } else {
      refusalsOf(owner).delete(refusalKey(target.service, target.method));
    }
  }
  if (target === undefined) {
    owners.delete(queryClient);
  }
}

/** The refusals under one session of a mock. */
export interface MockRefusals {
  /** The user's grant on `service` now. */
  grant(service: string): string;
  /** The refusal that still stands, as on the typed client: the user holds the grant it was made under. */
  standing(query: AdminMetaQuery): AdminRefusal | undefined;
  /** False once `refusal` was forgotten, or another answer came. */
  isHeld(query: AdminMetaQuery, refusal: AdminRefusal): boolean;
  /** `query`, asked under `grant`, was answered: with its fields (`null`), or with `error`. */
  remember(query: AdminMetaQuery, grant: string, error: unknown): void;
}

/** The refusals under `$session`'s session, or under that of the `$Provider` with this `scope`. */
export function refusalsIn(
  queryClient: QueryClient,
  store: MockStore,
  scope: SessionScope | undefined,
): MockRefusals {
  const owner = scope ?? queryClient;
  const grant = (service: string): string => mockGrantOn(sessionIn(store, scope), service);
  const held = ({ serviceName, method }: AdminMetaQuery): AdminRefusal | undefined =>
    refusalsOf(owner).get(refusalKey(serviceName, method));
  return {
    grant,
    standing: (query) => {
      const refusal = held(query);
      return refusal?.grant === grant(query.serviceName) ? refusal : undefined;
    },
    isHeld: (query, refusal) => held(query) === refusal,
    remember: ({ serviceName, method }, asked, error) => {
      owners.set(queryClient, (owners.get(queryClient) ?? new Set()).add(owner));
      rememberAnswer(owner, refusalKey(serviceName, method), asked, error);
    },
  };
}
