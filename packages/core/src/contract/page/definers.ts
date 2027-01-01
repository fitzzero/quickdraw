// `defineContract`, its helpers and the kits' contract halves, as a page has them. A page reads the names of a contract
// and a few facts (`../facts.ts`). The server has checked the same contract when it started, and TypeScript before that, so
// nothing is checked here, and the kits bring no schema of theirs. An app's own schemas stay as they are.

import type { AnyContract } from "../defineContract";
import {
  ADMIN_METHODS,
  CRUD_METHODS,
  PUSH_ADMIN_METHODS,
  PUSH_METHODS,
  SEARCH_DEFAULT_MIN_LENGTH,
  SHARING_METHODS,
} from "../kits/constants";
import { listOf, type MethodDef, type MethodKind } from "../methods";
import { noSchema } from "./notHere";

type Options = Readonly<Record<string, unknown>>;
type Methods = Readonly<Record<string, MethodDef>>;

/**
 * Those of `options` that `names` has. Each one is read by its name, as for the whole contract: a getter of a class counts,
 * and what nobody asked for stays out. One that's `undefined` counts as left out.
 */
const given = (options: Options, ...names: string[]): Options =>
  Object.fromEntries(
    names.flatMap((name) => (options[name] === undefined ? [] : [[name, options[name]]])),
  );

/** A schema that isn't there says so when somebody asks it, and not when the page loads. */
const method = (kind: MethodKind, def: Options): MethodDef =>
  ({ input: noSchema, output: noSchema, ...def, kind }) as unknown as MethodDef;

export const query = (def: Options): MethodDef =>
  method("query", given(def, "input", "output", "describe", "watch"));
export const mutation = (def: Options): MethodDef =>
  method("mutation", given(def, "input", "output", "describe"));

/** Not frozen, so no server takes it (`../../server/wholeContract.ts`). */
export const defineContract = (name: string, def: Options): AnyContract => {
  const parts = [
    "projections",
    "fields",
    "methods",
    "collections",
    "streams",
    "channels",
    "events",
  ];
  return {
    entity: def.entity,
    ...Object.fromEntries(parts.map((part) => [part, def[part] ?? {}])),
    ...given(def, "describe"),
    name,
  } as unknown as AnyContract;
};

/** What a kit's method gives, when that's rows of the entity. */
const ROWS: Options = {
  get: "entity",
  create: "entity",
  update: "entity",
  reorder: "entity",
};
/** The methods of all kits that read. */
const QUERIES: readonly string[] = [
  "get",
  "getMany",
  "list",
  "listShares",
  "listMembers",
  "adminList",
  "adminGet",
  "adminMeta",
  "adminSubscribers",
];

const methodsOf = (names: readonly string[], more: (name: string) => Options): Methods =>
  Object.fromEntries(
    names.map((name) => [name, method(QUERIES.includes(name) ? "query" : "mutation", more(name))]),
  );

export const crud = {
  contract: (options: Options): Methods =>
    methodsOf(
      CRUD_METHODS.filter((name) => options[name] !== undefined && options[name] !== false),
      (name) => ({ output: name === "getMany" ? listOf("entity") : (ROWS[name] ?? noSchema) }),
    ),
};

export const sharing = {
  contract: ({ mode, methods }: Options): Methods =>
    methodsOf(
      (methods as readonly string[] | undefined) ??
        SHARING_METHODS[mode as "acl" | "members"].filter((name) => !name.endsWith("ByName")),
      () => ({}),
    ),
};

export const admin = {
  contract: ({
    grants,
    expose = grants === true ? [...ADMIN_METHODS, "adminSetGrants"] : ADMIN_METHODS,
  }: Options): Methods => methodsOf(expose as readonly string[], (name) => ({ "~admin": name })),
};

export const search = {
  contract: ({ item, scope, minLength = SEARCH_DEFAULT_MIN_LENGTH }: Options): Methods => ({
    search: method("query", { "~search": { item, scope, minLength } }),
  }),
};

export const push = {
  entity: noSchema,
  contract: ({ test, admin: more }: Options = {}): Methods => ({
    ...methodsOf(
      PUSH_METHODS.filter((name) => test !== false || name !== "sendTestPush"),
      () => ({}),
    ),
    ...(more === undefined || more === false
      ? {}
      : admin.contract({ expose: (more as Options).expose ?? PUSH_ADMIN_METHODS })),
  }),
};
