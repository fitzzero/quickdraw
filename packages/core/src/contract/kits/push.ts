// The push kit's contract half: notifications for somebody who doesn't have the app open (Web Push). `push.contract`
// returns ordinary `mutation` entries to spread into a contract's `methods`:
//
//   export const pushContract = defineContract("pushService", {
//     entity: push.entity,
//     methods: { ...push.contract({ admin: true }) },
//   });
//
// A person's browser says with `subscribePush` where a push to it goes, and takes that back with `unsubscribePush`.
// `sendTestPush` sends one to each of their own browsers, to see that it works (`test: false` leaves it out). With `admin`
// come the admin kit's methods that read and delete what's stored: it needs `entity: push.entity` beside it, the row of
// the table. Without `admin` a contract needs no entity. No admin makes or changes a row, since only a browser has what
// stands in one, so `editable` is the empty list and there is no `adminCreate`.
//
// The server half (`push.service` on `./server`) finds the kit's entries by what they were made for (`pushSpecOf`), and
// the client (`pushOf`, `usePush`) calls them by their names.

import type { RowSchema } from "../defineContract";
import { mutation, type MethodDef, type MutationDef } from "../methods";
import { admin, type AdminChecks, type AdminContractOptions, type AdminMethods } from "./admin";
import { PUSH_ADMIN_METHODS, PUSH_METHODS } from "./constants";
import {
  pushDoneOutput,
  pushEntity,
  sendTestPushInput,
  subscribePushInput,
  testPushOutput,
  unsubscribePushInput,
  type PushDone,
  type PushSubscriptionInput,
  type TestPushResult,
  type UnsubscribePushInput,
} from "./pushSchemas";
import type { KitSchema } from "./schemas";

export { PUSH_ADMIN_METHODS, PUSH_METHODS } from "./constants";

/** The methods of the push kit itself. */
export type PushMethodName = "subscribePush" | "unsubscribePush" | "sendTestPush";

/** The admin kit's methods that the push kit can add. */
export type PushAdminMethodName =
  | "adminList"
  | "adminGet"
  | "adminDelete"
  | "adminMeta"
  | "adminSubscribers"
  | "adminReemit";

/** What an admin may see of the stored subscriptions; each option left out is the kit's own. */
export interface PushAdminOptions {
  /** The contract's entity, when the table has more columns than {@link push}`.entity` knows. */
  readonly entity?: RowSchema;
  /** The fields `adminList` may filter on. Default `["userId"]`. */
  readonly filter?: readonly string[];
  /** The fields `adminList` may sort by; the first is the default order. Default `["createdAt"]`. */
  readonly sort?: readonly string[];
  /** The methods to add. Default: all of {@link PUSH_ADMIN_METHODS}. */
  readonly expose?: readonly PushAdminMethodName[];
  /** Descriptions for people and agents, per method; the admin kit's own for the rest. */
  readonly describe?: { readonly [Name in PushAdminMethodName]?: string };
}

/** `push.contract`'s options. */
export interface PushContractOptions {
  /** Whether a person can send a notification to their own browsers, to see that it works: `sendTestPush`. Default `true`. */
  readonly test?: boolean;
  /**
   * Adds the admin kit's methods over the stored subscriptions, for a contract with `entity: push.entity`: `true`, or what
   * an admin may see of them. Default `false`.
   */
  readonly admin?: boolean | PushAdminOptions;
  /** Descriptions for people and agents, per method of the kit; its own for the rest. */
  readonly describe?: { readonly [Name in PushMethodName]?: string };
}

export type PushSubscribe = MutationDef<KitSchema<PushSubscriptionInput>, KitSchema<PushDone>>;
export type PushUnsubscribe = MutationDef<KitSchema<UnsubscribePushInput>, KitSchema<PushDone>>;
export type PushSendTest = MutationDef<
  KitSchema<Readonly<Record<string, never>> | undefined, undefined>,
  KitSchema<TestPushResult>
>;

/** The entry `push.contract` makes for method `Name`. */
export type PushDefOf<Name extends PushMethodName> = {
  subscribePush: PushSubscribe;
  unsubscribePush: PushUnsubscribe;
  sendTestPush: PushSendTest;
}[Name];

/** What `admin: true` stands for. */
export interface PushAdmin {
  readonly entity: typeof pushEntity;
  readonly filter: readonly ["userId"];
  readonly sort: readonly ["createdAt"];
  readonly expose: readonly PushAdminMethodName[];
}

/** What `admin.contract` gets for the option `admin`: what's left out is the kit's own. */
type AdminOptionsOf<A> = A extends object ? Omit<PushAdmin, keyof A> & A : PushAdmin;

/** The option `admin`, or `never` for a contract without an admin screen. */
type AdminIn<O> = O extends { readonly admin: infer A }
  ? [A] extends [false | undefined]
    ? never
    : Exclude<A, false | undefined>
  : never;

type NamesIn<O> = O extends { readonly test: false }
  ? Exclude<PushMethodName, "sendTestPush">
  : PushMethodName;

/** The entries `push.contract(options)` returns: one per method it adds. */
export type PushMethods<O> = { readonly [Name in NamesIn<O>]: PushDefOf<Name> } & ([
  AdminIn<O>,
] extends [never]
  ? unknown
  : AdminMethods<AdminOptionsOf<AdminIn<O>>>);

/** `filter` and `sort` of `admin` against the entity, which the option types alone cannot state. */
type PushChecks<O> = O extends { readonly admin: infer A extends object }
  ? { readonly admin: AdminChecks<AdminOptionsOf<A>> }
  : unknown;

const SPECS = new WeakMap<object, PushMethodName>();

/** Which method of the push kit `method` is, or `undefined` for any other method. */
export function pushSpecOf(method: unknown): PushMethodName | undefined {
  return typeof method === "object" && method !== null ? SPECS.get(method) : undefined;
}

const DESCRIBE: Readonly<Record<PushMethodName, string>> = Object.freeze({
  subscribePush:
    "Registers one of the caller's browsers for notifications, with the address and the keys that its push service gave it. Only the address of a browser's push service is taken.",
  unsubscribePush: "Takes one of the caller's browsers, by its address, out of the notifications.",
  sendTestPush:
    "Sends a test notification to each of the caller's browsers; answers how many took it.",
});

const BUILD: Readonly<Record<PushMethodName, (describe: string) => MethodDef>> = Object.freeze({
  subscribePush: (describe) =>
    mutation({ input: subscribePushInput(), output: pushDoneOutput(), describe }),
  unsubscribePush: (describe) =>
    mutation({ input: unsubscribePushInput(), output: pushDoneOutput(), describe }),
  sendTestPush: (describe) =>
    mutation({ input: sendTestPushInput(), output: testPushOutput(), describe }),
});

type UnknownRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(message: string): never {
  throw new TypeError(`push.contract: ${message}`);
}

/** `options`, which may have none but `known` in it. `owner` names them in what this says otherwise. */
function checked(owner: string, options: unknown, known: readonly string[]): UnknownRecord {
  if (!isRecord(options)) {
    fail(`${owner} must be { ${known.map((key) => `${key}?`).join(", ")} }`);
  }
  const unknownKey = Object.keys(options).find((key) => !known.includes(key));
  if (unknownKey !== undefined) {
    fail(`${owner}: unknown option "${unknownKey}"; the options are ${known.join(", ")}`);
  }
  return options;
}

/** The admin kit's entries that the option `admin` asks for. */
function adminMethods(option: unknown): Readonly<Record<string, MethodDef>> {
  if (option === undefined || option === false) {
    return {};
  }
  const given =
    option === true
      ? {}
      : checked("admin", option, ["entity", "filter", "sort", "expose", "describe"]);
  const { entity = pushEntity, filter = ["userId"], sort = ["createdAt"], describe } = given;
  const { expose = PUSH_ADMIN_METHODS } = given;
  const other = Array.isArray(expose)
    ? (expose as unknown[]).find((name) => !PUSH_ADMIN_METHODS.some((known) => known === name))
    : undefined;
  if (other !== undefined) {
    fail(
      `admin: expose names "${String(other)}"; an admin reads and deletes what browsers made, with ${PUSH_ADMIN_METHODS.join(", ")}`,
    );
  }
  const options = { entity, filter, sort, expose, editable: [], ...(describe ? { describe } : {}) };
  return admin.contract(options as AdminContractOptions);
}

/** The descriptions the options give, each for a method they add. */
function describedOf(names: readonly PushMethodName[], describe: unknown): UnknownRecord {
  if (describe === undefined) {
    return {};
  }
  const described = checked("describe", describe, names);
  for (const [name, text] of Object.entries(described)) {
    if (text !== undefined && (typeof text !== "string" || text.length === 0)) {
      fail(`describe for "${name}" must be a non-empty string`);
    }
  }
  return described;
}

function contract<const O extends PushContractOptions = Record<never, never>>(
  options?: O & NoInfer<PushChecks<O>>,
): PushMethods<O> {
  const {
    test,
    admin: option,
    describe,
  } = options === undefined ? {} : checked("options", options, ["test", "admin", "describe"]);
  if (test !== undefined && typeof test !== "boolean") {
    fail("test must be true or false");
  }
  if (option !== undefined && typeof option !== "boolean" && !isRecord(option)) {
    fail("admin must be true, false or { entity?, filter?, sort?, expose?, describe? }");
  }
  const names = PUSH_METHODS.filter((name) => test !== false || name !== "sendTestPush");
  const described = describedOf(names, describe);
  const methods: Record<string, MethodDef> = {};
  for (const name of names) {
    const own = described[name];
    const def = BUILD[name](typeof own === "string" ? own : DESCRIBE[name]);
    SPECS.set(def, name);
    methods[name] = def;
  }
  return Object.freeze({ ...methods, ...adminMethods(option) }) as unknown as PushMethods<O>;
}

/**
 * The push kit's contract half: `push.contract({ test?, admin?, describe? })` makes the methods with which a person's
 * browsers ask for notifications, and `push.entity` is the row of the table that keeps them, for a contract with an admin
 * screen. The server half (`push.service` on `./server`) implements them, and its `push.send` tells somebody something.
 *
 * @example
 * export const pushContract = defineContract("pushService", {
 *   entity: push.entity,
 *   methods: { ...push.contract({ admin: true }) },
 * });
 */
export const push = Object.freeze({ contract, entity: pushEntity });
