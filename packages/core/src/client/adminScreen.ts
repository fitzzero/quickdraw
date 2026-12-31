"use client";

// A screen that serves every admin service from its metadata (RFC 0003
// section 12.4): the route names the service's key, `useAdminServices(qd)`
// lists them, and `adminMeta` names the fields at run time. Over a union of
// keys, `qd[key].admin` is a union of members typed per entity, whose sort
// fields and data cannot be given names read from `adminMeta`, so such a
// screen needed a cast (finding F3.7). `adminOf(qd, key)` gives one shape
// for every service instead: the same members, typed by field name. Without
// React, `adminScreenOf` (`adminScreenOf.ts`) gives that shape over a live
// store.

import type {
  QueryClient,
  Updater,
  UseMutationResult,
  UseQueryResult,
} from "@tanstack/react-query";
import type { AdminServiceMeta } from "../contract/kits/admin";
import type {
  AdminPage,
  AdminSetGrantsInput,
  AdminSubscribers,
} from "../contract/kits/adminSchemas";
import type { QuickdrawError } from "../protocol/errors";
import { adminNamespaceOf, type AdminKeysOf } from "./admin";
import type { AdminListRequest, AdminRow, AdminWriteData } from "./adminScreenTypes";
import { checkScreen } from "./adminServices";
import type { MutationCallOptions, QueryCallOptions } from "./callMethod";
import type { MethodMutationOptions, MethodQueryOptions } from "./hooks";
import type { MethodQueryKey } from "./keys";

/** A query member of an admin screen: the typed client's, typed by field name. */
export interface AdminQueryMember<Input, Output> {
  useQuery<Data = Output>(
    input: Input,
    options?: MethodQueryOptions<Output, Data, Input>,
  ): UseQueryResult<Data, QuickdrawError>;
  call(input: Input, options?: QueryCallOptions): Promise<Output>;
  key(input: Input): MethodQueryKey<Input>;
  prefetch(queryClient: QueryClient, input: Input): Promise<void>;
  /**
   * Writes the cached result for `input`, as the typed client's `setData`
   * does: `updater` is the new result, or a function of the cached one
   * (`undefined` when nothing is cached; returning `undefined` writes
   * nothing), and it returns what the cache then holds. The admin kit's
   * reads are not live, so this is how a screen shows the row a write
   * returned: `admin.adminGet?.setData({ id: row.id }, row)`.
   */
  setData(
    input: Input,
    updater: Updater<Output | undefined, Output | undefined>,
  ): Output | undefined;
}

/** A mutation member of an admin screen: the typed client's, typed by field name. */
export interface AdminMutationMember<Input, Output> {
  useMutation<Context = unknown>(
    options?: MethodMutationOptions<Output, Input, Context>,
  ): UseMutationResult<Output, QuickdrawError, Input, Context>;
  call(input: Input, options?: MutationCallOptions): Promise<Output>;
}

/**
 * The admin kit's members of one service as a screen driven by `adminMeta`
 * calls them: rows and inputs by field name, the same for every service.
 * `adminMeta` and `adminList` are always there; a method the contract does
 * not expose (`admin.contract({ expose })`) is absent.
 */
export interface AdminScreen {
  readonly adminMeta: AdminQueryMember<undefined, AdminServiceMeta>;
  readonly adminList: AdminQueryMember<AdminListRequest | undefined, AdminPage<AdminRow>>;
  readonly adminGet?: AdminQueryMember<{ readonly id: string }, AdminRow>;
  readonly adminCreate?: AdminMutationMember<{ readonly data: AdminWriteData }, AdminRow>;
  readonly adminUpdate?: AdminMutationMember<
    { readonly id: string; readonly data: AdminWriteData },
    AdminRow
  >;
  readonly adminDelete?: AdminMutationMember<{ readonly id: string }, null>;
  readonly adminSubscribers?: AdminQueryMember<{ readonly id: string }, AdminSubscribers>;
  readonly adminReemit?: AdminMutationMember<{ readonly id: string }, AdminSubscribers>;
  /** Only with `admin.contract({ grants: true })`. */
  readonly adminSetGrants?: AdminMutationMember<AdminSetGrantsInput, AdminRow>;
}

const SCREENS = new WeakMap<object, AdminScreen>();

/**
 * `client[key].admin` as one shape for every service: the same members,
 * keyed by what the kit made them for and typed by field name, for a screen
 * that reads the fields from `adminMeta` at run time. Throws a `TypeError`
 * for a key whose contract has no admin kit, or exposes no `adminMeta` or
 * `adminList`. The same object for the same service every time, so its
 * hooks can be called on every render.
 *
 * @example
 * const admin = adminOf(qd, key); // key: AdminKeysOf<typeof qd>, from the route
 * const { data: meta } = admin.adminMeta.useQuery(undefined);
 * const { data: page } = admin.adminList.useQuery({ page, sort: { field: "createdAt", direction: "desc" } });
 */
export function adminOf<Client extends object>(
  client: Client,
  key: AdminKeysOf<Client>,
): AdminScreen {
  const namespace = adminNamespaceOf(client, key);
  if (namespace === undefined) {
    throw new TypeError(`adminOf: "${key}" is not a service of this client with the admin kit`);
  }
  const known = SCREENS.get(namespace);
  if (known !== undefined) {
    return known;
  }
  checkScreen("adminOf", key, namespace.byKind);
  const screen = Object.freeze({ ...namespace.byKind }) as unknown as AdminScreen;
  SCREENS.set(namespace, screen);
  return screen;
}
