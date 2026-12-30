// `defineService(contract, definition)` (RFC 0003 section 3): a declarative
// object, no classes. It replaces 4.1's `defineMethod(name, level, handler,
// { schema, resolveEntryId })` (4.1 `src/server/BaseService.ts:841-869`)
// and `verifyAllMethods`. The type of `methods` is the deliverable as much as
// the run-time check:
//
// - its keys must be exactly the contract's method names;
// - each handler receives `{ input, ctx, db }` with the parsed input
//   (`ParsedInputOf`), and returns the method's output: its schema's type,
//   or for a projection output the database row the framework projects
//   (`HandlerOutputOf`: `Date` values allowed, extra columns allowed, and
//   what the projection's `map` takes when it has one), wrapped by
//   `nullable` and `listOf`;
// - `access` is required, and its form decides `ctx.principal`: nullable
//   under `"public"` only;
// - `share`, `ttlMs` and `version` exist for queries only, `ttlMs` needs
//   `share`, and a method with `custom` access cannot `share: "all"`; at run
//   time neither can a kit method whose result depends on who asks, and in
//   development an app's `"all"` handler that reads `ctx.principal`,
//   `ctx.services`, `ctx.mcp` or `ctx.access` warns `shared-principal`: a
//   result shared across principals depends on the input only;
// - `kinds`, on a method and on the service, names kinds of the app's
//   principal (`PrincipalKindOf`); that each narrows the list above it, and
//   that a `"public"` method declares none, is checked at run time;
// - `claims`, on a method, is a synchronous check of the app principal's
//   `claims` and the parsed input that returns a boolean; that a `"public"`
//   method declares none is checked at run time.
//
// Each method's access form is inferred into the type parameter `A`, one
// member per method, and checked by that method's `access` (`AccessValue`)
// rather than by `A`'s constraint, so a form TypeScript cannot infer (one
// holding an unannotated `id` function) leaves the other methods' forms, and
// their principals, as they are. The `NoInfer` forms beside `A[M]` keep the
// `custom(fn)` callback typed while TypeScript infers `A`: a contextual type
// made only of `A[M]` would type its parameters as `unknown`.
//
// `model` and `access` (RFC 0003 sections 3 and 4.2) are inferred too, into
// `Model` and `Policy`. The policy's column names are checked against the
// model's columns in the app's database client, and they decide which
// row-level forms the methods may use: `entry` needs a policy, `scope` a
// model. `project` is inferred into `Proj`, so a projection's `map` types
// the handlers that return it.

import type { AnyContract } from "../contract/defineContract";
import type { KindOf, MethodName, ParsedInputOf } from "../contract/infer";
import type { Version } from "../protocol/envelope";
import type { ModelColumn, ModelName, PolicyFor } from "./access/policy";
import type { AccessFor, CustomAccess, PublicAccess, RowForms, WatchAccess } from "./access/types";
import type { DisconnectUserHandler, HandlerArgs, HandlerContext, ServiceStart } from "./context";
import type {
  ChannelOptions,
  ChannelsRequired,
  HostLeaveHandler,
  RoomLeaveHandler,
  StreamOptions,
} from "./realtime/types";
import type { Service, ShareMode } from "./service";
import type {
  AffectsOption,
  CollectionOptions,
  CollectionsRequired,
  HandlerOutputOf,
  ProjectCheck,
} from "./serviceTypes";
import type { DbOf, MaybePromise, PrincipalKindOf, PrincipalOf, QuickdrawTypes } from "./types";

type Empty = Record<never, never>;

/** The principal a method's handler sees: `null` is possible under `"public"` access only. */
export type PrincipalFor<T extends QuickdrawTypes, Access> = Access extends PublicAccess
  ? PrincipalOf<T> | null
  : PrincipalOf<T>;

/**
 * The access forms method `M` may declare, `Rows` limiting the row-level
 * ones to what its service declares. `custom` checks receive an
 * authenticated `ctx`.
 */
export type MethodAccess<
  T extends QuickdrawTypes,
  C extends AnyContract,
  M extends MethodName<C>,
  Rows extends RowForms = "all",
> = AccessFor<ParsedInputOf<C, M>, HandlerContext<T>, Rows>;

/** One access form per contract method. */
export type AccessMap<
  T extends QuickdrawTypes,
  C extends AnyContract,
  Rows extends RowForms = "all",
> = {
  readonly [M in MethodName<C>]: MethodAccess<T, C, M, Rows>;
};

/**
 * The constraint of `defineService`'s inferred `A`: one entry per contract
 * method, of any type. TypeScript infers no form for a method whose `access`
 * holds an unannotated function (`id: (input) => input.projectId`), and
 * leaves it `unknown`; with `AccessMap` as the constraint, that one entry
 * would fail it, every method's form would fall back to the whole union,
 * and every handler's `ctx.principal` would be nullable. Each form is
 * checked by its method's `access` instead (`AccessValue`).
 */
type MethodKeys<C extends AnyContract> = { readonly [M in MethodName<C>]: unknown };

/**
 * `NoInfer` on each member of a union. TypeScript does not relate an object
 * literal to `X | NoInfer<A | B>` member by member: `{ service, entry }`
 * failed against it.
 */
type NoInferEach<U> = U extends unknown ? NoInfer<U> : never;

/**
 * What a method's `access` accepts, given `A`, the form inferred from it
 * (or, for an implementation written on its own, the form it is typed for:
 * `"authenticated"` for a handler that needs a principal): `A` itself when
 * it is one of `Forms`, then any of `Forms`, but not `"public"` unless `A`
 * may be `"public"`, since only then is the handler's principal nullable.
 * An `A` that is not one of `Forms`, or that TypeScript could not infer, is
 * replaced by `Forms`, so the value is still checked. The `NoInfer` keeps
 * the forms from absorbing the inference of `A` while still typing a
 * `custom(fn)` callback and an `id` function.
 */
type AccessValue<A, Forms> =
  | (unknown extends A ? Forms : A extends Forms ? A : Forms)
  | NoInferEach<PublicAccess extends A ? Forms : Exclude<Forms, PublicAccess>>;

/** The row-level forms a service may use: `entry` needs an access policy, `scope` a model. */
export type RowFormsOf<Model, Policy> = [Model] extends [undefined]
  ? "none"
  : [Policy] extends [undefined]
    ? "scope"
    : "all";

/**
 * A query's `share` and `ttlMs`: `ttlMs` only with `share`, since a result
 * that is not shared is never kept.
 */
type ShareOptions<A> =
  | {
      /**
       * Run identical concurrent calls once: `"caller"` per principal, `"all"`
       * across principals. Every caller is authorized before it joins; the
       * handler runs with the first caller's `ctx`, and every caller gets its
       * result, so a `"all"` result must depend on the input only: its
       * handler reads nothing of the caller (in development, reading
       * `ctx.principal`, `ctx.services`, `ctx.mcp` or `ctx.access` warns
       * `[quickdraw:shared-principal]`, and a strict test app fails the
       * call). `"all"` is not allowed with `custom` access, nor on the kit
       * methods whose result depends on who asks (the read/write kit's
       * `list` and `getMany`, `search`, the sharing kit's `listShares` and
       * `listMembers`, the admin kit's `adminList` and `adminGet`).
       */
      readonly share: A extends CustomAccess<never, never> ? "caller" : ShareMode;
      /** Reuse a successful result for this long after its run, in milliseconds. */
      readonly ttlMs?: number;
    }
  | { readonly share?: undefined; readonly ttlMs?: undefined };

type QueryOptions<
  T extends QuickdrawTypes,
  C extends AnyContract,
  M extends MethodName<C>,
  A,
> = ShareOptions<A> & {
  /**
   * The current version of this query's result for `input`. A caller that
   * already holds it gets "not modified" instead of a fresh run, so it has to
   * change with everything the result depends on: the caller's level on the
   * row too, when the output has fields for some levels only.
   */
  readonly version?: (
    input: ParsedInputOf<C, M>,
    ctx: HandlerContext<T, PrincipalFor<T, A>>,
  ) => MaybePromise<Version>;
};

interface MutationOptions {
  readonly share?: never;
  readonly ttlMs?: never;
  readonly version?: never;
}

/**
 * One method's implementation inside `defineService`'s `methods`. `A` is its
 * access form. For a method written in a module of its own, it says which
 * principal the handler gets: `satisfies MethodImplementation<Types, typeof
 * task, "rename", "authenticated">` takes any form but `"public"`, and the
 * principal is never null; with `"public"` it takes any form, and the
 * principal may be null.
 */
export type MethodImplementation<
  T extends QuickdrawTypes,
  C extends AnyContract,
  M extends MethodName<C>,
  A,
  Rows extends RowForms = "all",
  Proj = Empty,
> = {
  /** Who may call: `"public"`, `"authenticated"`, `{ service }`, `{ entry }`, `{ scope, of, id }` or `custom(fn)`. */
  readonly access: AccessValue<A, MethodAccess<T, C, M, Rows>>;
  /**
   * The kinds of principal that may call this method (RFC 0003 section
   * 4.1), within its service's `kinds` (or the app's): `kinds: ["user"]`
   * keeps an agent's token out of a method that mints tokens. A principal
   * of another kind, or without a `kind`, gets `FORBIDDEN` before `access`
   * is asked, whatever its grants; an anonymous caller is left to `access`.
   * Not on a `"public"` method, which a caller of any kind could call
   * signed out. Leave it out for the service's list.
   */
  readonly kinds?: readonly PrincipalKindOf<T>[];
  /**
   * A requirement on the caller's verified claims (`principal.claims`, a
   * token's `scope`), beside `access`: the call passes only when it returns
   * `true`. It adds to the form, so `{ entry: "Moderate" }` with `claims`
   * needs Moderate on the row and the claims. It runs right after `kinds`,
   * outside the access engine, so no grant passes it, a service-wide
   * `Admin` grant included. Without a principal the call is
   * `UNAUTHENTICATED`; when it returns anything but `true`, `FORBIDDEN`. It
   * is synchronous, and a `"public"` method takes none. Never write a check
   * on claims as `custom`: that form replaces the row check, and an Admin
   * grant skips it.
   *
   * @example
   * claims: (claims) => claims?.scope === "triage",
   */
  readonly claims?: (claims: PrincipalOf<T>["claims"], input: ParsedInputOf<C, M>) => boolean;
  /**
   * Runs the method. For a projection output it returns the database row
   * (or rows, or `null`), which the framework projects: only the
   * projection's keys are sent, dates as ISO strings.
   */
  readonly handler: (
    args: HandlerArgs<T, ParsedInputOf<C, M>, PrincipalFor<T, A>>,
  ) => MaybePromise<HandlerOutputOf<C, M, Proj>>;
  /** This method's time limit in milliseconds, instead of the dispatcher's `callTimeoutMs`. */
  readonly timeoutMs?: number;
  /**
   * How long this method may take before the log warns of a call, in
   * milliseconds, instead of the server's `slowMs` (1 second): for a method
   * that waits on purpose (a long poll, `slowMs: 55_000`), whose calls below
   * it log at `debug`. A call that takes longer still warns. It changes only
   * that line: `onCall`, the statistics and traces report every call as
   * before, the live updates of its writes keep the server's `slowMs`, and a
   * handler that blocks the event loop is `stallWatchdog`'s to warn of.
   */
  readonly slowMs?: number;
  /**
   * Says the access form is this method's whole check on purpose. On a
   * service with an access policy, `defineService` refuses a method whose
   * input has `id` while its access checks some other row or none:
   * `"public"`, `"authenticated"`, `{ service: L }` below `Admin`,
   * `custom(fn)`, `{ scope, of, id }`, or `{ entry, id }` naming another
   * key. Any caller the form admits could then reach any row by its id:
   * give it `{ entry: L }` so the policy decides (with `claims` beside it
   * for a check on the caller's claims), or `rowless: true` when every such
   * caller may reach any row (public profiles, lookups by an id that tells
   * nothing), or when `id` names a row the method creates (an id the client
   * made).
   */
  readonly rowless?: true;
} & (KindOf<C, M> extends "query" ? QueryOptions<T, C, M, A> : MutationOptions);

type NotAMethod<
  C extends AnyContract,
  M,
> = `defineService: "${M & string}" is not a method of ${C["name"]}`;

/** The columns of the service's model, when it declares one. */
type ColumnOf<T extends QuickdrawTypes, Model> = Model extends string
  ? ModelColumn<DbOf<T>, Model>
  : never;

/** The second argument of `qd.defineService`. */
export interface ServiceDefinition<
  T extends QuickdrawTypes,
  C extends AnyContract,
  A,
  Model = undefined,
  Policy = undefined,
  Proj = Empty,
> {
  /**
   * The database model the service's rows live in, named as the client names
   * it (`"task"`). Needed for an access policy, for `scope` access and for
   * entity subscriptions; an RPC-only service leaves it out.
   */
  readonly model?: Model;
  /**
   * How a principal's level on one of the service's rows is found:
   * `owner(field)`, `jsonAcl(field)`, `members({...})`, `inherit({...})`,
   * `anyOf(...)` or `resolver({...})`. Needed for `entry` access and for
   * entity subscriptions. The column names it uses must be columns of `model`.
   */
  readonly access?: Policy;
  /** Other models the service's handlers write besides `model`, as the client names them (`"taskLabel"`). */
  readonly writes?: readonly ModelName<DbOf<T>>[];
  /**
   * Rows of other services a write to one of this service's rows changes
   * too, sent again after the flush (one hop): `[{ service: task, id:
   * "parentTaskId" }]`. Needs `model`.
   */
  readonly affects?: readonly AffectsOption<ColumnOf<T, Model>>[];
  /**
   * Options per projection (`"entity"` or a named one): `keys` for a schema
   * that cannot list them, and `select` plus `map` for relations and
   * computed fields.
   */
  readonly project?: Proj & NoInfer<ProjectCheck<C, Proj>>;
  /**
   * A column of `model` holding when the row last changed (`"updatedAt"`). A
   * caller that holds a row from no earlier than that time gets "not
   * modified" instead of the row. Without it, the in-process change log
   * answers.
   */
  readonly versionColumn?: ColumnOf<T, Model>;
  /**
   * How each collection of the contract authorizes its scopes (RFC 0003
   * section 7.1): `{ anchor: contract }`, the contract whose rows the scope
   * values are ids of, or `{ scopeAccess: "self" }` for a scope that is the
   * subscriber's user id; plus `requires: { service: L }`, a service-wide
   * grant every subscriber needs besides, and `bulkThreshold`. Required
   * when the contract declares collections. Needs `model`. A self scope's
   * items still follow the service's `access` policy, when it has one.
   */
  readonly collections?: CollectionOptions<C>;
  /**
   * Who may watch the service's change topic, `qd:watch { s, topic:
   * "service" }`, which changes on every flush that touches one of its rows
   * or collection scopes (RFC 0003 section 11.3): `"public"`,
   * `"authenticated"` or `{ service: level }`. Without it the topic is
   * closed (`FORBIDDEN`): it would tell any watcher when rows it may not
   * read change, other tenants' included. A collection scope's topic is
   * authorized as a subscribe to that scope instead.
   */
  readonly watchAccess?: WatchAccess;
  /** One implementation per contract method: no more, no fewer. */
  readonly methods: {
    readonly [M in keyof A]: M extends MethodName<C>
      ? MethodImplementation<T, C, M, A[M], RowFormsOf<Model, Policy>, NoInfer<Proj>>
      : NotAMethod<C, M>;
  };
  /**
   * One handler per contract channel (RFC 0003 section 12.5), no more and no
   * fewer: `(payload, ctx) => void`, or `{ access, handler }` where `access`
   * is `"authenticated"` (the default) or `{ service: level }`. A message
   * that is over its socket's rate, fails its schema, comes from an
   * anonymous socket, fails the access or the contract's `requires`, is
   * dropped without an answer. Required when the contract declares channels.
   */
  readonly channels?: ChannelOptions<T, C>;
  /**
   * Options per contract stream (RFC 0003 section 12.5), for any of them:
   * `seed`, a function `(scope, ctx) => items` computing each subscriber's
   * seed when it subscribes (the current state, where the contract's `seed:
   * n` keeps the latest items pushed); see `StreamImplementation`.
   *
   * @example
   * streams: { world: { seed: (worldId) => [game.world(worldId).snapshot()] } }
   */
  readonly streams?: StreamOptions<T, C>;
  /**
   * Called once for every socket that leaves app rooms (RFC 0003 section
   * 12.5), as `createServer`'s option of the same name is: a method's
   * `ctx.rooms.leave(room)` (`reason: "leave"`), `rooms.leave(room, { userId
   * })` (`"removed"`), or a disconnect, which leaves every app room the
   * socket was in (`"disconnect"`), each room with `last`: no socket of the
   * user is in it any more, on any node. Declared on the service that joins
   * its sockets to the rooms (a game's world), so every server the service
   * runs in calls it: `createServer`, and so `createTestApp`, run each
   * service's hook and the server's own, each in a unit of work of its own,
   * once per leave; one that throws is logged and the others still run. It
   * hears every app room a socket leaves: check the room's name.
   *
   * @example
   * onRoomLeave: ({ principal, rooms }) => {
   *   if (principal !== null && rooms.some(({ room, last }) => room === WORLD && last)) {
   *     removePlayer(principal.userId);
   *   }
   * },
   */
  readonly onRoomLeave?: RoomLeaveHandler<PrincipalOf<T>>;
  /**
   * Called once when the host of an app room leaves it (host mode, RFC 0003
   * section 12.5): its own leave, a removal, or a disconnect, with the room,
   * the host's socket and principal and the reason. The room has no host
   * then, and its sockets heard `qd:host [room, null]`; the app decides
   * what follows (another host, the game's end). Run as `onRoomLeave` is,
   * beside `createServer`'s own, in a unit of work of its own.
   *
   * @example
   * onHostLeave: ({ room }) => {
   *   qd.rooms.emit(room, game, "hostLeft", { room });
   * },
   */
  readonly onHostLeave?: HostLeaveHandler<PrincipalOf<T>>;
  /**
   * Opens what the service holds in memory (a board that people draw on, a
   * running game, a timer), once in each server: `createServer`, and so
   * `createTestApp`, run it, and `createDispatcher` never does. Nobody gets
   * in before every service has started: sockets and HTTP calls wait, and
   * `server.ready` resolves then. It runs a moment after `createServer` has
   * returned, so `qd.stream`, `qd.rooms` and `qd.run` lead to that server.
   * All services start at the same time, each in a unit of work of its own.
   *
   * It may give back a function that ends it. `server.close()` calls that
   * first, while the pages are still connected, in a unit of work of its
   * own, and waits for it, for at most `shutdownTimeoutMs`.
   *
   * One that throws is logged, fails `server.ready`, and whoever connects or
   * calls is answered `INTERNAL`.
   *
   * @example
   * onStart: ({ db }) => {
   *   boards = createBoards(db);
   *   // a timer runs outside this unit of work, so what it writes needs one of its own
   *   const timer = setInterval(() => void qd.run(() => boards.store()), 60_000);
   *   return async () => {
   *     clearInterval(timer);
   *     await boards.close();
   *   };
   * },
   */
  readonly onStart?: ServiceStart<T>;
  /**
   * Called whenever a user's pages are ended with
   * `server.access.disconnectUser` or `qd.disconnectUser` (they signed out
   * everywhere, or their account is gone), on every node, also where the
   * user has no page. Without `sessionId`, all of their sessions are ended.
   * Run as `onRoomLeave` is, in a unit of work of its own; one that throws
   * is logged and the others still run.
   *
   * @example
   * onDisconnectUser: ({ userId, sessionId }) => {
   *   if (sessionId === undefined) {
   *     boards.sendAway(userId);
   *   }
   * },
   */
  readonly onDisconnectUser?: DisconnectUserHandler;
  /**
   * Whether a service-wide `Admin` grant passes every access check of this
   * service (RFC 0003 section 4.1). Default `true`.
   */
  readonly adminBypass?: boolean;
  /**
   * The kinds of principal that may call the service's methods and
   * subscribe to its live data (RFC 0003 section 4.1): `kinds: ["user"]`.
   * Within the app's `initQuickdraw({ kinds })`; the service takes the
   * app's `defaultKinds`, or its `kinds` without one, when it leaves this
   * out. A method's own `kinds` narrows the service's further. A
   * principal of another kind, or without a `kind`, gets `FORBIDDEN` before
   * any access form is asked, and a service-wide `Admin` grant does not
   * pass it; an anonymous caller is left to the form. Its entity, collection,
   * topic and stream subscriptions refuse such a principal the same way, and
   * its channels drop its messages.
   */
  readonly kinds?: readonly PrincipalKindOf<T>[];
}

/** `qd.defineService`, typed by the app's `QuickdrawTypes`. */
export type DefineService<T extends QuickdrawTypes> = <
  C extends AnyContract,
  const Model extends ModelName<DbOf<T>> | undefined = undefined,
  Policy extends PolicyFor<DbOf<T>, Model> | undefined = undefined,
  const A extends MethodKeys<C> = AccessMap<T, C, RowFormsOf<Model, Policy>>,
  const Proj = Empty,
>(
  contract: C,
  definition: ServiceDefinition<T, C, A, Model, Policy, Proj> &
    CollectionsRequired<C> &
    ChannelsRequired<C>,
) => Service<T, C>;
