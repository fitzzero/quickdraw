// A defined service as the pipeline reads it: its contract, and one checked
// record per method holding the handler, the access form and the options.
// `defineService.ts` builds these; the registry and the dispatcher read them.

import type { AnyContract } from "../contract/defineContract";
import type { MethodKind } from "../contract/methods";
import type { StandardSchemaV1 } from "../contract/standardSchema";
import type { Version } from "../protocol/envelope";
import type { AccessForm, AnyAccessPolicy, ClaimsCheck, WatchAccess } from "./access/types";
import type { ServiceCollection } from "./collections/define";
import type { AnyContext, ContextExtender, DisconnectUserHandler, ServiceStart } from "./context";
import type { ProjectedOutput, Projection } from "./emit/projection";
import type {
  HostLeaveHandler,
  RoomLeaveHandler,
  ServiceChannel,
  ServiceStream,
} from "./realtime/types";
import type { MaybePromise, QuickdrawTypes } from "./types";

export { isWholeContract, NEEDS_WHOLE_CONTRACT } from "./wholeContract";

/**
 * How identical concurrent calls of a query share one handler run (RFC 0003
 * section 9, step 6): `"caller"` among one principal's calls, `"all"` across
 * principals.
 */
export type ShareMode = "caller" | "all";

/** A handler as the pipeline calls it, whatever its declared types. */
export type AnyHandler = (args: {
  readonly input: unknown;
  readonly ctx: AnyContext;
  readonly db: unknown;
}) => unknown;

/**
 * A method's own output schema, compiled from its JSON Schema when the
 * service is defined (`pipeline/schemaOutput.ts`).
 */
export interface SchemaOutput {
  /** The value reduced to what the schema declares; the value itself when nothing is dropped. */
  pick(value: unknown): unknown;
  /**
   * Each key the schema declares, at any depth, with the first path that
   * declares it (`email`, `user.email`, `[].email`; `{}` stands for any key
   * of a record): what the `tiered-field-in-output` warning reads.
   */
  keyPaths(): ReadonlyMap<string, string>;
}

/** One method of a defined service, checked and ready to dispatch. */
export interface ServiceMethod {
  readonly name: string;
  readonly kind: MethodKind;
  /** The contract's input schema. */
  readonly input: StandardSchemaV1;
  /**
   * The schema the handler's result is checked against in development and
   * tests, derived from the contract's `output`: the schema itself, or the
   * projection's schema, wrapped for `nullable` and `listOf`.
   */
  readonly output: StandardSchemaV1;
  /**
   * The projection the contract's `output` names, when it names one: the
   * handler's rows are projected through it before the output check, and
   * its field tiers are stripped per caller.
   */
  readonly projection: ProjectedOutput | undefined;
  /**
   * A schema output, compiled from its JSON Schema when the service was
   * defined (`pipeline/schemaOutput.ts`): the handler's result is reduced to
   * what the schema declares before the output check, on every transport.
   * `undefined` for a projection output, and for a schema without JSON
   * Schema (Zod 3), which is sent as the handler returns it.
   */
  readonly schemaOutput: SchemaOutput | undefined;
  readonly access: AccessForm;
  /**
   * The kinds of principal that may call the method (RFC 0003 section 4.1):
   * its own `kinds`, else its service's; `undefined` admits every kind. A principal of another kind, or without
   * one, gets `FORBIDDEN` before the access form is asked; an anonymous
   * caller is left to the form.
   */
  readonly kinds: readonly string[] | undefined;
  /**
   * The method's requirement on the caller's claims (RFC 0003 section 4.1,
   * `access/claims.ts`), checked right after `kinds`, outside the access
   * engine: `UNAUTHENTICATED` without a principal, `FORBIDDEN` unless it
   * returns `true`. It adds to the access form, and no grant passes it, a
   * service-wide `Admin` grant included. `undefined` when not declared.
   */
  readonly claims: ClaimsCheck | undefined;
  readonly handler: AnyHandler;
  readonly share: ShareMode | undefined;
  /** How long a shared result is reused after its run, in milliseconds. */
  readonly ttlMs: number | undefined;
  /** The method's time limit; the dispatcher's `callTimeoutMs` when unset. */
  readonly timeoutMs: number | undefined;
  /** How long a call may take before the log warns of it; the dispatcher's `slowMs` when unset. */
  readonly slowMs: number | undefined;
  /** The query's current version for "not modified" replies. */
  readonly version: ((input: unknown, ctx: AnyContext) => MaybePromise<Version>) | undefined;
  /**
   * True when the method said `rowless: true`: its access form is its whole
   * check on purpose, so every caller the form admits may reach any row its
   * input names (`defineService` refuses such a method otherwise; see
   * `buildService.ts`).
   */
  readonly rowless: boolean;
}

/**
 * One `affects` declaration of a service, checked (RFC 0003 sections 3 and
 * 5.3): a write to a row of the service's model also changes rows of
 * `service`, whose ids the written row's `columns` hold.
 */
export interface AffectsLink {
  /** The contract of the service whose rows the write affects. */
  readonly service: AnyContract;
  /** The columns of the service's own model the link reads; tracked writes report them. */
  readonly columns: readonly string[];
  /** The ids of the affected rows, from a written row's values of `columns`. */
  ids(values: Readonly<Record<string, unknown>>): readonly string[];
}

/**
 * A service defined with `qd.defineService(contract, definition)`. Pass it
 * to `qd.createServer` or to a dispatcher.
 */
export interface Service<
  T extends QuickdrawTypes = QuickdrawTypes,
  C extends AnyContract = AnyContract,
> {
  /** The service name from the contract, unchanged on the wire and in stored grants. */
  readonly name: C["name"];
  readonly contract: C;
  /** The database model the service's rows live in, named as the client names it: `"task"`. */
  readonly model: string | undefined;
  /** How a principal's level on one of the service's rows is found (RFC 0003 section 4.2). */
  readonly access: AnyAccessPolicy | undefined;
  /** Other models the service's handlers write, besides its own. */
  readonly writes: readonly string[];
  /** Rows of other services that a write to one of this service's rows changes too. */
  readonly affects: readonly AffectsLink[];
  /** The column whose time says when a row last changed, for "not modified" answers. */
  readonly versionColumn: string | undefined;
  /** The contract's projections (`"entity"` and the named ones), compiled with the service's `project` option. */
  readonly projections: ReadonlyMap<string, Projection>;
  /** The contract's collections, compiled with the service's `collections` option (RFC 0003 section 7.1). */
  readonly collections: ReadonlyMap<string, ServiceCollection>;
  /**
   * Who may watch the service's change topic (RFC 0003 section 11.3);
   * `undefined` when the service set none: the topic is closed to everyone.
   */
  readonly watchAccess: WatchAccess | undefined;
  /** Whether a service-wide `Admin` grant passes every access check of this service. */
  readonly adminBypass: boolean;
  /**
   * The kinds of principal the service admits (RFC 0003 section 4.1): its
   * own `kinds`, else the app's `defaultKinds`, else the app's `kinds`
   * (`initQuickdraw`); `undefined` admits every kind. Its methods narrow it, and its subscriptions (`qd:sub`,
   * `qd:col:sub`, `qd:watch`, `qd:stream:sub`) and channels check it.
   */
  readonly kinds: readonly string[] | undefined;
  /** The checked method records, by method name. */
  readonly methods: Readonly<Record<string, ServiceMethod>>;
  /** The contract's channels with the handlers `defineService` gave them (RFC 0003 section 12.5). */
  readonly channels: ReadonlyMap<string, ServiceChannel>;
  /** The contract's streams, with their access forms as the access engine decides them. */
  readonly streams: ReadonlyMap<string, ServiceStream>;
  /**
   * The service's own `onRoomLeave`: `createServer` runs it, beside every
   * other service's and its own option's, for each socket that leaves app
   * rooms. `undefined` when the service declares none.
   */
  readonly onRoomLeave: RoomLeaveHandler | undefined;
  /** The service's own `onHostLeave`: `createServer` runs it, beside the server's own, when a room's host leaves. */
  readonly onHostLeave?: HostLeaveHandler | undefined;
  /** The service's own `onStart`: `createServer` runs it once, and `close()` what it gives back. A dispatcher never does. */
  readonly onStart?: ServiceStart | undefined;
  /** The service's own `onDisconnectUser`: `createServer` runs it whenever a user's sockets are ended, on every node. */
  readonly onDisconnectUser?: DisconnectUserHandler | undefined;
  /** Type-only: the app types the service was defined with. Never set. */
  readonly "~types"?: T;
}

/** Any defined service. */
export type AnyService = Service<QuickdrawTypes, AnyContract>;

/** What a service keeps from the `initQuickdraw` call that defined it. */
export interface ServiceRuntime {
  /** The app's `context` option, or `undefined`. */
  readonly extendContext: ContextExtender | undefined;
  /** The app's `kinds` option, checked: the kinds a service's or a custom tool's own `kinds` narrows. */
  readonly kinds: readonly string[] | undefined;
  /**
   * The app's `defaultKinds` option, checked within `kinds`: what a service
   * or a custom tool declaring no `kinds` admits; `kinds` when `undefined`.
   */
  readonly defaultKinds: readonly string[] | undefined;
  /**
   * Makes `dispatcher` the one the instance's `qd.caller`, `qd.run`,
   * `qd.stream` and `qd.presence` go through, as its own `createServer`
   * does: for `createTestApp`, which creates its server itself.
   */
  readonly adopt?: (dispatcher: object) => void;
}

const runtimes = new WeakMap<object, ServiceRuntime>();

/** Marks `service` as defined by `defineService` with the given runtime. */
export function registerRuntime(service: AnyService, runtime: ServiceRuntime): void {
  runtimes.set(service, runtime);
}

/** The runtime of a service `defineService` returned, or `undefined` for anything else. */
export function runtimeOf(service: unknown): ServiceRuntime | undefined {
  return typeof service === "object" && service !== null ? runtimes.get(service) : undefined;
}

/** Why a service cannot run a handler, or `undefined` when it can. */
export type HandlerCheck = (service: AnyService) => string | undefined;

const handlerChecks = new WeakMap<object, HandlerCheck>();

/**
 * Makes `defineService` run `check` on the service `handler` is given to, so
 * a handler that needs something of its service (a kit's need a model) fails
 * when the service is defined, not on its first call. Only the kits register
 * checks, so a handler with one is framework code (`isKitHandler`).
 */
export function checkWhenDefined(handler: object, check: HandlerCheck): void {
  handlerChecks.set(handler, check);
}

/** The kit handlers that write users' service-wide grants (`admin.handlers(c, { grants: true })`). */
const grantsEditors = new WeakSet<object>();

/** Marks `handler` as one that writes users' service-wide grants: `createServer` checks where they are stored. */
export function markGrantsEditor(handler: object): void {
  grantsEditors.add(handler);
}

/** True for a handler that writes users' service-wide grants (`markGrantsEditor`). */
export function editsGrants(handler: object): boolean {
  return grantsEditors.has(handler);
}

/** Why `service` cannot run `handler`, from the check `checkWhenDefined` attached. */
export function handlerProblem(handler: object, service: AnyService): string | undefined {
  return handlerChecks.get(handler)?.(service);
}

/** What `createDispatcher` knows of the server a handler is served in. */
export interface ServedContext {
  readonly service: AnyService;
  /**
   * The dispatcher's `serviceAccessSource` (`createServer`'s
   * `auth.serviceAccessSource`): where users' service-wide grants live.
   */
  readonly grantsSource: { readonly model: string; readonly column: string } | undefined;
}

/** Why a handler cannot be served as `served` says, or `undefined` when it can. */
export type ServedCheck = (served: ServedContext) => string | undefined;

const servedChecks = new WeakMap<object, ServedCheck>();

/**
 * Makes `createDispatcher` run `check` for each service it serves `handler`
 * in, once the dispatcher's options are known (the admin kit's grants
 * column, `serviceAccessSource`), so a clash fails when the dispatcher is
 * made, never on a call. Only the handler the kit made carries the check:
 * an app that wraps it serves the wrapper unchecked, and a clash then fails
 * its calls closed, `INTERNAL`, as `checkWhenDefined`'s would.
 */
export function checkWhenServed(handler: object, check: ServedCheck): void {
  servedChecks.set(handler, check);
}

/** Why `handler` cannot be served as `served` says, from the check `checkWhenServed` attached. */
export function servedProblem(handler: object, served: ServedContext): string | undefined {
  return servedChecks.get(handler)?.(served);
}

/**
 * True for a handler a kit made (it registered a check with
 * `checkWhenDefined`): framework code, whose statements the development
 * checks leave alone, because an app cannot change them.
 */
export function isKitHandler(handler: object): boolean {
  return handlerChecks.has(handler);
}

const rowChecked = new WeakSet<object>();

/**
 * Marks a kit handler that never reaches an existing row its input's `id`
 * names without checking the caller's level on that row itself, whatever its
 * access form says: the read/write kit's `update`, `delete` and `reorder`
 * (they need the method's row level on the row) and `create` (its `id`, when
 * it has one, names a new row; it checks the anchors it writes instead).
 * `defineService`'s rowless check leaves such a handler alone.
 */
export function checksRowsItself(handler: object): void {
  rowChecked.add(handler);
}

/** True for a handler marked with {@link checksRowsItself}. */
export function isRowChecked(handler: object): boolean {
  return rowChecked.has(handler);
}

const callerDependent = new WeakSet<object>();

/**
 * Marks a kit handler whose result is what the caller may see: a run shared
 * across principals (`share: "all"`) would hand one caller's result to every
 * other, so `defineService` refuses `"all"` on it. The read/write kit's
 * `list` and `getMany` (the rows the caller's level reaches), every search
 * handler, the admin kit's `adminList` and `adminGet` (fields above the
 * caller's grant are left out) and the sharing kit's `listShares` and
 * `listMembers` (input-only today, marked so a later change cannot leak).
 */
export function dependsOnCaller(handler: object): void {
  callerDependent.add(handler);
}

/** True for a handler marked with {@link dependsOnCaller}. */
export function isCallerDependent(handler: object): boolean {
  return callerDependent.has(handler);
}
