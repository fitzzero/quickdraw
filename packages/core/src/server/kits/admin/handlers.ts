// `admin.handlers(contract, { access?, displayName?, hiddenFields?,
// editable?, fieldOverrides?, rowless?, grants?, prepare?, onWrite?,
// onCommitted?, transaction? })` (RFC 0003 section 12.4):
// the admin kit's server half.
// It finds the methods `admin.contract` made in the contract and returns an
// implementation of each, to spread into `defineService`'s `methods`:
//
//   export const taskService = qd.defineService(task, {
//     model: "task",
//     access: inherit({ from: project, via: "projectId" }),
//     methods: {
//       ...admin.handlers(task, { displayName: "Tasks", hiddenFields: ["internalNotes"] }),
//       rename: { access: { entry: "Moderate" }, handler: ... },
//     },
//   });
//
// Every method runs under `{ service: "Admin" }` unless `access` gives
// another: the caller's service-wide grant must be `Admin`, and a row-level
// `Admin` (the row's owner, say) is refused. That replaces the nine-key
// access block 4.1 apps repeated for `installAdminMethods`. `adminMeta`'s
// answer is worked out here, once (`meta.ts`). The handlers find their
// service through the call, so `defineService` refuses a service without a
// model, or one of another contract. On a service with an access policy, it
// also refuses a method on one row (`adminGet`, `adminUpdate`,
// `adminDelete`) given a form that checks no row below `Admin` (`{ service:
// "Moderate" }`, `"authenticated"`) unless `rowless` names it, since such a
// method reaches any row by its id.
//
// `grants: true` (a users service) shows and writes the entity's grants
// field, hidden by default (`serviceAccess`, `service_access`, or the column
// `auth.serviceAccessSource` names on the service's model, whatever its
// name: the 5.1 audit's ADMIN-2), so an admin screen can edit grants through
// `adminUpdate`; only a caller whose own service-wide grant is `Admin` reads
// or writes it, whatever `access` says. The write goes through the tracked
// client, so with `auth.serviceAccessSource` naming that column the user's
// open sockets get the new grants on every node, as for any grant change.
// `adminSetGrants` (`admin.contract({ grants: true })`, which needs it here
// too) changes single rights instead of the whole set (`setGrants.ts`).
// Only the server knows that column, so the fields are worked out once per
// column (`fieldsFor`), first without one here, so a bad option still fails
// in `admin.handlers`; `createDispatcher` checks the server's column
// (`checkWhenServed`), so a clash with it fails when the server is made,
// never on a call, and so does `grants: true` on an entity without a grants
// field.
//
// `prepare` runs in one transaction with each write, before it: it may add
// column values the write sets, and its tracked writes record what a
// database cascade would delete unseen. `onWrite` runs in the same
// transaction, after the write, before it commits; `onCommitted` (finding
// F6.5) once it has, in a detached unit of work, a throw logged: what must
// wait until an edit is durable (a game applying an edited definition) goes
// there (`rows.ts`). `prepare` and `onWrite` run `checked`, as a handler's
// statements are. `transaction` sets that transaction's time limits
// (`timeoutMs`, `maxWaitMs`), for a large cascade `prepare` writes; it is
// refused without a hook, which opens no transaction, unless the kit has
// `adminSetGrants`, which always writes in one.

import type { AnyContract } from "../../../contract/defineContract";
import { admin as contractHalf, adminSpecOf, type AdminSpec } from "../../../contract/kits/admin";
import { accessFormProblem } from "../../access/forms";
import type { AccessForm } from "../../access/types";
import {
  checkWhenDefined,
  checkWhenServed,
  dependsOnCaller,
  markGrantsEditor,
  type AnyService,
  type ServedContext,
  isWholeContract,
  NEEDS_WHOLE_CONTRACT,
} from "../../service";
import { relationKeysOf } from "../columns";
import { kitEntry, rowlessMethods } from "../rowless";
import { adminFieldsOf, grantsColumnFor, type AdminFields } from "./meta";
import { ADMIN_DEFAULT_ACCESS, handlerOf } from "./methods";
import type {
  AdminAccess,
  AdminContract,
  AdminHandlersOptions,
  AdminImplementations,
  AdminOnCommitted,
  AdminOnWrite,
  AdminPrepare,
  AdminTransactionOptions,
} from "./types";

type UnknownRecord = Readonly<Record<string, unknown>>;

type Empty = Record<never, never>;

const OPTION_KEYS: readonly string[] = [
  "access",
  "displayName",
  "hiddenFields",
  "editable",
  "fieldOverrides",
  "rowless",
  "grants",
  "prepare",
  "onWrite",
  "onCommitted",
  "transaction",
];

/** The longest delay a timer honors: Node and browsers run a longer one at once. */
const MAX_TIMER_MS = 2_147_483_647;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(message: string): never {
  throw new TypeError(`admin.handlers: ${message}`);
}

/** The admin kit's methods in the contract, with what each was made for; at least one. */
function kitMethods(contract: unknown): [string, AdminSpec][] {
  if (!isWholeContract(contract)) {
    fail(NEEDS_WHOLE_CONTRACT);
  }
  const found: [string, AdminSpec][] = [];
  for (const [name, def] of Object.entries(contract.methods)) {
    const spec = adminSpecOf(def);
    if (spec !== undefined) {
      found.push([name, spec]);
    }
  }
  if (found.length === 0) {
    fail(`${String(contract.name)} has no method admin.contract made`);
  }
  if (found.some(([, spec]) => spec.entity !== contract.entity)) {
    fail(
      `admin.contract was given another schema than ${String(contract.name)}'s entity: pass the contract's entity schema`,
    );
  }
  return found;
}

function checkOptions(options: unknown): UnknownRecord {
  if (options === undefined) {
    return {};
  }
  if (!isRecord(options)) {
    fail(
      "options must be { access?, displayName?, hiddenFields?, editable?, fieldOverrides?, rowless?, grants?, prepare?, onWrite?, onCommitted?, transaction? }",
    );
  }
  const unknownKey = Object.keys(options).find((key) => !OPTION_KEYS.includes(key));
  if (unknownKey !== undefined) {
    fail(`options has an unknown key "${unknownKey}"; the options are ${OPTION_KEYS.join(", ")}`);
  }
  return options;
}

/**
 * `transaction`'s time limits, checked: positive numbers of milliseconds a
 * timer honors, given with a hook or `adminSetGrants` (without either the kit opens no
 * transaction).
 */
function checkTransaction(
  transaction: unknown,
  hooks: Readonly<Record<string, unknown>>,
  setsGrants: boolean,
): AdminTransactionOptions | undefined {
  if (transaction === undefined) {
    return undefined;
  }
  if (!isRecord(transaction)) {
    fail("transaction must be { timeoutMs?, maxWaitMs? }");
  }
  const unknownKey = Object.keys(transaction).find(
    (key) => key !== "timeoutMs" && key !== "maxWaitMs",
  );
  if (unknownKey !== undefined) {
    fail(`transaction has an unknown key "${unknownKey}"; it takes timeoutMs and maxWaitMs`);
  }
  for (const key of ["timeoutMs", "maxWaitMs"]) {
    const value = transaction[key];
    // A comparison is false for NaN, so this refuses it with the rest.
    if (value !== undefined && !(typeof value === "number" && value > 0 && value <= MAX_TIMER_MS)) {
      fail(`transaction.${key} must be a positive number of milliseconds, at most ${MAX_TIMER_MS}`);
    }
  }
  if (!setsGrants && Object.values(hooks).every((hook) => hook === undefined)) {
    fail(
      "transaction sets the time limits of the transaction the kit writes in with prepare, onWrite or onCommitted; give one of them, or leave transaction out",
    );
  }
  return Object.freeze({ ...transaction }) as AdminTransactionOptions;
}

/** The forms `access` gives, each for one of the kit's methods. */
function checkAccess(access: unknown, names: readonly string[]): UnknownRecord {
  if (access === undefined) {
    return {};
  }
  if (!isRecord(access)) {
    fail("access must map the kit's methods to access forms");
  }
  for (const [name, form] of Object.entries(access)) {
    if (!names.includes(name)) {
      fail(`access names "${name}", which is not a method admin.contract made`);
    }
    const problem = form === undefined ? undefined : accessFormProblem(form);
    if (problem !== undefined) {
      fail(`access for "${name}" ${problem}`);
    }
  }
  return access;
}

/** The `editable` list `admin.contract` was given for the kit's methods: at most one. */
function contractEditable(
  contract: AnyContract,
  specs: readonly AdminSpec[],
): readonly string[] | undefined {
  const lists = new Map<string, readonly string[]>();
  for (const { editable } of specs) {
    if (editable !== undefined) {
      lists.set([...editable].sort().join("\u0000"), editable);
    }
  }
  if (lists.size > 1) {
    fail(
      `admin.contract was given two editable lists for ${contract.name}: give its write methods one`,
    );
  }
  return [...lists.values()][0];
}

/** The kit's fields across its methods (every method's declared filter and sort fields), for a grants column. */
function fieldsOf(
  contract: AnyContract,
  kit: readonly [string, AdminSpec][],
  options: UnknownRecord,
  grantsColumn: string | undefined,
): AdminFields {
  const specs = kit.map(([, spec]) => spec);
  const [first] = specs;
  const spec = {
    fields: first?.fields ?? [],
    filter: [...new Set(specs.flatMap((one) => one.filter))],
    sort: [...new Set(specs.flatMap((one) => one.sort))],
    editable: contractEditable(contract, specs),
  };
  return adminFieldsOf(
    contract.name,
    spec,
    {
      displayName: options.displayName,
      hiddenFields: options.hiddenFields,
      editable: options.editable,
      fieldOverrides: options.fieldOverrides,
      grants: options.grants,
      ...(grantsColumn === undefined ? {} : { grantsColumn }),
    },
    fail,
  );
}

/** The kit's fields per grants column, worked out once each; none for the column-less ones. */
function fieldsByColumn(
  contract: AnyContract,
  kit: readonly [string, AdminSpec][],
  options: UnknownRecord,
): (grantsColumn: string | undefined) => AdminFields {
  const byColumn = new Map<string, AdminFields>();
  return (grantsColumn) => {
    let fields = byColumn.get(grantsColumn ?? "");
    if (fields === undefined) {
      fields = fieldsOf(contract, kit, options, grantsColumn);
      byColumn.set(grantsColumn ?? "", fields);
    }
    return fields;
  };
}

/**
 * Why a server cannot serve the kit (`checkWhenServed`): an option that
 * clashes with its grants column on the service's model, or `grants: true`
 * on an entity with no grants field, or with two of which the server names
 * neither, where `adminSetGrants` writes one.
 */
function servedProblemOf(
  fieldsFor: (grantsColumn: string | undefined) => AdminFields,
  { grants, setsGrants }: { readonly grants: boolean; readonly setsGrants: boolean },
  { service, grantsSource }: ServedContext,
): string | undefined {
  const column = grantsColumnFor(service.model, grantsSource);
  let fields: AdminFields;
  try {
    fields = fieldsFor(column);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  if (grants && fields.grants.size === 0) {
    const named =
      column === undefined
        ? `auth.serviceAccessSource names no column of model "${service.model ?? ""}"`
        : `the entity has no field "${column}", the column auth.serviceAccessSource names`;
    return `grants: true needs a grants field: the entity has no serviceAccess or service_access field, and ${named}`;
  }
  if (
    setsGrants &&
    fields.grants.size > 1 &&
    (column === undefined || !fields.grants.has(column))
  ) {
    return `adminSetGrants writes one grants field, and the entity has ${[...fields.grants].join(" and ")}: name the one that counts as auth.serviceAccessSource`;
  }
  return undefined;
}

/**
 * Why a service cannot run the admin kit's handlers made for `contract`: a
 * service of another contract, one without a model, or one where `editable`
 * or a `fieldOverrides` entry makes a relation of the model editable (the
 * kit writes column values only).
 */
function serviceProblem(
  service: AnyService,
  contract: AnyContract,
  fields: AdminFields,
): string | undefined {
  if (service.contract !== contract) {
    return `its admin kit handlers were made for another contract; pass ${service.name}'s own contract to admin.handlers`;
  }
  if (service.model === undefined) {
    return "the admin kit reads and writes the service's rows: declare its model";
  }
  const relations = relationKeysOf(service);
  const relation = [...fields.named].find((name) => relations.has(name));
  return relation === undefined
    ? undefined
    : `"${relation}" is a relation of ${service.name}'s model (a projection selects it with a nested select): the admin kit writes column values only; leave it out of editable and fieldOverrides`;
}

function handlers<C extends AnyContract, const A extends AdminAccess<C> = Empty, Db = unknown>(
  contract: C & NoInfer<AdminContract<C>>,
  options?: AdminHandlersOptions<C, A, Db>,
): AdminImplementations<C, A, Db> {
  const kit = kitMethods(contract);
  const checked = checkOptions(options);
  const names = kit.map(([name]) => name);
  const access = checkAccess(checked.access, names);
  const rowless = rowlessMethods(checked.rowless, names, fail);
  const fieldsFor = fieldsByColumn(contract, kit, checked);
  // Without a grants column now, so an option that names no field still fails here.
  const fields = fieldsFor(undefined);
  if (checked.grants !== true && kit.some(([, spec]) => spec.grants)) {
    fail("admin.contract({ grants: true }) needs grants: true here too");
  }
  const setsGrants = kit.some(([, spec]) => spec.method === "adminSetGrants");
  const { prepare, onWrite, onCommitted } = checked;
  if (prepare !== undefined && typeof prepare !== "function") {
    fail("prepare must be a function of (call, ctx, db)");
  }
  if (onWrite !== undefined && typeof onWrite !== "function") {
    fail("onWrite must be a function of (write, ctx, db)");
  }
  if (onCommitted !== undefined && typeof onCommitted !== "function") {
    fail("onCommitted must be a function of (write, ctx)");
  }
  const hooks = {
    prepare: prepare as AdminPrepare | undefined,
    onWrite: onWrite as AdminOnWrite | undefined,
    onCommitted: onCommitted as AdminOnCommitted | undefined,
  };
  const transaction = checkTransaction(checked.transaction, hooks, setsGrants);
  const entries: Record<string, object> = {};
  for (const [name, spec] of kit) {
    const form = (access[name] as AccessForm | undefined) ?? ADMIN_DEFAULT_ACCESS;
    const handler = handlerOf({ spec, fieldsFor, form, transaction, ...hooks });
    checkWhenDefined(handler, (service) => serviceProblem(service, contract, fields));
    checkWhenServed(handler, (served) =>
      servedProblemOf(fieldsFor, { grants: checked.grants === true, setsGrants }, served),
    );
    if (checked.grants === true) {
      // `createServer` warns when no `auth.serviceAccessSource` says where these grants live.
      markGrantsEditor(handler);
    }
    if (spec.method === "adminList" || spec.method === "adminGet") {
      // Fields above the caller's grant are left out of their rows (`adminCall`).
      dependsOnCaller(handler);
    }
    entries[name] = kitEntry(name, form, handler, rowless);
  }
  return Object.freeze(entries) as AdminImplementations<C, A, Db>;
}

/**
 * The admin kit: `admin.handlers(contract, { access?, displayName?,
 * hiddenFields?, editable?, fieldOverrides?, rowless?, grants?, prepare?,
 * onWrite?, onCommitted?, transaction? })` implements the methods
 * `admin.contract` made in `contract`, each open to a service-wide `Admin`
 * grant unless `access` gives another form. `admin.contract` is here too,
 * for server code; a shared package imports it from the root export.
 */
export const admin = Object.freeze({ contract: contractHalf.contract, handlers });
