// `holdAdminServices(store, contracts, listener)` (RFC 0003 sections 11.5
// and 12.4): the services an admin may see, by the names people know, without
// React. What `useAdminServices` is to a typed client, by the same rules
// (`../adminServices.ts`): it asks the `adminMeta` of each service that the
// user's grants allow, once the server's hello named them, and none again
// that refused the user until that grant changes (`../adminGrants.ts`).
//
// Each `adminMeta` is a query of the live store (`queries.ts`), the same one
// that a screen holds. The store asks its queries again after a lost
// connection and on new grants, so a refused one is let go of; and so is one
// that the grants rule out, before the store asks for it.
//
// React-free, and TanStack-free.

import type { ContractFacts } from "../../contract/facts";
import type { ContractMap } from "../../contract/infer";
import { grantOn, rememberAnswer, standingRefusal } from "../adminGrants";
import {
  adminMethodsIn,
  allowed,
  summarize,
  type AdminContractKeysOf,
  type AdminMetaState,
  type AdminServicesOptions,
  type AdminServicesSnapshot,
} from "../adminServices";
import { targetOf } from "../callMethod";
import type { MethodTarget } from "../members";
import { refreshingOf, type Holding, type Refreshable } from "./holding";
import type { LiveStore } from "./liveStore";
import { queriesOf } from "./queries";
import { unlessSame } from "./same";

/** The services an admin may see, as a script holds them. */
export interface AdminServicesHolding<Key extends string = string>
  extends Holding<AdminServicesSnapshot<Key>>, Refreshable {
  /**
   * Asks the `adminMeta` of each service again that the user's grants allow,
   * after an `error` for example. One that refused the user is not asked
   * until their grant on it changes. Resolves once each is answered, or none
   * will be. It never rejects: the snapshot says how that went.
   */
  refresh(): Promise<void>;
}

/** The `adminMeta` of one contract. */
interface MetaQuery {
  readonly key: string;
  readonly serviceName: string;
  readonly target: MethodTarget;
}

function metaQueriesOf(contracts: ContractMap): MetaQuery[] {
  return Object.entries(contracts).flatMap(([key, contract]: [string, ContractFacts]) => {
    const meta = adminMethodsIn(contract).find(({ kind }) => kind === "adminMeta");
    return meta === undefined
      ? []
      : [
          {
            key,
            serviceName: contract.name,
            target: targetOf("holdAdminServices", contract, meta.name),
          },
        ];
  });
}

/** An `adminMeta` that is held. */
interface HeldMeta {
  state(): AdminMetaState;
  refresh(): Promise<void>;
  letGo(): void;
}

/** Holds `adminMeta` of `service` in `store`. `changed` hears of each answer, and whether that is a refusal that stands. */
function holdMeta(
  store: LiveStore,
  { serviceName, target }: MetaQuery,
  changed: (isRefused: boolean) => void,
): HeldMeta {
  const { connection } = store;
  const { entry: query, release } = queriesOf(store).hold(target, undefined);
  let grant = grantOn(connection, serviceName);
  const stop = query.listen(() => {
    const { answered, error } = query.get();
    if (query.isReading()) {
      // What this question is asked under.
      grant = grantOn(connection, serviceName);
    } else if (answered || error !== null) {
      rememberAnswer(store, serviceName, grant, error);
    }
    changed(standingRefusal(store, connection, serviceName) !== undefined);
  });
  return {
    state: () => query.get() as AdminMetaState,
    refresh: () => query.refresh(),
    letGo() {
      stop();
      release();
    },
  };
}

/**
 * Holds the services of `contracts` that an admin's pages can show: those
 * whose contract has the admin kit's `adminMeta`, once their `adminMeta`
 * answers the user, with the display name it gives. Calls `listener` with
 * them as they change. It asks only the services the user's grants allow
 * (`requires`, `Admin` by default), and one that refused the user again only
 * when the user's grant on it changes. When an `adminMeta` fails otherwise,
 * the snapshot has its `error`, and `refresh()` asks again.
 *
 * @example
 * const admin = holdAdminServices(live, { task, project }, ({ services, isLoading }) => {
 *   drawMenu(services.map(({ key, displayName }) => ({ href: `/admin/${key}`, text: displayName })));
 * });
 */
export function holdAdminServices<const Contracts extends ContractMap>(
  store: LiveStore,
  contracts: Contracts,
  listener: (snapshot: AdminServicesSnapshot<AdminContractKeysOf<Contracts>>) => void,
  options: AdminServicesOptions = {},
): AdminServicesHolding<AdminContractKeysOf<Contracts>> {
  const { connection } = store;
  const queries = metaQueriesOf(contracts);
  const asked = (): readonly MetaQuery[] =>
    allowed(queries, connection.getState().serviceAccess, options.requires);
  const held = new Map<string, HeldMeta>();
  let released = false;
  let tell = (): void => undefined;
  const drop = (key: string): void => {
    held.get(key)?.letGo();
    held.delete(key);
  };
  const isHeldBack = ({ key, serviceName }: MetaQuery): boolean =>
    held.has(key) || standingRefusal(store, connection, serviceName) !== undefined;
  const hold = (query: MetaQuery): void => {
    const { key } = query;
    const meta = holdMeta(store, query, (isRefused) => {
      if (isRefused) {
        drop(key);
      }
      tell();
    });
    held.set(key, meta);
  };
  /** Holds what may be asked and is not held yet. */
  const take = (): void => {
    if (!released) {
      asked()
        .filter((query) => !isHeldBack(query))
        .forEach(hold);
      tell();
    }
  };
  take();
  const stopConnection = connection.subscribe(() => {
    const keys = new Set(asked().map(({ key }) => key));
    for (const key of [...held.keys()].filter((one) => !keys.has(one))) {
      drop(key);
    }
    // After the store has asked its queries for the same news: one held by then would be asked twice.
    queueMicrotask(take);
  });

  let shown: AdminServicesSnapshot | undefined;
  return refreshingOf<AdminServicesSnapshot>(
    {
      connection,
      read() {
        const now = asked();
        const states = now.map(({ key, serviceName }) => {
          const refusal = standingRefusal(store, connection, serviceName);
          return refusal === undefined
            ? held.get(key)?.state()
            : { data: undefined, error: refusal.error };
        });
        shown = unlessSame(
          shown,
          summarize(now, states, connection.getState().serviceAccess !== null),
        );
        return shown;
      },
      listen(changed) {
        tell = changed;
        return stopConnection;
      },
      letGo() {
        released = true;
        [...held.keys()].forEach(drop);
      },
    },
    async () => {
      take();
      await Promise.all([...held.values()].map((meta) => meta.refresh()));
    },
    listener as (snapshot: AdminServicesSnapshot) => void,
  ) as AdminServicesHolding<AdminContractKeysOf<Contracts>>;
}
