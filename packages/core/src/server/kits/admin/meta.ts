// What `adminMeta` answers (RFC 0003 section 12.4), worked out once when the
// handlers are made: the entity's fields as the contract half read them from
// its JSON Schema (`contract/kits/adminFields.ts`), configured for an admin
// screen as 4.1's `zodToAdminFields` configured them
// (4.1 `src/server/utils/zodToAdminFields.ts:138-265`):
//
// - hidden fields are left out: 4.1's `acl`, `serviceAccess` and
//   `service_access`, the column `auth.serviceAccessSource` names on the
//   service's model whatever its name (`grantsColumn`; the 5.1 audit's
//   ADMIN-2), and those `hiddenFields` names; `grants: true` shows and
//   writes the entity's grants field instead (`serviceAccess`,
//   `service_access` or that column), for callers with a service-wide
//   `Admin` grant only (`runtime.ts`), marked `kind: "grants"` so a screen
//   with a grants editor of its own finds it without its name (finding F5.5
//   of the quickdraw-chat migration). The column is known only to the
//   server, so the handlers work their fields out once per column
//   (`handlers.ts`), and the dispatcher checks them when it is made;
// - `id`, `createdAt` and `updatedAt` come first with 4.1's fixed
//   configurations ("ID", "Created At", "Updated At"; `updatedAt` stays out
//   of the table), then the other fields in the schema's order;
// - a label is the field's name in words (`assigneeId` is "Assignee Id");
// - `id` and the timestamps are not editable; JSON fields stay out of the
//   table;
// - `sortable` and `filterable` are the fields the contract declares for
//   `adminList`. 4.1 marked every field but JSON ones sortable, and sorted by
//   whatever a caller sent;
// - `nullable` is whether the entity schema takes `null` for the field, `id`
//   and the timestamps too, so a form knows what to send for an emptied one;
// - `fieldOverrides` changes the rest, but cannot make `id` or a timestamp
//   editable; `showInForm: false` keeps a field out of a generic form;
// - `editable` (finding R1.4 of the 5.0.0 review), or the list
//   `admin.contract` was given, names the only fields that are editable:
//   every other field is not, before the kit's writes are told which fields
//   they refuse, so `adminMeta`, a generic form and the writes agree. An
//   override may not say otherwise about a field it names or leaves out.
//
// It also says which fields the kit's writes refuse: the hidden ones and
// those that are not editable.

import {
  ADMIN_FIELD_TYPES,
  ADMIN_NEVER_WRITABLE,
  type AdminEntityField,
  type AdminFieldConfig,
  type AdminServiceMeta,
} from "../../../contract/kits/adminFields";
import type { AdminSpec } from "../../../contract/kits/admin";
import { modelKey } from "../../storage";

/** Fields 4.1 always hid from admin screens (4.1 `src/server/utils/zodToAdminFields.ts:12`). */
export const ADMIN_HIDDEN_FIELDS: readonly string[] = Object.freeze([
  "acl",
  "serviceAccess",
  "service_access",
]);

/**
 * The fields a user's service-wide grants live in, besides the column
 * `auth.serviceAccessSource` names on the service's model. Hidden unless
 * `admin.handlers(contract, { grants: true })`; then shown and written, but
 * only to callers whose own service-wide grant on the service is `Admin`.
 */
export const ADMIN_GRANT_FIELDS: readonly string[] = Object.freeze([
  "serviceAccess",
  "service_access",
]);

/** The keys `fieldOverrides` may set. */
const OVERRIDE_KEYS: readonly string[] = Object.freeze([
  "type",
  "label",
  "required",
  "nullable",
  "editable",
  "showInTable",
  "showInForm",
  "enumValues",
  "relationService",
]);

/** 4.1's configurations of the row's key and timestamps (`zodToAdminFields.ts:217-247`). */
const DEFAULT_FIELDS: Readonly<Record<string, Omit<AdminFieldConfig, "sortable" | "filterable">>> =
  Object.freeze({
    id: {
      name: "id",
      type: "string",
      label: "ID",
      required: true,
      editable: false,
      showInTable: true,
    },
    createdAt: {
      name: "createdAt",
      type: "date",
      label: "Created At",
      required: true,
      editable: false,
      showInTable: true,
    },
    updatedAt: {
      name: "updatedAt",
      type: "date",
      label: "Updated At",
      required: true,
      editable: false,
      showInTable: false,
    },
  });

type UnknownRecord = Readonly<Record<string, unknown>>;

/** Fails the handlers being made, with a message. */
export type MetaFailure = (message: string) => never;

/** What the handlers' options say about the entity's fields, checked. */
export interface MetaOptions {
  readonly displayName: unknown;
  readonly hiddenFields: unknown;
  readonly editable?: unknown;
  readonly fieldOverrides: unknown;
  readonly grants?: unknown;
  /** The column `auth.serviceAccessSource` names on the service's model: a grants field whatever its name. */
  readonly grantsColumn?: string;
}

/** The names a grants field may have: `ADMIN_GRANT_FIELDS`, and the server's grants column. */
function grantNamesOf(column: string | undefined): readonly string[] {
  return column === undefined || ADMIN_GRANT_FIELDS.includes(column)
    ? ADMIN_GRANT_FIELDS
    : [...ADMIN_GRANT_FIELDS, column];
}

/**
 * The column `auth.serviceAccessSource` (`source`) names when its model is
 * `model`, the service's: the admin kit's grants field there.
 */
export function grantsColumnFor(
  model: string | undefined,
  source: { readonly model: string; readonly column: string } | undefined,
): string | undefined {
  const same = model !== undefined && source !== undefined;
  return same && modelKey(source.model) === modelKey(model) ? source.column : undefined;
}

/** `adminMeta`'s answer, and the fields the kit's reads and writes leave alone. */
export interface AdminFields {
  readonly meta: AdminServiceMeta;
  /** The fields the kit leaves out of every row and refuses to write. */
  readonly hidden: ReadonlySet<string>;
  /**
   * The fields shown but not written: `id`, the timestamps, those an
   * override made read-only, and those `editable` leaves out.
   */
  readonly readOnly: ReadonlySet<string>;
  /**
   * With `grants: true`, the grant fields the kit shows and writes: only for
   * callers whose service-wide grant on the service is `Admin`. Empty
   * otherwise (they are hidden).
   */
  readonly grants: ReadonlySet<string>;
  /**
   * The fields an `editable` list (either half) or a `fieldOverrides` entry
   * with `editable: true` names: none may be a relation of the service's
   * model, which `admin.handlers` checks once the service is defined.
   */
  readonly named: ReadonlySet<string>;
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A field's name in words: "createdAt" is "Created At", "user_id" is "User Id" (4.1's `toLabel`). */
export function labelOf(name: string): string {
  return name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** A service's name for people: "taskService" is "Tasks" (4.1's `toDisplayName`). */
export function displayNameOf(serviceName: string): string {
  const words = serviceName
    .replace(/Service$/i, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (letter) => letter.toUpperCase());
  return `${words}s`;
}

function checkDisplayName(displayName: unknown, serviceName: string, fail: MetaFailure): string {
  if (displayName === undefined) {
    return displayNameOf(serviceName);
  }
  if (typeof displayName !== "string" || displayName.length === 0) {
    fail("displayName must be a non-empty string");
  }
  return displayName;
}

/**
 * The grant fields `grants: true` shows: those of the entity's fields named
 * `grantNames`, possibly none (the dispatcher refuses that, once it knows
 * the server's grants column: `handlers.ts`).
 */
function checkGrants(
  grants: unknown,
  [names, grantNames]: readonly [readonly string[], readonly string[]],
  fail: MetaFailure,
): ReadonlySet<string> {
  if (grants === undefined || grants === false) {
    return new Set();
  }
  if (grants !== true) {
    fail("grants must be true or false");
  }
  return new Set(grantNames.filter((name) => names.includes(name)));
}

/**
 * The fields hidden: 4.1's defaults and the server's grants column but the
 * grant fields `grants: true` shows, and `hiddenFields`, which must name
 * fields of the entity but `id`.
 */
function checkHidden(
  hiddenFields: unknown,
  [names, grantNames]: readonly [readonly string[], readonly string[]],
  grants: ReadonlySet<string>,
  fail: MetaFailure,
): ReadonlySet<string> {
  const defaults = [...new Set([...ADMIN_HIDDEN_FIELDS, ...grantNames])].filter(
    (name) => !grants.has(name),
  );
  if (hiddenFields === undefined) {
    return new Set(defaults);
  }
  const valid =
    Array.isArray(hiddenFields) &&
    hiddenFields.every((name) => typeof name === "string") &&
    new Set(hiddenFields).size === hiddenFields.length;
  if (!valid) {
    fail("hiddenFields must be a list of distinct field names");
  }
  for (const name of hiddenFields as string[]) {
    if (name === "id" || !names.includes(name)) {
      fail(`hiddenFields: "${name}" is not a field of the entity that can be hidden`);
    }
    if (grants.has(name)) {
      fail(
        `hiddenFields: "${name}" holds the grants that grants: true shows; leave one of them out`,
      );
    }
  }
  return new Set([...defaults, ...(hiddenFields as string[])]);
}

function overrideProblem(override: UnknownRecord): string | undefined {
  const unknownKey = Object.keys(override).find((key) => !OVERRIDE_KEYS.includes(key));
  if (unknownKey !== undefined) {
    return `has an unknown key "${unknownKey}"; the keys are ${OVERRIDE_KEYS.join(", ")}`;
  }
  const { type, label, enumValues, relationService } = override;
  const flags = ["required", "nullable", "editable", "showInTable", "showInForm"].filter(
    (key) => override[key] !== undefined && typeof override[key] !== "boolean",
  );
  if (flags.length > 0) {
    return `${flags.join(", ")} must be true or false`;
  }
  const text = (value: unknown): boolean =>
    value === undefined || (typeof value === "string" && value.length > 0);
  const enumOk =
    enumValues === undefined ||
    (Array.isArray(enumValues) && enumValues.every((value) => typeof value === "string"));
  const typeOk = type === undefined || ADMIN_FIELD_TYPES.some((known) => known === type);
  return text(label) && text(relationService) && enumOk && typeOk
    ? undefined
    : "has a type, label, enumValues or relationService of the wrong kind";
}

/** The overrides, per field of the entity that is not hidden. */
function checkOverrides(
  fieldOverrides: unknown,
  names: readonly string[],
  hidden: ReadonlySet<string>,
  fail: MetaFailure,
): Readonly<Record<string, UnknownRecord>> {
  if (fieldOverrides === undefined) {
    return {};
  }
  if (!isRecord(fieldOverrides)) {
    fail("fieldOverrides must map field names to configuration changes");
  }
  for (const [name, override] of Object.entries(fieldOverrides)) {
    if (!names.includes(name) || hidden.has(name)) {
      fail(`fieldOverrides: "${name}" is not a field of the entity the kit shows`);
    }
    const problem = isRecord(override) ? overrideProblem(override) : "must be an object";
    if (problem !== undefined) {
      fail(`fieldOverrides for "${name}" ${problem}`);
    }
    if ((override as UnknownRecord).editable === true && ADMIN_NEVER_WRITABLE.includes(name)) {
      fail(`fieldOverrides: "${name}" is never editable; the database sets it`);
    }
  }
  return fieldOverrides as Readonly<Record<string, UnknownRecord>>;
}

function quoted(names: readonly string[]): string {
  return names.map((name) => `"${name}"`).join(", ");
}

/**
 * The fields `editable` names, or the list `admin.contract` was given
 * (`declared`) when it names none: each a field the kit shows, never `id` or
 * a timestamp. Given in both halves, the two must name the same fields.
 * `undefined` when neither half gives a list.
 */
function checkEditable(
  editable: unknown,
  declared: readonly string[] | undefined,
  shown: (name: string) => boolean,
  fail: MetaFailure,
): ReadonlySet<string> | undefined {
  const named = (label: string, list: readonly string[]): ReadonlySet<string> => {
    for (const name of list) {
      if (ADMIN_NEVER_WRITABLE.includes(name)) {
        fail(`${label}: "${name}" is never editable; the database sets it`);
      }
      if (!shown(name)) {
        fail(`${label}: "${name}" is not a field of the entity the kit shows`);
      }
    }
    return new Set(list);
  };
  if (editable === undefined) {
    return declared === undefined ? undefined : named("admin.contract's editable", declared);
  }
  const valid =
    Array.isArray(editable) &&
    editable.every((name) => typeof name === "string") &&
    new Set(editable).size === editable.length;
  if (!valid) {
    fail("editable must be a list of distinct field names");
  }
  const list = named("editable", editable as string[]);
  if (
    declared !== undefined &&
    (declared.length !== list.size || !declared.every((name) => list.has(name)))
  ) {
    fail(
      `editable names ${quoted(editable as string[])}, but admin.contract was given ${quoted(declared)}: give both halves the same fields`,
    );
  }
  return list;
}

/** Refuses an override whose `editable` says otherwise than the `editable` list: two sources of truth. */
function checkAgreement(
  overrides: Readonly<Record<string, UnknownRecord>>,
  editable: ReadonlySet<string> | undefined,
  fail: MetaFailure,
): void {
  if (editable === undefined) {
    return;
  }
  for (const [name, override] of Object.entries(overrides)) {
    if (override.editable === true && !editable.has(name)) {
      fail(
        `fieldOverrides: "${name}" is editable: true, which editable leaves out; name it in editable instead`,
      );
    }
    if (override.editable === false && editable.has(name)) {
      fail(
        `fieldOverrides: "${name}" is editable: false, which editable names; leave it out of editable instead`,
      );
    }
  }
}

/** One field's configuration, before overrides; a grant field `grants: true` shows is marked. */
function derived(
  field: AdminEntityField,
  grants: ReadonlySet<string>,
): Omit<AdminFieldConfig, "sortable" | "filterable"> {
  const fixed = Object.hasOwn(DEFAULT_FIELDS, field.name) ? DEFAULT_FIELDS[field.name] : undefined;
  if (fixed !== undefined) {
    return { ...fixed, nullable: field.nullable };
  }
  return {
    name: field.name,
    type: field.type,
    label: labelOf(field.name),
    required: field.required,
    nullable: field.nullable,
    editable: !ADMIN_NEVER_WRITABLE.includes(field.name),
    showInTable: field.type !== "json",
    ...(field.enumValues === undefined ? {} : { enumValues: field.enumValues }),
    ...(grants.has(field.name) ? { kind: "grants" as const } : {}),
  };
}

/** The fields in an admin screen's order: `id`, `createdAt` and `updatedAt` first. */
function ordered(fields: readonly AdminEntityField[]): AdminEntityField[] {
  const first = Object.keys(DEFAULT_FIELDS).flatMap((name) =>
    fields.filter((field) => field.name === name),
  );
  return [...first, ...fields.filter((field) => !first.includes(field))];
}

function frozenConfig(config: AdminFieldConfig): AdminFieldConfig {
  const { enumValues } = config;
  return Object.freeze(
    enumValues === undefined ? config : { ...config, enumValues: Object.freeze([...enumValues]) },
  );
}

/**
 * `adminMeta`'s answer for a service, and the fields its reads and writes
 * leave alone, from what the contract half read of the entity (`spec`) and
 * the handlers' options. Fails through `fail` for options that name no field
 * of the entity, would make `id` or a timestamp editable, hide a field
 * `adminList` filters or sorts on (a filter on it would tell what it holds),
 * or give two answers to whether a field is editable.
 */
export function adminFieldsOf(
  serviceName: string,
  spec: Pick<AdminSpec, "fields" | "filter" | "sort"> & Partial<Pick<AdminSpec, "editable">>,
  options: MetaOptions,
  fail: MetaFailure,
): AdminFields {
  const names = spec.fields.map((field) => field.name);
  const grantNames = grantNamesOf(options.grantsColumn);
  const grants = checkGrants(options.grants, [names, grantNames], fail);
  const hidden = checkHidden(options.hiddenFields, [names, grantNames], grants, fail);
  const listed = [...spec.filter, ...spec.sort].find((name) => hidden.has(name));
  if (listed !== undefined) {
    fail(`"${listed}" is hidden, so adminList may not filter or sort on it`);
  }
  const overrides = checkOverrides(options.fieldOverrides, names, hidden, fail);
  const editable = checkEditable(
    options.editable,
    spec.editable,
    (name) => names.includes(name) && !hidden.has(name),
    fail,
  );
  checkAgreement(overrides, editable, fail);
  const fields = ordered(spec.fields)
    .filter((field) => !hidden.has(field.name))
    .map((field) =>
      frozenConfig({
        ...derived(field, grants),
        ...overrides[field.name],
        ...(editable === undefined ? {} : { editable: editable.has(field.name) }),
        sortable: spec.sort.includes(field.name),
        filterable: spec.filter.includes(field.name),
      }),
    );
  const meta: AdminServiceMeta = Object.freeze({
    serviceName,
    displayName: checkDisplayName(options.displayName, serviceName, fail),
    fields: Object.freeze(fields),
  });
  const readOnly = new Set(fields.filter((field) => !field.editable).map((field) => field.name));
  const named = new Set([
    ...(editable ?? []),
    ...Object.entries(overrides)
      .filter(([, override]) => override.editable === true)
      .map(([name]) => name),
  ]);
  return Object.freeze({ meta, hidden, readOnly, grants, named });
}

/**
 * `meta` with the fields `readOnly` names shown as not editable: the
 * relations of the service's model, which the kit never writes. `meta`
 * itself when none of its fields is one.
 */
export function withReadOnlyFields(
  meta: AdminServiceMeta,
  readOnly: ReadonlySet<string>,
): AdminServiceMeta {
  if (!meta.fields.some((field) => readOnly.has(field.name) && field.editable)) {
    return meta;
  }
  const fields = meta.fields.map((field) =>
    readOnly.has(field.name) && field.editable
      ? frozenConfig({ ...field, editable: false })
      : field,
  );
  return Object.freeze({ ...meta, fields: Object.freeze(fields) });
}
