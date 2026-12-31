// Which services an admin may see (RFC 0003 section 12.4), for
// `useAdminServices` (`admin.ts`) and `holdAdminServices`
// (`live/holdAdminServices.ts`) alike: which `adminMeta` to ask, by the
// user's grants, and what is shown of the answers.
//
// Pure functions, React-free, and TanStack-free.

import { ACCESS_LEVELS, type AccessLevel } from "../contract/access";
import type { AnyContract } from "../contract/defineContract";
import type { ContractFacts } from "../contract/facts";
import type { ContractMap } from "../contract/infer";
import type { AdminMethodName, AdminMethodsOf, AdminServiceMeta } from "../contract/kits/admin";
import { adminKindOf } from "../contract/kits/marks";
import { QuickdrawError } from "../protocol/errors";
import { isAdminRefusal } from "./adminGrants";

/** The keys of the contracts in a map that have the admin kit. */
export type AdminContractKeysOf<Contracts extends ContractMap> = {
  [Key in keyof Contracts & string]: Contracts[Key] extends AnyContract
    ? [AdminMethodsOf<Contracts[Key]>] extends [never]
      ? never
      : Key
    : never;
}[keyof Contracts & string];

/** One service an admin screen can show. */
export interface AdminServiceInfo<Key extends string = string> {
  /** The service's key among the contracts: `qd[key].admin` holds its admin methods. */
  readonly key: Key;
  /** The service's name on the wire: `"taskService"`. */
  readonly serviceName: string;
  /** The service's name for people, as its `adminMeta` gives it: `"Tasks"`. */
  readonly displayName: string;
}

/** What is shown of an admin's services, by `holdAdminServices` and `useAdminServices` alike. */
export interface AdminServicesSnapshot<Key extends string = string> {
  /** The services whose `adminMeta` answered the user, in the order of the contracts. */
  readonly services: readonly AdminServiceInfo<Key>[];
  /** True while some service's `adminMeta` has not answered. */
  readonly isLoading: boolean;
  /**
   * Why some service's `adminMeta` failed, the first in the order of the
   * contracts: `TIMEOUT` or `INTERNAL` for example. `refresh()` asks again.
   * A service that refuses the user (`FORBIDDEN`, `UNAUTHENTICATED`) is left
   * out, and is no error.
   */
  readonly error: QuickdrawError | null;
}

/** Options of `holdAdminServices`, and of `useAdminServices`. */
export interface AdminServicesOptions {
  /**
   * The service-wide grant a service's `adminMeta` needs, as the server's
   * hello names the user's grants: a service whose grant is below it is
   * left out without a call. Default `"Admin"`, what the admin kit's
   * methods require unless `admin.handlers(contract, { access })` gives
   * another; `null` asks every service (an `adminMeta` open to others).
   */
  readonly requires?: AccessLevel | null;
}

/** What one `adminMeta` query shows. */
export interface AdminMetaState {
  readonly data: AdminServiceMeta | undefined;
  readonly error: unknown;
}

/** A service that may be asked. */
type Asked = Omit<AdminServiceInfo, "displayName">;

/** A method of the admin kit in a contract: its name there, and what the kit made it for. */
export interface AdminMethod {
  readonly name: string;
  readonly kind: AdminMethodName;
}

/** The admin kit's methods in `contract`. */
export function adminMethodsIn(contract: ContractFacts): AdminMethod[] {
  return Object.entries(contract.methods).flatMap(([name, definition]) => {
    const kind = adminKindOf(definition);
    return kind === undefined ? [] : [{ name, kind }];
  });
}

/** Throws a `TypeError`, naming `owner`, unless `byKind` has the methods that an admin screen of `service` reads. */
export function checkScreen(owner: string, service: string, byKind: object): void {
  const missing = ["adminMeta", "adminList"].filter((kind) => !Object.hasOwn(byKind, kind));
  if (missing.length > 0) {
    throw new TypeError(
      `${owner}: "${service}" exposes no ${missing.join(" or ")}, which an admin screen reads`,
    );
  }
}

/** True when `level` is at least `required`; no grant meets nothing. */
function meets(level: AccessLevel | undefined, required: AccessLevel): boolean {
  return level !== undefined && ACCESS_LEVELS.indexOf(level) >= ACCESS_LEVELS.indexOf(required);
}

const NOTHING_ASKED: readonly never[] = Object.freeze([]);

/** The queries the user's grants allow (`Admin` by default): none before the hello, every one without a requirement. */
export function allowed<Query extends Asked>(
  queries: readonly Query[],
  grants: Readonly<Record<string, AccessLevel>> | null,
  requires: AccessLevel | null = "Admin",
): readonly Query[] {
  if (grants === null) {
    return NOTHING_ASKED;
  }
  return requires === null
    ? queries
    : queries.filter((query) =>
        meets(
          Object.hasOwn(grants, query.serviceName) ? grants[query.serviceName] : undefined,
          requires,
        ),
      );
}

/** The first failure among `states` that is no refusal; a mock's stub may throw any value. */
function failureIn(states: readonly (AdminMetaState | undefined)[]): QuickdrawError | null {
  const error = states
    .map((state) => state?.error ?? null)
    .find((one) => one !== null && !isAdminRefusal(one));
  if (error === undefined || error instanceof QuickdrawError) {
    return error ?? null;
  }
  return new QuickdrawError("INTERNAL", error instanceof Error ? error.message : String(error));
}

/** What is shown of `queries`, whose `adminMeta` stand as `states` say; `known` once the hello named the user's grants. */
export function summarize(
  queries: readonly Asked[],
  states: readonly (AdminMetaState | undefined)[],
  known: boolean,
): AdminServicesSnapshot {
  const services = queries.flatMap(({ key, serviceName }, index) => {
    const meta = states[index]?.data;
    return meta === undefined ? [] : [{ key, serviceName, displayName: meta.displayName }];
  });
  // A query without a state yet (the render that adds it) has not answered either.
  const isLoading = queries.some((_query, index) => {
    const state = states[index];
    return state === undefined || (state.data === undefined && state.error === null);
  });
  return { services, isLoading: !known || isLoading, error: known ? failureIn(states) : null };
}
