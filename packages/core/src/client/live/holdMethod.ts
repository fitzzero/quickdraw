// A holding of a method's query, by what is known of the method (RFC 0003
// section 11.5): `holdQuery` (`holdQuery.ts`) finds that in a contract by the
// method's name, and an admin's screen (`../adminScreenOf.ts`) by what the
// admin kit made the method for.
//
// React-free, and TanStack-free.

import type { MethodTarget } from "../members";
import { seenSource } from "./entryHolding";
import { refreshingOf, type QueryHolding, type QuerySnapshot } from "./holding";
import type { LiveStore } from "./liveStore";
import { queriesOf } from "./queries";
import { UNREAD, shownQuery, type QueryEntry } from "./queryEntry";

/**
 * Holds query `method` with `input` in `store`, and calls `listener` with
 * what it shows as that changes. With `again`, it is read again when somebody
 * holds it already (`QueryStore.hold`).
 */
export function holdMethod<Output>(
  store: LiveStore,
  method: MethodTarget,
  input: unknown,
  listener: (snapshot: QuerySnapshot<Output>) => void,
  again = false,
): QueryHolding<Output> {
  const { entry: query, release } = queriesOf(store).hold(method, input, again);
  const source = seenSource<QueryEntry, QuerySnapshot<unknown>>(
    store,
    method.service,
    query,
    ({ entry = UNREAD, overlays }) => shownQuery(entry, method.output, overlays),
  );
  let released = false;
  const letGo = (): void => {
    released = true;
    release();
  };
  const held = refreshingOf(
    { ...source, letGo },
    query.refresh,
    listener as (snapshot: QuerySnapshot<unknown>) => void,
  );
  return Object.freeze({
    ...held,
    setData: (updater: unknown) => (released ? undefined : query.write(updater)),
  }) as QueryHolding<Output>;
}
