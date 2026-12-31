// The queries of a script's live store (RFC 0003 section 11.5): each one
// held once per contract method and input (`heldQuery.ts`), however many
// hold it (`holdQuery.ts`), and let go of a tick after the last does
// (`registry.ts`), its read in flight cancelled. What the connection's life
// does to them:
//
// - Another user's hello, or a session the server ended, takes their
//   answers away (`../cacheSession.ts`). That, new credentials awaiting
//   their hello, and `close()` end their reads in flight, and each is read
//   anew once queries may run.
// - A lost connection that is back asks for each again, after a random delay
//   of up to 2 s, so clients that lost it together don't ask in one burst.
// - A change of what the user may read (`../accessChanges.ts`) asks for the
//   queries whose answer it may change.
//
// A live store has its queries from the first `holdQuery` on (`queriesOf`),
// so an app that holds only rows carries none of this.
//
// React-free, and TanStack-free.

import { onAccessChange } from "../accessChanges";
import { copyOf, hashKey, methodKey } from "../keys";
import type { MethodTarget } from "../members";
import { queriesHelloIn } from "../queryRead";
import { openQuery, type HeldQuery } from "./heldQuery";
import { liveOverlaysOf, liveSessionOf, type LiveStore } from "./liveStore";
import { createRegistry, type Holding, type Registry } from "./registry";

/** The queries one live store holds. */
export interface QueryStore {
  /**
   * Holds query `target` with `input`, which is read if nobody holds it yet.
   * With `again`, one that is held already is read again too, unless a read
   * of it is in flight: its last answer may be old, and it watches nothing.
   */
  hold(target: MethodTarget, input: unknown, again?: boolean): Holding<HeldQuery>;
}

/** Follows `store`'s connection for the queries of `registry`. */
function follow(store: LiveStore, registry: Registry<HeldQuery>): void {
  const { connection } = store;
  liveSessionOf(store).onHello(({ switched }) => {
    for (const query of switched ? registry.settled() : []) {
      query.forget();
    }
  });
  connection.subscribe(() => {
    const state = connection.getState();
    if (state.status === "idle" || state.hello === null) {
      // Closed, or awaiting the hello of new credentials: what is on its way answers nobody.
      for (const query of registry.settled()) {
        query.suspend();
      }
    }
    for (const query of queriesHelloIn(state) === null ? [] : registry.settled()) {
      query.resume();
    }
  });
  connection.onReconnect(() => {
    for (const query of registry.settled()) {
      query.reconnected();
    }
  });
  onAccessChange(connection, ({ service, reconnected }) => {
    for (const query of registry.settled()) {
      if (reconnected) {
        query.reconnected();
      } else if (service === undefined || query.service === service) {
        query.ask();
      }
    }
  });
}

function createQueryStore(store: LiveStore): QueryStore {
  const { connection } = store;
  const { now } = liveOverlaysOf(store);
  const registry = createRegistry<HeldQuery>((query) => {
    query.close();
  });
  follow(store, registry);
  return Object.freeze({
    hold(target: MethodTarget, input: unknown, again = false): Holding<HeldQuery> {
      const key = hashKey(methodKey(target.service, target.method, input));
      const holding = registry.acquire(key, () =>
        // Each later question is for it, whatever the app does with its object meanwhile.
        openQuery({ connection, target, input: copyOf(input), key, now }),
      );
      if (again && !holding.isNew && !holding.entry.isReading()) {
        holding.entry.ask();
      }
      return holding;
    },
  });
}

const queryStores = new WeakMap<LiveStore, QueryStore>();

/** The queries `store` holds, made when the first one is. */
export function queriesOf(store: LiveStore): QueryStore {
  const made = queryStores.get(store) ?? createQueryStore(store);
  queryStores.set(store, made);
  return made;
}
