// The admin kit's contract half (RFC 0003 section 12.4). `admin.contract`
// returns ordinary `query` and `mutation` entries to spread into a
// contract's `methods`: the back-office methods 4.1's `installAdminMethods`
// registered outside the type map (4.1 `src/server/BaseService.ts:1185-1333`),
// so every app called them through untyped hooks:
//
//   export const task = defineContract("taskService", {
//     entity: taskSchema,
//     methods: {
//       ...admin.contract({
//         entity: taskSchema,
//         filter: ["status"],
//         sort: ["createdAt", "title"],
//         editable: ["title", "status"],
//       }),
//       rename: mutation({ ... }),
//     },
//   });
//
// `adminList` pages every row by page number; `adminGet`, `adminCreate`,
// `adminUpdate` and `adminDelete` read and write one row; `adminMeta`
// describes the entity's fields for an admin screen; `adminSubscribers`
// counts the sockets subscribed to a row and `adminReemit` sends it to them
// again. `expose` picks the methods to add; all eight without it. `grants: true`
// (a users service) adds a ninth, `adminSetGrants`, which changes only the
// rights it names, so two admins never undo each other's changes. `editable`
// (finding R1.4 of the 5.0.0 review) names the only fields `adminCreate` and
// `adminUpdate` take, in their checks, their JSON Schema (and so the MCP
// tools made from it) and their types; without it they take every field but
// `id` and the timestamps (lint's `quickdraw/require-admin-editable` asks
// for the list, `editable: []` when an admin edits nothing). The entity schema must describe itself as JSON
// Schema (Zod 4.2 or later): the fields come from it, so `admin.contract`
// refuses a schema that cannot.
//
// The server half (`admin.handlers` on `./server`) finds the kit's entries in
// the contract by what they were made for (`adminSpecOf`), its types by their
// tag (`AdminTag`), and the client adds `qd.<service>.admin`, every admin
// method's member in one place.

import type { AnyContract, RowSchema } from "../defineContract";
import type { MethodName } from "../infer";
import { mutation, query, type MethodDef, type MutationDef, type QueryDef } from "../methods";
import { isStandardSchema, type InferOutput, type StandardSchemaV1 } from "../standardSchema";
import {
  ADMIN_NEVER_WRITABLE,
  entityFieldsOf,
  type AdminEntityField,
  type AdminServiceMeta,
} from "./adminFields";
import {
  adminCreateInput,
  adminListInput,
  adminMetaInput,
  adminMetaOutput,
  adminPageOutput,
  adminRowOutput,
  adminSetGrantsInput,
  adminSubscribersOutput,
  adminUpdateInput,
  type AdminCreateInput,
  type AdminCreateQuery,
  type AdminListInput,
  type AdminListQuery,
  type AdminMetaInput,
  type AdminPage,
  type AdminSetGrantsInput,
  type AdminSetGrantsQuery,
  type AdminSubscribers,
  type AdminUpdateInput,
  type AdminUpdateQuery,
  type AdminWritable,
} from "./adminSchemas";
import { ADMIN_METHODS } from "./constants";
import type { ScalarFieldOf } from "./crud";
import { idInput, nullOutput, type IdInput } from "./crudSchemas";
import type { KitSchema } from "./schemas";

export { ADMIN_METHODS } from "./constants";

/** The methods the admin kit can add. */
export type AdminMethodName =
  | "adminList"
  | "adminGet"
  | "adminCreate"
  | "adminUpdate"
  | "adminDelete"
  | "adminMeta"
  | "adminSubscribers"
  | "adminReemit"
  | "adminSetGrants";

/** Marks a method the admin kit made, and which one: the client reads it (`marks.ts`). */
export interface AdminTag<Kind extends AdminMethodName> {
  readonly "~admin"?: Kind;
}

/** The names of a contract's methods the admin kit made. */
export type AdminMethodsOf<C extends AnyContract> = {
  [M in MethodName<C>]: "~admin" extends keyof C["methods"][M] ? M : never;
}[MethodName<C>];

/** `admin.contract`'s options. */
export interface AdminContractOptions {
  /** The contract's entity schema, which must describe itself as JSON Schema (Zod 4.2 or later). */
  readonly entity: RowSchema;
  /** The fields `adminList` may filter on, by equality. */
  readonly filter?: readonly string[];
  /** The fields `adminList` may sort by; the first is the default order (else `id`). */
  readonly sort?: readonly string[];
  /**
   * The only fields `adminCreate` and `adminUpdate` take (never `id` or a
   * timestamp): their input checks, JSON Schema and types name just these,
   * and the server half writes just these. Without it, every field but `id`
   * and the timestamps. `admin.handlers` given a list too must give the same.
   */
  readonly editable?: readonly string[];
  /**
   * Adds `adminSetGrants({ id, changes })`, for a users service: it sets or
   * takes away only the rights `changes` names, and leaves the others as they
   * are stored. `admin.handlers` needs `grants: true` too. Default `false`.
   */
  readonly grants?: boolean;
  /** The methods to add; all when absent (`adminSetGrants` only with `grants: true`). */
  readonly expose?: readonly AdminMethodName[];
  /** Descriptions for people and agents, per method; the kit's own for the rest. */
  readonly describe?: { readonly [Name in AdminMethodName]?: string };
}

type RowOf<Entity> = Entity extends StandardSchemaV1 ? InferOutput<Entity> : never;

type Quoted<Names> = `"${Names & string}"`;

type FieldsIn<O, Key extends "filter" | "sort" | "editable"> = O extends {
  readonly [K in Key]: readonly (infer Field extends string)[];
}
  ? Field
  : never;

/** A broken option becomes a message: replacing the whole option keeps TypeScript from printing `never`. */
type Problem<Option extends "filter" | "sort", Wrong> = [Wrong] extends [never]
  ? unknown
  : {
      readonly [K in Option]: `admin.contract: ${Option}: ${Quoted<Wrong>} is not a field of the entity holding strings, numbers or booleans`;
    };

/** `editable` naming a field the kit never writes, as a message. */
type EditableProblem<Wrong> = [Wrong] extends [never]
  ? unknown
  : {
      readonly editable: `admin.contract: editable: ${Quoted<Wrong>} is not a field of the entity the kit may write`;
    };

/** The methods `expose` names; `never` without it, and for a list whose names aren't known. */
type NamedIn<O> = O extends { readonly expose: readonly (infer Name)[] }
  ? AdminMethodName extends Name
    ? never
    : Name
  : never;

/** `expose` naming `adminSetGrants` without `grants: true`, as a message. */
type GrantsProblem<O> =
  "adminSetGrants" extends NamedIn<O>
    ? O extends { readonly grants: true }
      ? unknown
      : { readonly expose: `admin.contract: expose: "adminSetGrants" needs grants: true` }
    : unknown;

/** The check of `expose`, and of `filter`, `sort` and `editable` against the entity that the option types alone cannot state. */
export type AdminChecks<O> = O extends { readonly entity: infer Entity }
  ? Problem<"filter", Exclude<FieldsIn<O, "filter">, ScalarFieldOf<RowOf<Entity>>>> &
      Problem<"sort", Exclude<FieldsIn<O, "sort">, ScalarFieldOf<RowOf<Entity>>>> &
      EditableProblem<Exclude<FieldsIn<O, "editable">, AdminWritable<RowOf<Entity>>>> &
      GrantsProblem<O>
  : unknown;

export type AdminListDef<Row, Filter extends string, Sort extends string> = QueryDef<
  KitSchema<AdminListInput<Row, Filter, Sort> | undefined, AdminListQuery<Filter, Sort>>,
  KitSchema<AdminPage<Row>>
> &
  AdminTag<"adminList">;
export type AdminGetDef<Row> = QueryDef<KitSchema<IdInput>, KitSchema<Row>> & AdminTag<"adminGet">;
export type AdminCreateDef<Row, Field extends PropertyKey = AdminWritable<Row>> = MutationDef<
  KitSchema<AdminCreateInput<Row, Field>, AdminCreateQuery>,
  KitSchema<Row>
> &
  AdminTag<"adminCreate">;
export type AdminUpdateDef<Row, Field extends PropertyKey = AdminWritable<Row>> = MutationDef<
  KitSchema<AdminUpdateInput<Row, Field>, AdminUpdateQuery>,
  KitSchema<Row>
> &
  AdminTag<"adminUpdate">;
export type AdminDeleteDef = MutationDef<KitSchema<IdInput>, KitSchema<null>> &
  AdminTag<"adminDelete">;
export type AdminMetaDef = QueryDef<
  KitSchema<AdminMetaInput | undefined, undefined>,
  KitSchema<AdminServiceMeta>
> &
  AdminTag<"adminMeta">;
export type AdminSubscribersDef = QueryDef<KitSchema<IdInput>, KitSchema<AdminSubscribers>> &
  AdminTag<"adminSubscribers">;
export type AdminReemitDef = MutationDef<KitSchema<IdInput>, KitSchema<AdminSubscribers>> &
  AdminTag<"adminReemit">;
export type AdminSetGrantsDef<Row> = MutationDef<
  KitSchema<AdminSetGrantsInput, AdminSetGrantsQuery>,
  KitSchema<Row>
> &
  AdminTag<"adminSetGrants">;

type EntityRowIn<O> = O extends { readonly entity: infer Entity } ? RowOf<Entity> : never;

/** The fields the writes take: those `editable` names, else every field but `id` and the timestamps. */
type EditableIn<O> = O extends { readonly editable: readonly (infer Field extends string)[] }
  ? Field
  : AdminWritable<EntityRowIn<O>>;

type AdminDefOf<O, Name extends AdminMethodName> = {
  adminList: AdminListDef<EntityRowIn<O>, FieldsIn<O, "filter">, FieldsIn<O, "sort">>;
  adminGet: AdminGetDef<EntityRowIn<O>>;
  adminCreate: AdminCreateDef<EntityRowIn<O>, EditableIn<O>>;
  adminUpdate: AdminUpdateDef<EntityRowIn<O>, EditableIn<O>>;
  adminDelete: AdminDeleteDef;
  adminMeta: AdminMetaDef;
  adminSubscribers: AdminSubscribersDef;
  adminReemit: AdminReemitDef;
  adminSetGrants: AdminSetGrantsDef<EntityRowIn<O>>;
}[Name];

/** The methods the kit can add with these options. */
type AddableIn<O> = O extends { readonly grants: true }
  ? AdminMethodName
  : Exclude<AdminMethodName, "adminSetGrants">;

type ExposedIn<O> = O extends { readonly expose: readonly (infer Name extends AdminMethodName)[] }
  ? Name & AddableIn<O>
  : AddableIn<O>;

/** The entries `admin.contract(options)` returns: one per method it adds. */
export type AdminMethods<O> = { readonly [Name in ExposedIn<O>]: AdminDefOf<O, Name> };

/** What the server half needs to know about a method the admin kit made. */
export interface AdminSpec {
  readonly method: AdminMethodName;
  /** The entity schema the kit was made for: the contract's own, which the server half checks. */
  readonly entity: RowSchema;
  /** The fields `adminList` may filter on. */
  readonly filter: readonly string[];
  /** The fields `adminList` may sort by. */
  readonly sort: readonly string[];
  /** The entity's fields, from its JSON Schema, in its order. */
  readonly fields: readonly AdminEntityField[];
  /** The only fields the writes take, as `editable` named them; `undefined` without it. */
  readonly editable: readonly string[] | undefined;
  /** Whether `admin.contract` was given `grants: true`, which the server half needs too. */
  readonly grants: boolean;
}

const SPECS = new WeakMap<object, AdminSpec>();

/** What the admin kit made `method` for, or `undefined` for any other method. */
export function adminSpecOf(method: unknown): AdminSpec | undefined {
  return typeof method === "object" && method !== null ? SPECS.get(method) : undefined;
}

const DESCRIBE: Readonly<Record<AdminMethodName, string>> = Object.freeze({
  adminList:
    "Lists every row for a service administrator, a page at a time (page numbers from 1, at most 100 rows a page), filtered and sorted by the declared fields.",
  adminGet: "Reads one row by id, as a service administrator sees it.",
  adminCreate:
    "Creates a row from data, the new row's field values; the database sets its id and timestamps.",
  adminUpdate: "Changes the given fields of one row; its id and timestamps cannot be changed.",
  adminDelete: "Deletes one row.",
  adminMeta:
    "Describes the service's fields for an admin screen: their types, labels, and which can be edited, sorted and filtered.",
  adminSubscribers: "Counts the sockets subscribed to one row, per access level.",
  adminReemit: "Sends one row as it is now to every socket subscribed to it.",
  adminSetGrants:
    "Changes single service-wide rights of one user: a level sets the right for that service, null takes it away, and the rights that changes does not name stay as they are.",
});

type UnknownRecord = Readonly<Record<string, unknown>>;

const OPTIONS = ["entity", "filter", "sort", "editable", "grants", "expose", "describe"];

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(message: string): never {
  throw new TypeError(`admin.contract: ${message}`);
}

function quoted(names: readonly string[]): string {
  return names.map((name) => `"${name}"`).join(", ");
}

function checkOptions(options: unknown): UnknownRecord & { readonly entity: RowSchema } {
  if (!isRecord(options)) {
    fail("options must be { entity, filter?, sort?, editable?, grants?, expose?, describe? }");
  }
  const unknownKey = Object.keys(options).find((key) => !OPTIONS.includes(key));
  if (unknownKey !== undefined) {
    fail(`unknown option "${unknownKey}"; the options are ${OPTIONS.join(", ")}`);
  }
  if (!isStandardSchema(options.entity)) {
    fail("entity must be the contract's entity schema");
  }
  return options as UnknownRecord & { readonly entity: RowSchema };
}

/** `filter` or `sort`: distinct fields of the entity holding strings, numbers or booleans. */
function checkFields(
  owner: "filter" | "sort",
  names: unknown,
  fields: readonly AdminEntityField[],
): readonly string[] {
  if (names === undefined) {
    return Object.freeze([]);
  }
  const valid =
    Array.isArray(names) &&
    names.every((name) => typeof name === "string") &&
    new Set(names).size === names.length;
  if (!valid) {
    fail(`${owner} must be a list of distinct field names`);
  }
  for (const name of names as string[]) {
    const field = fields.find((candidate) => candidate.name === name);
    if (field === undefined || field.type === "json") {
      fail(`${owner}: "${name}" is not a field of the entity holding strings, numbers or booleans`);
    }
  }
  return Object.freeze([...(names as string[])]);
}

/** `editable`: distinct fields of the entity the kit may write, or `undefined` without it. */
function checkEditable(
  names: unknown,
  fields: readonly AdminEntityField[],
): readonly string[] | undefined {
  if (names === undefined) {
    return undefined;
  }
  const valid =
    Array.isArray(names) &&
    names.every((name) => typeof name === "string") &&
    new Set(names).size === names.length;
  if (!valid) {
    fail("editable must be a list of distinct field names");
  }
  for (const name of names as string[]) {
    if (ADMIN_NEVER_WRITABLE.includes(name)) {
      fail(`editable: "${name}" is never editable; the database sets it`);
    }
    if (!fields.some((field) => field.name === name)) {
      fail(`editable: "${name}" is not a field of the entity`);
    }
  }
  return Object.freeze([...(names as string[])]);
}

function checkGrants(grants: unknown): boolean {
  if (grants !== undefined && typeof grants !== "boolean") {
    fail("grants must be true or false");
  }
  return grants === true;
}

/** The methods the options add: those `expose` names, or all of them (`adminSetGrants` only with `grants`). */
function exposedOf(expose: unknown, grants: boolean): readonly AdminMethodName[] {
  const addable: readonly AdminMethodName[] = grants
    ? [...ADMIN_METHODS, "adminSetGrants"]
    : ADMIN_METHODS;
  if (expose === undefined) {
    return addable;
  }
  if (!grants && Array.isArray(expose) && expose.includes("adminSetGrants")) {
    fail('expose: "adminSetGrants" needs grants: true');
  }
  const valid =
    Array.isArray(expose) &&
    expose.length > 0 &&
    expose.every((name) => addable.some((known) => known === name)) &&
    new Set(expose).size === expose.length;
  if (!valid) {
    fail(`expose must name one or more distinct admin methods: ${quoted(addable)}`);
  }
  return expose as AdminMethodName[];
}

/** The descriptions the options give, each for a method they add. */
function describedOf(names: readonly AdminMethodName[], describe: unknown): UnknownRecord {
  if (describe === undefined) {
    return {};
  }
  if (!isRecord(describe)) {
    fail("describe must map method names to descriptions");
  }
  for (const [name, text] of Object.entries(describe)) {
    if (!names.some((added) => added === name)) {
      fail(`describe names "${name}", which these options do not add`);
    }
    if (typeof text !== "string" || text.length === 0) {
      fail(`describe for "${name}" must be a non-empty string`);
    }
  }
  return describe;
}

/** What every entry is made from: the entity, its fields, and the declared filter and sort fields. */
type SpecBase = Omit<AdminSpec, "method">;

/** The entry of one admin method; `writable` are the fields its writes may set. */
function build(
  name: AdminMethodName,
  base: SpecBase,
  writable: readonly string[],
  describe: string,
): MethodDef {
  const { entity } = base;
  switch (name) {
    case "adminList":
      return query({
        input: adminListInput(base, entity),
        output: adminPageOutput(entity),
        describe,
      });
    case "adminGet":
      return query({ input: idInput(), output: adminRowOutput(entity), describe });
    case "adminCreate":
      return mutation({
        input: adminCreateInput(entity, writable),
        output: adminRowOutput(entity),
        describe,
      });
    case "adminUpdate":
      return mutation({
        input: adminUpdateInput(entity, writable),
        output: adminRowOutput(entity),
        describe,
      });
    case "adminDelete":
      return mutation({ input: idInput(), output: nullOutput(), describe });
    case "adminMeta":
      return query({ input: adminMetaInput(), output: adminMetaOutput(), describe });
    case "adminSubscribers":
      return query({ input: idInput(), output: adminSubscribersOutput(), describe });
    case "adminSetGrants":
      return mutation({ input: adminSetGrantsInput(), output: adminRowOutput(entity), describe });
    default:
      return mutation({ input: idInput(), output: adminSubscribersOutput(), describe });
  }
}

function contract<const O extends AdminContractOptions>(
  options: O & NoInfer<AdminChecks<O>>,
): AdminMethods<O> {
  const checked = checkOptions(options);
  const { entity } = checked;
  const fields = entityFieldsOf(entity, fail);
  const editable = checkEditable(checked.editable, fields);
  const base: SpecBase = Object.freeze({
    entity,
    filter: checkFields("filter", checked.filter, fields),
    sort: checkFields("sort", checked.sort, fields),
    fields,
    editable,
    grants: checkGrants(checked.grants),
  });
  const names = exposedOf(checked.expose, base.grants);
  const described = describedOf(names, checked.describe);
  const writable =
    editable ??
    fields.map((field) => field.name).filter((field) => !ADMIN_NEVER_WRITABLE.includes(field));
  const methods: Record<string, MethodDef> = {};
  for (const name of names) {
    const own = described[name];
    const def = Object.freeze({
      ...build(name, base, writable, typeof own === "string" ? own : DESCRIBE[name]),
      "~admin": name,
    });
    SPECS.set(def, Object.freeze({ ...base, method: name }));
    methods[name] = def;
  }
  return Object.freeze(methods) as unknown as AdminMethods<O>;
}

/**
 * The admin kit's contract half: `admin.contract({ entity, filter?, sort?,
 * editable?, grants?, expose?, describe? })` makes the admin methods, which the server half
 * (`admin.handlers` on `./server`) implements, each open to a service-wide
 * `Admin` grant unless the service says otherwise.
 */
export const admin = Object.freeze({ contract });

export type {
  AdminEntityField,
  AdminFieldConfig,
  AdminFieldType,
  AdminServiceMeta,
  EntityFieldType,
} from "./adminFields";
