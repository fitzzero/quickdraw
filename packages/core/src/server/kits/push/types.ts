// The types of `push.service` and `push.handlers`. Which methods there are comes
// from the contract, and what the table has to have from `tables.ts`: an app
// whose database client lacks a column doesn't compile, where it gives the
// service to `qd.defineService`.

import type { AnyContract } from "../../../contract/defineContract";
import type { MethodName, OutputOf, ParsedInputOf } from "../../../contract/infer";
import type { PushMethodName, PushSubscribe, PushUnsubscribe } from "../../../contract/kits/push";
import type { AccessPolicy } from "../../access/policy";
import type { BaseContext, RunContext, ServiceStop } from "../../context";
import type { MaybePromise, Principal } from "../../types";
import type { AdminImplementations } from "../admin/types";
import type { PushMessage } from "./send";
import type { PushDatabase } from "./tables";
import type { PushTransport } from "./transport";

/** The notification that `sendTestPush` sends: what's left out is the kit's own. */
export type TestNotification = Partial<Omit<PushMessage, "to" | "evenWhenOpen">>;

/** The options of `push.service(contract, options)` and of `push.handlers`. */
export interface PushServiceOptions<
  Model extends string = "pushSubscription",
  Kind extends string = "user",
> {
  /** The model of the table, as the database client names it. Default `"pushSubscription"`. */
  readonly model?: Model;
  /**
   * The kinds of principal that may have notifications. Default `["user"]`:
   * an agent that acts for a person never gets in, whatever it may do
   * elsewhere. Whoever signs in with quickdraw's own sign-in is a `"user"`.
   */
  readonly kinds?: readonly Kind[];
  /**
   * What sends, in the place of `web-push` with the server's VAPID keys: a
   * test that looks at what would have been sent, or another way to reach a
   * browser. Nobody asks for the keys then.
   *
   * @example
   * const sent: string[] = [];
   * push.service(pushContract, { transport: async (_browser, payload) => sent.push(payload) });
   */
  readonly transport?: PushTransport;
  /**
   * Hosts of push services beside {@link PUSH_SERVICE_HOSTS}, for a browser
   * that the kit doesn't know: `["push.example.com", "*.example.org"]`. The
   * server posts to them, so name only those you trust.
   */
  readonly hosts?: readonly string[];
  /**
   * Whether somebody has the app open, and so needs no notification. Default:
   * whether any page or client of theirs is connected, on any node
   * (`ctx.presence.isOnline`).
   */
  readonly isUserOnline?: (userId: string) => MaybePromise<boolean>;
  /** Whether those who have the app open get notifications too, unless a message says otherwise. Default `false`. */
  readonly evenWhenOpen?: boolean;
  /**
   * The picture beside a notification's text, from the root of the web app, or
   * `null` for none. Default `"/web-app-manifest-192x192.png"`.
   */
  readonly icon?: string | null;
  /** The small sign of Android's status bar, in the same way. Default `"/favicon-96x96.png"`. */
  readonly badge?: string | null;
  /**
   * After how many characters a title and a text are cut. Default 140: a phone
   * shows no more. A push service takes some 4,000 bytes in all.
   */
  readonly maxBodyLength?: number;
  /** What `sendTestPush` sends. */
  readonly testNotification?: TestNotification;
  /** The service's name on an admin screen. Default `"Push Subscriptions"`. */
  readonly displayName?: string;
}

/** The methods of `C` that `push.contract` made. */
export type PushMethodsOf<C extends AnyContract> = Extract<MethodName<C>, PushMethodName>;

/** What the handlers of the kit are called with. */
export interface PushHandlerArgs<Input = unknown> {
  readonly input: Input;
  readonly ctx: Pick<BaseContext<Principal>, "principal" | "log">;
  /** The app's database client, which has the kit's table. */
  readonly db: unknown;
}

/** One implementation for each method of the kit, and of the admin kit's that came with it. */
export type PushImplementations<C extends AnyContract> = {
  readonly [M in PushMethodsOf<C>]: {
    readonly access: "authenticated";
    readonly handler: (args: PushHandlerArgs<ParsedInputOf<C, M>>) => Promise<OutputOf<C, M>>;
  };
} & AdminImplementations<C, Record<never, never>>;

/** What `push.service` returns: the second argument of `qd.defineService`. */
export interface PushServiceDefinition<
  C extends AnyContract,
  Model extends string,
  Kind extends string,
> {
  readonly model: Model;
  /** A person has all rights on their own browsers, and nobody else has any. */
  readonly access: AccessPolicy<"userId", never>;
  readonly kinds: readonly Kind[];
  readonly onStart: (start: {
    readonly db: PushDatabase<C, Model>;
    readonly ctx: RunContext;
  }) => Promise<ServiceStop>;
  readonly methods: PushImplementations<C>;
}

/** `push.service`'s contract: one with the methods of `push.contract`, or a message. */
export type PushContract<C extends AnyContract> = C["methods"] extends {
  readonly subscribePush: PushSubscribe;
  readonly unsubscribePush: PushUnsubscribe;
}
  ? C
  : `push.service: ${C["name"]} has no methods of push.contract. Spread ...push.contract() into its methods`;
