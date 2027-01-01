// The types of `admin.handlers` (RFC 0003 section 12.4). The contract half
// tags each method it made (`AdminTag`), so the server half finds the kit's
// methods in any contract by type: `access` may give a form for each of them
// and nothing else, `hiddenFields`, `editable` and `fieldOverrides` name the
// entity's fields, and what `admin.handlers` returns spreads into `defineService`'s
// `methods`, one entry per admin method, with the form each runs under: a
// service-wide `Admin` grant unless `access` gives another.

import type { AnyContract } from "../../../contract/defineContract";
import type { EntityOf, MethodName, OutputOf, ParsedInputOf } from "../../../contract/infer";
import type { AdminMethodsOf, AdminSpec } from "../../../contract/kits/admin";
import type { AdminFieldConfig } from "../../../contract/kits/adminFields";
import type { AdminData, AdminNeverWritable } from "../../../contract/kits/adminSchemas";
import type { AccessFor, AccessForm } from "../../access/types";
import type { MaybePromise } from "../../types";
import type { KitHandler } from "../crud/runtime";
import type { KitContext } from "../crud/types";
import type { AdminFields } from "./meta";

/**
 * A write the admin kit is about to make, as `prepare` hears it: `data` is
 * the caller's data, checked; `before` is the row before the write, every
 * field, read in the write's transaction (as `onWrite` hears it).
 */
export type AdminPrepareCall<Row = unknown> =
  | { readonly method: "adminCreate"; readonly data: AdminData<Row> }
  | {
      readonly method: "adminUpdate";
      readonly id: string;
      readonly data: AdminData<Row>;
      readonly before: Row;
    }
  | { readonly method: "adminDelete"; readonly id: string; readonly before: Row };

/**
 * `admin.handlers`' `prepare`: runs before each write the kit makes, inside
 * one transaction with it, after the caller's access and data were checked,
 * with that transaction's tracked client as `db` (the app's client type
 * `Db`, when `db` is annotated): its own writes commit with the edit, and a
 * throw undoes them and the edit and fails the call. Before `adminCreate`
 * and `adminUpdate` it may return column values, merged over the caller's
 * data (each anchor column among them checked at the method's row level);
 * what it returns before `adminDelete` is ignored.
 */
export type AdminPrepare<Row = unknown, Db = unknown> = (
  call: AdminPrepareCall<Row>,
  ctx: KitContext,
  db: Db,
) => MaybePromise<Readonly<Record<string, unknown>> | void>;

/** A write the admin kit made, as `onWrite` hears it. */
export interface AdminWrite<Row = unknown> {
  /** The method that wrote. */
  readonly method: "adminCreate" | "adminUpdate" | "adminDelete";
  /** The written row's id. */
  readonly id: string;
  /** The row before the write: for `adminUpdate` and `adminDelete`; absent for `adminCreate`. */
  readonly before?: Row;
  /** The row after the write; `null` after `adminDelete`. */
  readonly after: Row | null;
}

/**
 * `admin.handlers`' `onWrite`: runs after each write the kit makes, inside
 * one transaction with it, with that transaction's tracked client as `db`
 * (the app's client type `Db`, when `db` is annotated): its own writes
 * commit with the edit, and a throw undoes the edit and fails the call. The
 * rows are the entity as the kit reads it, every field (the hook is the
 * server's own), dates as the entity's schema has them.
 */
export type AdminOnWrite<Row = unknown, Db = unknown> = (
  write: AdminWrite<Row>,
  ctx: KitContext,
  db: Db,
) => void | PromiseLike<void>;

/**
 * `admin.handlers`' `onCommitted` (finding F6.5 of the quickdraw-chat
 * migration): runs once each write the kit makes has committed (after
 * `onWrite`'s transaction, when there is one), with `{ method, id,
 * before?, after }` and the call's `ctx`, in a detached unit of work of its
 * own (as `qd.run(fn, { detached: true })`): its tracked writes flush on
 * their own, the call's reply does not wait for it, and a throw is logged
 * (`ctx.log`), never the caller's. For what may happen only once the edit
 * is durable: applying an edited definition to a running game, telling
 * another system. A write that failed or rolled back calls nothing.
 */
export type AdminOnCommitted<Row = unknown> = (
  write: AdminWrite<Row>,
  ctx: KitContext,
) => void | PromiseLike<void>;

/**
 * `admin.handlers`' `transaction`: the time limits of the transaction the
 * kit writes in when `prepare`, `onWrite` or `onCommitted` is given, in
 * milliseconds; each left out keeps the database client's default.
 */
export interface AdminTransactionOptions {
  /** How long the transaction may run before the client rolls it back. Prisma's default is 5 s. */
  readonly timeoutMs?: number;
  /** How long it may wait for a connection to start on. Prisma's default is 2 s. */
  readonly maxWaitMs?: number;
}

/** What one admin method's handler is made from. */
export interface AdminContext {
  /** What the contract half made the method for: its filter and sort fields. */
  readonly spec: AdminSpec;
  /**
   * The service's fields as the kit configures them for the server's grants
   * column on the service's model (`grantsColumnOf`), or none: what it hides,
   * and what it does not write.
   */
  readonly fieldsFor: (grantsColumn: string | undefined) => AdminFields;
  /** The method's access form: a write's row level comes from it. */
  readonly form: AccessForm;
  /** The app's hook before each write, if it gave one. */
  readonly prepare: AdminPrepare | undefined;
  /** The app's hook after each write, if it gave one. */
  readonly onWrite: AdminOnWrite | undefined;
  /** The app's hook once each write committed, if it gave one. */
  readonly onCommitted: AdminOnCommitted | undefined;
  /** The time limits of the hooks' transaction, if the app gave any. */
  readonly transaction: AdminTransactionOptions | undefined;
}

/**
 * The form every admin method runs under when `access` gives none: the
 * caller's service-wide grant on the service must be `Admin`. A row-level
 * `Admin` (an owner, an access list entry, a member) does not pass it.
 */
export interface AdminDefaultAccess {
  readonly service: "Admin";
}

/** Access forms that replace the kit's default, per admin method of `C`. */
export type AdminAccess<C extends AnyContract> = {
  readonly [M in AdminMethodsOf<C>]?: AccessFor<ParsedInputOf<C, M>, KitContext>;
};

/** The entity's fields of `C`: what `hiddenFields` and `fieldOverrides` name. */
export type AdminFieldOf<C extends AnyContract> = keyof EntityOf<C> & string;

/**
 * What `fieldOverrides` may change of one field's configuration. `sortable`
 * and `filterable` follow the contract's declared fields; `editable` may be
 * turned off, and on for any field but `id` and the timestamps;
 * `showInForm: false` keeps a field out of a generic form (the grants
 * field of an app with a grants editor of its own). `required` and
 * `nullable` tell a form what to send; the entity schema still checks each
 * write. `kind` is the kit's.
 */
export type AdminFieldOverride = Partial<
  Pick<
    AdminFieldConfig,
    | "type"
    | "label"
    | "required"
    | "nullable"
    | "editable"
    | "showInTable"
    | "showInForm"
    | "enumValues"
    | "relationService"
  >
>;

type NotAnAdminMethod<C extends AnyContract, A> = [Exclude<keyof A, AdminMethodsOf<C>>] extends [
  never,
]
  ? unknown
  : `admin.handlers: ${Exclude<keyof A, AdminMethodsOf<C>> & string} is not a method admin.contract made for ${C["name"]}`;

/** The options of `admin.handlers(contract, options)`. `Db` comes from an annotated `db` of `prepare` or `onWrite`. */
export interface AdminHandlersOptions<C extends AnyContract, A, Db = unknown> {
  /**
   * Forms that replace the kit's default, `{ service: "Admin" }`, per method.
   * Whatever the form, an admin method reaches every row of the service: the
   * form only decides who may call it. Rows go out with the fields the
   * caller's service-wide grant reaches.
   */
  readonly access?: A & NoInfer<NotAnAdminMethod<C, A>>;
  /** The service's name on an admin screen; from its name without one (`taskService` is "Tasks"). */
  readonly displayName?: string;
  /**
   * Fields the kit leaves out entirely: from `adminMeta`, from the rows it
   * returns and from what it writes. `acl`, `serviceAccess`,
   * `service_access` and the column the dispatcher's `serviceAccessSource`
   * names on this service's model are always hidden (the first three as in
   * 4.1), unless `grants` shows the grants field.
   */
  readonly hiddenFields?: readonly Exclude<AdminFieldOf<C>, "id">[];
  /**
   * Show and write the entity's grants field, the user's service-wide
   * grants, which the kit hides by default: `serviceAccess`,
   * `service_access`, or the column `auth.serviceAccessSource` names on this
   * service's model, whatever its name. An admin screen then edits grants
   * through `adminUpdate` (a JSON field, checked by the entity's schema),
   * which replaces the whole set. Better, `admin.contract({ grants: true })`
   * adds `adminSetGrants({ id, changes })`, which changes only the rights it
   * names; it needs this option, writes the field also when `editable` leaves
   * it out, and its hooks hear an `adminUpdate`.
   * Only a caller whose own service-wide grant on this service is `Admin`
   * reads or writes it, whatever `access` gives a method; anyone else is
   * refused a write, filter or sort naming it (`FORBIDDEN`) and gets rows
   * without it. Such an Admin can grant any service, themself included, so
   * give that grant only to those who may. With `auth.serviceAccessSource`
   * naming the column, a change reaches the user's open sockets on every
   * node at once (`qd:access`, their subscriptions resolved again), as any
   * tracked write to it does. The dispatcher refuses `true` for an entity
   * without a grants field, when it is made. Default `false`.
   */
  readonly grants?: boolean;
  /**
   * The only fields `adminCreate` and `adminUpdate` write (finding R1.4 of
   * the 5.0.0 review): `adminMeta` reports every other field `editable:
   * false`, so a generic form leaves it read-only, and a write naming one is
   * refused with `VALIDATION` ("is not editable"). Each must be a field the
   * kit shows, never `id` or a timestamp, and a `fieldOverrides` entry may
   * not say otherwise about it. When `admin.contract` was given a list, this
   * one must name the same fields, and without this one the contract's
   * applies. Without either, the kit writes every field but `id`, the
   * timestamps, the hidden ones and those an override made read-only.
   */
  readonly editable?: readonly Exclude<AdminFieldOf<C>, AdminNeverWritable>[];
  /** Changes to the configuration `adminMeta` derives, per field. */
  readonly fieldOverrides?: { readonly [Field in AdminFieldOf<C>]?: AdminFieldOverride };
  /**
   * The kit's methods whose access form is their whole check on purpose:
   * each gets `rowless: true`. On a service with an access policy,
   * `defineService` refuses `adminGet`, `adminUpdate` or `adminDelete`
   * under a form below the default that asks the policy nothing about the
   * row its `id` names (`{ service: "Moderate" }`, `"authenticated"`,
   * `custom`, `{ scope }`, or `{ entry }` on another key) unless it is named
   * here, since any caller the form admits reaches any row by its id.
   */
  readonly rowless?: readonly AdminMethodsOf<C>[];
  /**
   * Runs before each write `adminCreate`, `adminUpdate` or `adminDelete`
   * makes, in one transaction with it and `onWrite`, once the caller's
   * access and data were checked: `{ method: "adminCreate", data }`,
   * `{ method: "adminUpdate", id, data, before }` or
   * `{ method: "adminDelete", id, before }` (`data` the caller's, `before`
   * the row, every field), the call's `ctx`, and the transaction's tracked
   * client as `db`. A throw fails the call and undoes everything.
   * `adminSetGrants` is an `adminUpdate` here, `data` the whole new set.
   * Its transaction begins again, up to three tries, when another write was
   * in the way, and then this and `onWrite` run again: write with `db` only,
   * and send nothing from them.
   *
   * Before `adminCreate` and `adminUpdate` it may return column values,
   * merged over the caller's data and written: a column the server computes
   * (a hash, a slug), even one the caller may not write (hidden, not
   * editable, above the caller's level, an owner column the policy reads),
   * but never `id`, a timestamp, a relation or a nested write (`VALIDATION`).
   * An anchor column it sets (an `inherit` parent, an anchored collection's
   * scope) must name a row on which the caller has the method's row level
   * (`FORBIDDEN`), as for the caller's data and the read/write kit's
   * `prepare`: a lowered form never moves a row into a parent its caller
   * cannot reach. Returning nothing, or `undefined` for a key, keeps the
   * caller's data. What it returns before `adminDelete` is ignored.
   *
   * Its writes through `db` are tracked like any other: before a delete,
   * delete or clear there the rows the database would delete or clear with
   * the row (a cascade, `SET NULL`), which the tracked client never sees,
   * so the rows and lists open on them are told.
   *
   * @example
   * prepare: async (call, ctx, db: PrismaClient) => {
   *   if (call.method === "adminDelete") {
   *     // the database deletes a project's tasks with it: delete them first, tracked
   *     await db.task.deleteMany({ where: { projectId: call.id } });
   *   }
   * },
   */
  readonly prepare?: AdminPrepare<EntityOf<C>, Db>;
  /**
   * Runs after each write `adminCreate`, `adminUpdate` or `adminDelete`
   * makes, in one transaction with it: `{ method, id, before?, after }` and
   * the call's `ctx`, with the transaction's tracked client as `db`. A
   * throw undoes the write and fails the call. For what an admin edit must
   * set off (a game reloading its tunables, an audit row) without wrapping
   * the kit's handlers. Without it, `prepare` or `onCommitted`, the kit
   * opens no transaction and reads no `before`.
   *
   * @example
   * onWrite: ({ method, after }) => {
   *   if (method !== "adminDelete" && after !== null) tunables.reload(after);
   * },
   */
  readonly onWrite?: AdminOnWrite<EntityOf<C>, Db>;
  /**
   * Runs once each write `adminCreate`, `adminUpdate` or `adminDelete`
   * makes has committed (after `onWrite`'s transaction, when given): `{
   * method, id, before?, after }` and the call's `ctx`, in a detached unit
   * of work of its own. The reply does not wait for it, and a throw is
   * logged, never the caller's. Where `onWrite` runs before the commit
   * (its writes are part of the edit), this runs after it: apply an edit
   * to what runs in memory here, so a rolled-back edit is never applied.
   * With it, as with `onWrite`, the kit writes in a transaction that reads
   * the row before the write.
   *
   * @example
   * onCommitted: ({ method, after }) => {
   *   if (method !== "adminDelete" && after !== null) game.applyDefinition(after);
   * },
   */
  readonly onCommitted?: AdminOnCommitted<EntityOf<C>>;
  /**
   * The time limits of the transaction the kit writes in with `prepare`,
   * `onWrite` or `onCommitted`, in milliseconds: `timeoutMs`, how long it
   * may run before the database client rolls it back and fails the call
   * (Prisma's default is 5 s), and `maxWaitMs`, how long it may wait for a
   * connection to start on (Prisma's default is 2 s). Raise `timeoutMs` for
   * a large cascade written in `prepare`, such as a user's delete clearing
   * their rows in every service. Each is a positive number of milliseconds
   * a timer honors; without a hook the kit opens no transaction, so the
   * option is refused there, unless it has `adminSetGrants`, which always
   * writes in one. The call's own time limit still applies, from
   * the call's start: raise `limits.callTimeoutMs` above the transaction's
   * `timeoutMs` plus `maxWaitMs`, or the caller gets `TIMEOUT` for a write
   * that commits. A method's own `timeoutMs` (on its kit entry) raises it
   * for in-process, HTTP and MCP callers only: a socket client waits
   * `limits.callTimeoutMs` plus 2 s, or its connection's `timeoutMs`.
   *
   * @example
   * transaction: { timeoutMs: 30_000 },
   */
  readonly transaction?: AdminTransactionOptions;
}

type FormOf<A, M> = M extends keyof A
  ? [Exclude<A[M], undefined>] extends [never]
    ? AdminDefaultAccess
    : Exclude<A[M], undefined>
  : AdminDefaultAccess;

/** What admin method `M`'s handler resolves with: its output type, so a wrapper reads it with no cast. */
export type AdminOutputOf<C extends AnyContract, M> =
  M extends MethodName<C> ? OutputOf<C, M> : never;

/**
 * What `admin.handlers` returns: one `{ access, handler }` per admin method
 * (with `rowless: true` for those `rowless` names), for `defineService`. A
 * handler resolves with its method's output type: a wrapper that awaits it
 * reads the row it returned and returns it on, with no cast.
 */
export type AdminImplementations<C extends AnyContract, A, Db = unknown> = {
  readonly [M in AdminMethodsOf<C>]: {
    readonly access: FormOf<A, M>;
    readonly handler: KitHandler<Db, AdminOutputOf<C, M>>;
    readonly rowless?: true;
  };
};

/** `admin.handlers`' contract: one with a method the admin kit made, or a message. */
export type AdminContract<C extends AnyContract> = [AdminMethodsOf<C>] extends [never]
  ? `admin.handlers: ${C["name"]} has no method admin.contract made`
  : C;
