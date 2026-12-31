// `adminScreenOf(store, { contract })` (RFC 0003 sections 11.5 and 12.4):
// the admin kit's methods of one contract, for an admin's pages without
// React. What `adminOf` (`adminScreen.ts`) is to a typed client: one shape for
// every service, typed by field name, for a page that reads the fields from
// `adminMeta` at run time (`adminScreenTypes.ts`).
//
// The kit's reads of rows are not live. So a page that holds one anew has it
// read again, as a hook does whenever its screen mounts, and shows what a
// write returned with `setData`.
//
// React-free, and TanStack-free.

import type { AnyContract } from "../contract/defineContract";
import type { ContractFacts } from "../contract/facts";
import type { AdminScreenTarget, LiveAdminScreen } from "./adminScreenTypes";
import { adminMethodsIn, checkScreen, type AdminMethod } from "./adminServices";
import { callData } from "./call";
import { targetOf, type QueryCallOptions } from "./callMethod";
import type { QuerySnapshot } from "./live/holding";
import { holdMethod } from "./live/holdMethod";
import { liveCacheOf, type LiveStore } from "./live/liveStore";
import { readsAdminRows } from "./members";

/** The member of `contract`'s method `name`, which the kit made for `kind`. */
function memberOf(store: LiveStore, contract: ContractFacts, { name, kind }: AdminMethod): object {
  const target = targetOf("adminScreenOf", contract, name);
  const call = async (input: unknown, options?: QueryCallOptions): Promise<unknown> =>
    await callData(store.connection, {
      service: target.service,
      method: name,
      kind: target.kind,
      input,
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
    });
  if (target.kind === "mutation") {
    return Object.freeze({ call });
  }
  return Object.freeze({
    call,
    hold: (input: unknown, listener: (snapshot: QuerySnapshot<unknown>) => void) =>
      holdMethod(store, target, input, listener, readsAdminRows(kind)),
  });
}

/**
 * The admin kit's methods of `target.contract`, over `store`, as one shape
 * for every service: keyed by what the kit made them for and typed by field
 * name, for a page that reads the fields from `adminMeta` at run time. Throws
 * a `TypeError` for a contract that exposes no `adminMeta` or `adminList`.
 *
 * @example
 * const admin = adminScreenOf(live, { contract: contracts[key] }); // key, from holdAdminServices
 * const rows = admin.adminList.hold({ page, sort: { field: "createdAt", direction: "desc" } }, ({ data }) => draw(data));
 * const row = await admin.adminUpdate?.call({ id, data });
 * rows.refresh();
 */
export function adminScreenOf<C extends AnyContract>(
  store: LiveStore,
  target: AdminScreenTarget<C>,
): LiveAdminScreen {
  // Throws for a page's live data, which holds no queries.
  liveCacheOf(store);
  const contract: ContractFacts = target.contract;
  const screen = Object.freeze(
    Object.fromEntries(
      adminMethodsIn(contract).map((method) => [method.kind, memberOf(store, contract, method)]),
    ),
  );
  checkScreen("adminScreenOf", contract.name, screen);
  return screen as unknown as LiveAdminScreen;
}
