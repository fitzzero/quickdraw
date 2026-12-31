"use client";

// The admin kit's client half (RFC 0003 sections 11 and 12.4). For a
// contract with the kit, `qd.<service>.admin` holds the members of its admin
// methods, `qd.task.admin.adminList.useQuery({ page })`, found by what the
// contract half marked them with, never by their names; they are the same
// members as `qd.<service>.<method>`, gathered for admin screens. A contract
// without the kit has no `admin` member (the name is reserved, so no method
// or collection takes it). The kit's reads of rows are not live, so their
// `useQuery` defaults to `staleTime: 0` (`MethodTarget.queryDefaults`,
// `members.ts`): a screen reads them again whenever it mounts.
//
// `useAdminServices(qd)` lists the client's services an admin screen can
// show: those whose contract has the kit's `adminMeta` and whose `adminMeta`
// answers the user, with the display name it gives. One query per service,
// cached under the same key as `qd.<service>.admin.adminMeta.useQuery()`, so
// the screen that follows reads the cache. It asks only the services the
// user's grants allow (the server's hello names them): `Admin`, what the
// kit's methods require unless the service says otherwise (`requires`
// changes it), so a user who administers nothing sends nothing (finding
// F3.6). 4.1 apps listed the services the user's `serviceAccess` granted
// `Admin` on, and fetched each `adminMeta` one at a time through untyped
// hooks.

import { useMemo } from "react";
import type { AccessLevel } from "../contract/access";
import type { ContractFacts } from "../contract/facts";
import type { AdminMethodName } from "../contract/kits/admin";
import { useClientAdminGrants, useClientAdminMeta, useClientAdminRefresh } from "./adminMeta";
import {
  adminMethodsIn,
  allowed,
  summarize,
  type AdminMetaState,
  type AdminServicesOptions,
  type AdminServicesSnapshot,
} from "./adminServices";
import type { Refreshable } from "./live/holding";

export type { AdminMetaState, AdminServiceInfo } from "./adminServices";

/** One service's `adminMeta` query, as `useAdminServices` runs it. */
export interface AdminMetaQuery {
  /** The service's key on the client. */
  readonly key: string;
  /** The service's name on the wire. */
  readonly serviceName: string;
  /** The `adminMeta` method's name in the contract. */
  readonly method: string;
  /** Its member: a mock client answers from the member's stub. */
  readonly member: { call(): Promise<unknown> };
}

/**
 * Runs the `adminMeta` queries of a client's services, one TanStack query
 * each, as the client's own query hooks run them (a mock client from its
 * stubs). A hook: the client that built the namespaces gives it.
 */
export type UseAdminMeta = (
  queries: readonly AdminMetaQuery[],
  enabled: boolean,
) => readonly AdminMetaState[];

/** The user's service-wide grants, from the hello on the current credentials; `null` before it. A hook. */
export type UseAdminGrants = () => Readonly<Record<string, AccessLevel>> | null;

/** What asks the `adminMeta` of `queries` again, but for those that refused the user; nothing unless `enabled`. A hook. */
export type UseAdminRefresh = (
  queries: readonly AdminMetaQuery[],
  enabled: boolean,
) => () => Promise<void>;

/** How a client runs its admin namespaces' hooks: the real client's, or a mock's. */
export interface AdminHooks {
  readonly useMeta: UseAdminMeta;
  readonly useGrants: UseAdminGrants;
  readonly useRefresh: UseAdminRefresh;
}

/** What `useAdminServices` and `adminOf` read of one service's `admin` namespace. */
export interface AdminNamespace {
  readonly serviceName: string;
  readonly meta: { readonly method: string; readonly member: AdminMetaQuery["member"] } | undefined;
  /** The namespace's members by what the kit made them for, whatever the contract named them. */
  readonly byKind: Readonly<Partial<Record<AdminMethodName, object>>>;
  /** A mock client's hooks; `undefined` for the typed client, whose are in `adminMeta.ts`. */
  readonly hooks: AdminHooks | undefined;
}

const NAMESPACES = new WeakMap<object, AdminNamespace>();

/**
 * The `admin` member of a contract's service on a client: the members of
 * the admin kit's methods, by their names in the contract; nothing for a
 * contract without the kit. `methods` are the service's method members;
 * `hooks` are how a mock client runs `adminMeta` and reads the user's grants
 * for `useAdminServices`. The typed client gives none: `useAdminServices`
 * has its own, so a page without that hook doesn't load them.
 */
export function adminNamespace(
  contract: ContractFacts,
  methods: Readonly<Record<string, object>>,
  hooks?: AdminHooks,
): Readonly<Record<string, object>> {
  const kit = adminMethodsIn(contract).flatMap(({ name, kind }) => {
    const member = Object.hasOwn(methods, name) ? methods[name] : undefined;
    return member === undefined ? [] : [{ name, kind, member }];
  });
  if (kit.length === 0) {
    return {};
  }
  const namespace = Object.freeze(
    Object.fromEntries(kit.map(({ name, member }) => [name, member])),
  );
  const meta = kit.find(({ kind }) => kind === "adminMeta");
  NAMESPACES.set(namespace, {
    serviceName: contract.name,
    meta:
      meta === undefined
        ? undefined
        : { method: meta.name, member: meta.member as AdminMetaQuery["member"] },
    byKind: Object.freeze(Object.fromEntries(kit.map(({ kind, member }) => [kind, member]))),
    hooks,
  });
  return { admin: namespace };
}

/** The registered namespace of `client[key].admin`, or `undefined`. */
export function adminNamespaceOf(client: object, key: string): AdminNamespace | undefined {
  const service: unknown = Object.hasOwn(client, key) ? Reflect.get(client, key) : undefined;
  const admin: unknown = isObject(service) ? Reflect.get(service, "admin") : undefined;
  return isObject(admin) ? NAMESPACES.get(admin) : undefined;
}

/** The keys of a client's services that have the admin kit: those with an `admin` member. */
export type AdminKeysOf<Client> = {
  [Key in keyof Client & string]: Client[Key] extends { readonly admin: object } ? Key : never;
}[keyof Client & string];

/** Options of `useAdminServices`. */
export interface UseAdminServicesOptions extends AdminServicesOptions {
  /** `false` asks nothing and lists nothing. Default `true`. */
  readonly enabled?: boolean;
}

/** What `useAdminServices` returns. */
export interface UseAdminServicesResult<Key extends string = string>
  extends AdminServicesSnapshot<Key>, Refreshable {
  /**
   * Asks the `adminMeta` of each service again that the user's grants allow,
   * after an `error` for example. One that refused the user is not asked
   * until their grant on it changes, and one still on its way for the first
   * time is waited for. While queries can't run, it asks nothing. It never
   * rejects: the result says how that went.
   */
  refresh(): Promise<void>;
}

/** A client's `adminMeta` queries, and how the client runs them. */
interface AdminQueries {
  readonly hooks: AdminHooks;
  readonly queries: readonly AdminMetaQuery[];
}

const NOTHING: readonly AdminMetaState[] = Object.freeze([]);

const NO_GRANTS: Readonly<Record<string, AccessLevel>> = Object.freeze({});

const refreshNothing = (): Promise<void> => Promise.resolve();

const NO_QUERIES: AdminQueries = Object.freeze({
  queries: Object.freeze([]),
  hooks: {
    useMeta: () => NOTHING,
    useGrants: () => NO_GRANTS,
    useRefresh: () => refreshNothing,
  },
});

const QUERIES = new WeakMap<object, AdminQueries>();

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/** The `adminMeta` queries of the client's services with the kit: worked out once per client. */
function queriesOf(client: object): AdminQueries {
  const known = QUERIES.get(client);
  if (known !== undefined) {
    return known;
  }
  const found = Object.entries(client).flatMap(([key, service]) => {
    const admin: unknown = isObject(service) ? Reflect.get(service, "admin") : undefined;
    const namespace = isObject(admin) ? NAMESPACES.get(admin) : undefined;
    return namespace?.meta === undefined ? [] : [{ key, namespace, meta: namespace.meta }];
  });
  const [first] = found;
  const queries: AdminQueries =
    first === undefined
      ? NO_QUERIES
      : Object.freeze({
          queries: Object.freeze(
            found.map(({ key, namespace, meta }) =>
              Object.freeze({
                key,
                serviceName: namespace.serviceName,
                method: meta.method,
                member: meta.member,
              }),
            ),
          ),
          hooks: first.namespace.hooks ?? {
            useMeta: useClientAdminMeta,
            useGrants: useClientAdminGrants,
            useRefresh: useClientAdminRefresh,
          },
        });
  QUERIES.set(client, queries);
  return queries;
}

const NONE: UseAdminServicesResult = Object.freeze({
  services: Object.freeze([]),
  isLoading: false,
  error: null,
  refresh: refreshNothing,
});

/**
 * The services of `client` an admin screen can show: those whose contract
 * has the admin kit's `adminMeta`, once their `adminMeta` answers the user
 * (a service whose `adminMeta` refuses the user, `FORBIDDEN` or
 * `UNAUTHENTICATED`, is left out), with the display name it gives. It asks
 * only the services the user's grants allow (`requires`, `Admin` by
 * default), once the server's hello named them, and asks a refused one
 * again only when the user's grant on it changes. When an `adminMeta` fails
 * otherwise, `error` says why, and `refresh()` asks again. Pass the same
 * client on every render.
 *
 * @example
 * const { services, isLoading } = useAdminServices(qd);
 * services.map(({ key, displayName }) => <Link href={`/admin/${key}`}>{displayName}</Link>);
 */
export function useAdminServices<Client extends object>(
  client: Client,
  options: UseAdminServicesOptions = {},
): UseAdminServicesResult<AdminKeysOf<Client>> {
  if (!isObject(client)) {
    throw new TypeError("useAdminServices: pass the client createQuickdrawClient made");
  }
  const enabled = options.enabled !== false;
  const { requires } = options;
  const { queries, hooks } = queriesOf(client);
  const { useMeta, useGrants, useRefresh } = hooks;
  const grants = useGrants();
  const asked = useMemo(() => allowed(queries, grants, requires), [queries, grants, requires]);
  const mayAsk = enabled && grants !== null;
  const states = useMeta(asked, mayAsk);
  const refresh = useRefresh(asked, mayAsk);
  return useMemo(
    () => (enabled ? { ...summarize(asked, states, grants !== null), refresh } : NONE),
    [asked, states, enabled, grants, refresh],
  ) as UseAdminServicesResult<AdminKeysOf<Client>>;
}
