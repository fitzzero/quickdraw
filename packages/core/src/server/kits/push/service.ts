// `push.service(contract, options?)`: the push kit's server half, as a whole
// service:
//
//   export const pushService = qd.defineService(pushContract, push.service(pushContract));
//
// It has the methods that `push.contract` made, over the table in the app's own
// Prisma schema (`tables.ts`), and what sends (`start.ts`): a server that
// couldn't send doesn't start, and one that closes waits for the pushes that
// are on their way. `push.handlers` gives the methods alone, for a service that
// has more of them. What `push.service` starts has to stand beside them.
//
// A subscription belongs to a person's browser. So only principals of the kind
// "user" may have one, unless `kinds` says otherwise: no agent that acts for a
// person gets in, not even on the admin kit's methods, whose rows hold the keys
// of every browser.

import type { AnyContract } from "../../../contract/defineContract";
import { owner } from "../../access/policies/owner";
import { checkWhenDefined, type AnyService } from "../../service";
import { admin } from "../admin/handlers";
import { checkPushContract, checkPushOptions } from "./checks";
import { pushHandlers } from "./methods";
import { rememberPush, type PushFacts } from "./served";
import { pushStart } from "./start";
import type {
  PushContract,
  PushImplementations,
  PushServiceDefinition,
  PushServiceOptions,
} from "./types";

/** Why a service can't run the kit's handlers made for `contract`. */
function serviceProblem(service: AnyService, contract: AnyContract): string | undefined {
  if (service.contract !== contract) {
    return `its push kit methods were made for another contract; pass ${service.name}'s own contract to push.service`;
  }
  return service.model === undefined || service.onStart === undefined
    ? "the push kit's methods don't send on their own: spread push.service(contract) into the service, beside its methods"
    : undefined;
}

/** The definition of a push service. `owner` is the function that an app called, for what it's told. */
function define<C extends AnyContract>(
  contract: C,
  given: unknown,
  called: string,
): PushServiceDefinition<C, string, string> {
  const fail = (message: string): never => {
    throw new TypeError(`${called}: ${message}`);
  };
  const { names, hasAdmin } = checkPushContract(contract, fail);
  const options = checkPushOptions(given, fail);
  const { model, kinds = ["user"], hosts = [], testNotification, displayName } = options;
  const facts: PushFacts = {
    hasTransport: options.transport !== undefined,
    icon: options.icon,
    badge: options.badge,
  };
  const handlers = pushHandlers({ model, hosts, testNotification });
  const methods: Record<string, object> = {};
  for (const name of names) {
    const handler = handlers[name];
    checkWhenDefined(handler, (service) => serviceProblem(service, contract));
    rememberPush(handler, facts);
    methods[name] = Object.freeze({ access: "authenticated", handler });
  }
  const onStart = pushStart(contract, options);
  rememberPush(onStart, facts);
  return Object.freeze({
    model,
    access: owner("userId"),
    kinds,
    onStart,
    methods: Object.freeze({
      ...methods,
      ...(hasAdmin
        ? admin.handlers(contract as never, { displayName: displayName ?? "Push Subscriptions" })
        : {}),
    }) as unknown as PushImplementations<C>,
  });
}

/**
 * The whole service of a contract with the methods of `push.contract`, as
 * `qd.defineService` takes it. Its table, `PushSubscription`, is in the app's
 * own Prisma schema. It sends with the optional peer `web-push` and the server's
 * keys (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`), or with a
 * `transport` of the app's own.
 *
 * @example
 * export const pushService = qd.defineService(pushContract, push.service(pushContract));
 */
export function pushService<
  C extends AnyContract,
  const Model extends string = "pushSubscription",
  const Kind extends string = "user",
>(
  contract: C & NoInfer<PushContract<C>>,
  options?: PushServiceOptions<Model, Kind>,
  // Without `NoInfer`, TypeScript would take both from what `defineService` admits, which is any name
): PushServiceDefinition<C, NoInfer<Model>, NoInfer<Kind>> {
  return define<C>(contract, options, "push.service") as unknown as PushServiceDefinition<
    C,
    NoInfer<Model>,
    NoInfer<Kind>
  >;
}

/**
 * The methods of {@link pushService} alone, for a service that has more of them.
 * Give both the same options.
 *
 * @example
 * export const pushService = qd.defineService(pushContract, {
 *   ...push.service(pushContract),
 *   methods: { ...push.handlers(pushContract), mute: { access: "authenticated", handler: mute } },
 * });
 */
export function pushMethods<C extends AnyContract>(
  contract: C & NoInfer<PushContract<C>>,
  options?: PushServiceOptions<string, string>,
): PushImplementations<C> {
  return define<C>(contract, options, "push.handlers").methods;
}
