// `adminSetGrants` (RFC 0003 section 12.4): single rights of a user, where
// `adminUpdate` replaces the whole set. An admin's page that sends the set can
// bring back a right that another admin took away since the page read it (a
// save that waited for a lost connection, two saves at once). Here the caller
// names only what changes, and the server reads the stored rights, changes
// those and writes them back in one SERIALIZABLE transaction
// (`../transactions.ts`), as the sharing kit changes an access list. When
// another write was in the way it begins again, up to three tries, and reads
// the row again each time: the hooks may run again too.
//
// It writes the grants field also when `editable` leaves that out: an app can
// keep `adminUpdate` from replacing the set and still change rights here. Only
// a caller whose own service-wide grant is `Admin` may, whatever form the
// method runs under. The hooks hear an `adminUpdate`, so an app's log of grant
// changes misses none.

import { isAccessLevel, type AccessLevel } from "../../../contract/access";
import type { AdminSetGrantsQuery } from "../../../contract/kits/adminSchemas";
import { QuickdrawError } from "../../../protocol/errors";
import { isPlainObject } from "../columns";
import type { KitHandler, KitHandlerArgs } from "../crud/runtime";
import { inKitTransaction } from "../transactions";
import { committed, prepareCall, storedRow } from "./rows";
import {
  adminCall,
  checkSeen,
  grantsColumnOf,
  rowOut,
  rowWhole,
  tableOf,
  type AdminCall,
} from "./runtime";
import type { AdminContext, AdminPrepare, AdminWrite } from "./types";
import { prepareWrite, runOnWrite, writeRefusal } from "./writes";

/** The field the user's rights are in: the server's grants column, else the entity's own. */
function grantsFieldOf(call: AdminCall): string {
  const { grants } = call.fields;
  const column = grantsColumnOf(call.runtime);
  const field = column !== undefined && grants.has(column) ? column : [...grants][0];
  if (field === undefined) {
    throw new QuickdrawError("INTERNAL", `${call.runtime.service.name} has no grants field`);
  }
  return field;
}

/**
 * The stored rights with `changes` made. A right for a service this server
 * doesn't have stays; an entry that holds no level is dropped, so it never
 * stands in the way of a change.
 */
function changedGrants(
  stored: unknown,
  changes: AdminSetGrantsQuery["changes"],
): Record<string, AccessLevel> {
  const kept = isPlainObject(stored) ? Object.entries(stored) : [];
  return Object.fromEntries(
    [...new Map<string, unknown>([...kept, ...Object.entries(changes)])].filter(
      (entry): entry is [string, AccessLevel] => isAccessLevel(entry[1]),
    ),
  );
}

/** The `adminSetGrants` handler. */
export function adminSetGrantsHandler(context: AdminContext): KitHandler {
  const handler = async (args: KitHandlerArgs): Promise<unknown> => {
    const call = adminCall(args.ctx, args.db, context.fieldsFor);
    const { id, changes } = args.input as AdminSetGrantsQuery;
    const field = grantsFieldOf(call);
    // Above every caller but a service-wide Admin (`adminCall`).
    checkSeen(call, [field]);
    const ctx = args.ctx as Parameters<AdminPrepare>[1];
    const { select } = call.projection;
    let heard: AdminWrite | undefined;
    const reply = await inKitTransaction(
      args.db,
      async (tx) => {
        const table = tableOf(tx, call.model);
        const first = await storedRow(call, table, id);
        const before = rowWhole(call, first);
        const data = { [field]: changedGrants(Reflect.get(first, field), changes) };
        const write = prepareCall({ method: "adminUpdate", id, data }, before);
        const values = await prepareWrite(call, context, write, ctx, tx);
        const after = await table
          .update({ where: { id }, data: values, select })
          .catch((error: unknown) => {
            throw writeRefusal(error);
          });
        heard = { method: "adminUpdate", id, before, after: rowWhole(call, after) };
        await runOnWrite(context, heard, ctx, tx);
        return rowOut(call, after);
      },
      {
        owner: "The admin kit's grant changes",
        conflict: "Those grants changed while this edit ran; try again",
        signal: args.ctx.signal,
        ...context.transaction,
      },
    );
    if (heard !== undefined) {
      committed(context, args, heard);
    }
    return reply;
  };
  return handler as KitHandler;
}
