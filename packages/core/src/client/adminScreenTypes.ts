// What an admin's pages read and write by field name (RFC 0003 section
// 12.4): the rows and inputs that `adminOf` (`adminScreen.ts`) and
// `adminScreenOf` (`adminScreenOf.ts`) share, and the members of the latter.
//
// Types only, React-free, and TanStack-free.

import type { SortDirection } from "../contract/collections";
import type { AnyContract } from "../contract/defineContract";
import type { AdminMethodsOf, AdminServiceMeta } from "../contract/kits/admin";
import type {
  AdminPage,
  AdminSetGrantsInput,
  AdminSubscribers,
} from "../contract/kits/adminSchemas";
import type { FilterValue } from "../contract/kits/crudList";
import type { MutationCallOptions, QueryCallOptions } from "./callMethod";
import type { QueryHolding, QuerySnapshot } from "./live/holding";

/** A row as a metadata-driven admin screen handles it: its fields by name. */
export type AdminRow = Readonly<Record<string, unknown>> & { readonly id: string };

/** What a metadata-driven screen passes `adminList`: field names read from `adminMeta`. */
export interface AdminListRequest {
  /** The page, from 1. Default 1. */
  readonly page?: number;
  /** The rows per page: default 20, at most 100. */
  readonly pageSize?: number;
  /** Equality per field `adminMeta` marks `filterable`. */
  readonly filter?: Readonly<Record<string, FilterValue>>;
  /** One field `adminMeta` marks `sortable`; the kit's default order without it. */
  readonly sort?: { readonly field: string; readonly direction?: SortDirection };
}

/** The values an admin write sets, by field name. */
export type AdminWriteData = Readonly<Record<string, unknown>>;

/** A query of an admin's page. */
export interface LiveAdminQuery<Input, Output> {
  /**
   * Holds it with `input`, as `holdQuery` does. The kit's reads of rows ask
   * again each time they are held, also while something holds them already.
   */
  hold(input: Input, listener: (snapshot: QuerySnapshot<Output>) => void): QueryHolding<Output>;
  /** Calls it once. */
  call(input: Input, options?: QueryCallOptions): Promise<Output>;
}

/** A mutation of an admin's page. */
export interface LiveAdminMutation<Input, Output> {
  call(input: Input, options?: MutationCallOptions): Promise<Output>;
}

/**
 * The admin kit's methods of one service, as pages driven by `adminMeta` use
 * them without React: rows and inputs by field name, the same for every
 * service. `adminMeta` and `adminList` are always there; a method the
 * contract does not expose (`admin.contract({ expose })`) is absent.
 */
export interface LiveAdminScreen {
  readonly adminMeta: LiveAdminQuery<undefined, AdminServiceMeta>;
  readonly adminList: LiveAdminQuery<AdminListRequest | undefined, AdminPage<AdminRow>>;
  readonly adminGet?: LiveAdminQuery<{ readonly id: string }, AdminRow>;
  readonly adminCreate?: LiveAdminMutation<{ readonly data: AdminWriteData }, AdminRow>;
  readonly adminUpdate?: LiveAdminMutation<
    { readonly id: string; readonly data: AdminWriteData },
    AdminRow
  >;
  readonly adminDelete?: LiveAdminMutation<{ readonly id: string }, null>;
  readonly adminSubscribers?: LiveAdminQuery<{ readonly id: string }, AdminSubscribers>;
  readonly adminReemit?: LiveAdminMutation<{ readonly id: string }, AdminSubscribers>;
  /** Only with `admin.contract({ grants: true })`. */
  readonly adminSetGrants?: LiveAdminMutation<AdminSetGrantsInput, AdminRow>;
}

/** What `adminScreenOf` shows: a contract with the admin kit. */
export interface AdminScreenTarget<C extends AnyContract> {
  readonly contract: C & ([AdminMethodsOf<C>] extends [never] ? never : unknown);
}
