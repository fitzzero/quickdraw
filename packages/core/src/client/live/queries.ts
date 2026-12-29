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
import { hashKey, methodKey } from "../keys";
import type { MethodTarget } from "../members";
import { RECONNECT_JITTER_MS, stopTimers, type Timer } from "../pacing";
import { queriesHelloIn } from "../queryRead";
import { openQuery, type HeldQuery } from "./heldQuery";
import { liveOverlaysOf, liveSessionOf, type LiveStore } from "./liveStore";
import { createRegistry, type Holding, type Registry } from "./registry";

/** The queries one live store holds. */
export interface QueryStore {
  /** Holds query `target` with `input`, which is read if nobody holds it yet. */
  hold(target: MethodTarget, input: unknown): Holding<HeldQuery>;
}

/** Follows `store`'s connection for the queries of `registry`. */
function follow(store: LiveStore, registry: Registry<HeldQuery>): void {
  const { connection } = store;
  /** The delays of the reads after a reconnect. */
  const delayed = new Set<Timer>();
  liveSessionOf(store).onHello(({ switched }) => {
    for (const query of switched ? registry.settled() : []) {
      query.forget();
    }
  });
  connection.subscribe(() => {
    const state = connection.getState();
    const closed = state.status === "idle";
    if (closed || state.hello === null) {
      // Closed, or awaiting the hello of new credentials: what is on its way answers nobody.
      stopTimers(delayed);
      for (const query of registry.settled()) {
        if (closed) {
          query.stop();
        } else {
          query.suspend();
        }
      }
    }
    for (const query of queriesHelloIn(state) === null ? [] : registry.settled()) {
      query.resume();
    }
  });
  connection.onReconnect(() => {
    for (const query of registry.settled()) {
      query.reconnected(RECONNECT_JITTER_MS, delayed);
    }
  });
  onAccessChange(connection, (service) => {
    for (const query of registry.settled()) {
      if (service === undefined || query.service === service) {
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
    hold(target: MethodTarget, input: unknown): Holding<HeldQuery> {
      const key = hashKey(methodKey(target.service, target.method, input));
      return registry.acquire(key, () => openQuery({ connection, target, input, key, now }));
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
