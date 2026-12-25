// Whether an input schema has a key, read from how the schema is written: Zod's
// builders and methods, and the same shapes in Valibot and ArkType. quickdraw reads
// the keys from the schema's JSON Schema when the server starts, which code that
// isn't run can't have.

import { type CallExpression, Node, SyntaxKind } from "ts-morph";
import type { UpgradeApp } from "../app";
import { declarationOf, importedBy, wholeModule } from "./names";
import { coreName } from "./quickdraw";
import { madeBy, optionOf, plain, propertyName, returnOf, textsOf, valueOf } from "./values";

/** `hidden`: the schema is built in a way that this can't read. */
export type Answer = "yes" | "no" | "hidden";

/** The libraries whose builders this knows. */
const LIBRARIES = /^(?:zod|@zod\/mini|valibot|arktype)(?:\/|$)/u;

/** Builders that take an object of keys: `z.object({ ... })`, `type({ ... })`. */
const OBJECTS = new Set(["object", "strictObject", "looseObject", "interface", "type"]);
/** Builders of several schemas, with the arguments that hold them, one or a list of them each. */
const PARTS = new Map([
  ["union", [0]],
  ["intersect", [0]],
  ["intersection", [0, 1]],
  ["discriminatedUnion", [1]],
  ["variant", [1]],
]);
/** Builders around the schema that they take: `v.optional(schema)`, `z.preprocess(fn, schema)`. */
const AROUND = new Set([
  "optional",
  "nullable",
  "nullish",
  "readonly",
  "pipe",
  "preprocess",
  "lazy",
]);
/** Methods that add keys to a schema's own. */
const ADDS = new Set(["extend", "safeExtend", "augment", "merge", "and", "or"]);
/** Methods after which it's no object any more. */
const NO_OBJECT = new Set(["array", "keyof"]);

function anyOf(answers: readonly Answer[]): Answer {
  return answers.find((it) => it === "yes") ?? answers.find((it) => it === "hidden") ?? "no";
}

/** Whether an object of keys, `{ id: z.string(), ...base.shape }`, has `key`. */
function shapeHas(app: UpgradeApp, shape: Node | undefined, key: string, depth: number): Answer {
  const value = valueOf(app, shape);
  if (Node.isPropertyAccessExpression(plain(shape)) && !Node.isObjectLiteralExpression(value)) {
    const access = plain(shape)?.asKindOrThrow(SyntaxKind.PropertyAccessExpression);
    return access?.getName() === "shape"
      ? hasKey(app, access.getExpression(), key, depth)
      : "hidden";
  }
  if (!Node.isObjectLiteralExpression(value)) {
    return "hidden";
  }
  const parts = value.getProperties().map((property): Answer => {
    if (Node.isSpreadAssignment(property)) {
      return shapeHas(app, property.getExpression(), key, depth - 1);
    }
    // ArkType writes a key that can be left out as `"id?"`.
    return propertyName(property).replace(/\?$/u, "") === key ? "yes" : "no";
  });
  return anyOf(parts);
}

/**
 * Whether `declaration` imports a schema library, or a builder of one. When another
 * package hands Zod or Valibot on, it does so by the usual name: `import { z } from "@hono/zod-openapi"`.
 */
function isLibrary(declaration: Node | undefined): boolean {
  const { module, name } = importedBy(declaration) ?? {
    module: wholeModule(declaration) ?? "",
    name: Node.isNamespaceImport(declaration) ? declaration.getName() : "",
  };
  return LIBRARIES.test(module) || ["z", "v"].includes(name);
}

/**
 * A builder of a schema library: `z.object(...)`, or `object(...)` when it's imported by
 * itself. `undefined` for one that isn't known here.
 */
function builtBy(
  app: UpgradeApp,
  name: string,
  args: readonly Node[],
  key: string,
  depth: number,
): Answer | undefined {
  if (OBJECTS.has(name)) {
    return shapeHas(app, args[0], key, depth);
  }
  const parts = PARTS.get(name)?.flatMap((index) => {
    const value = valueOf(app, args[index]);
    return Node.isArrayLiteralExpression(value) ? value.getElements() : [args[index]];
  });
  if (parts !== undefined) {
    return anyOf(parts.map((part) => hasKey(app, part, key, depth)));
  }
  if (!AROUND.has(name)) {
    return undefined;
  }
  const inner = name === "preprocess" ? args[1] : args[0];
  return hasKey(app, name === "lazy" ? returnOf(valueOf(app, inner)) : inner, key, depth);
}

/** A method of a schema: `base.extend({ ... })`, `base.omit({ id: true })`. */
function changedBy(
  app: UpgradeApp,
  call: CallExpression,
  { base, name }: { base: Node; name: string },
  key: string,
  depth: number,
): Answer {
  const [first] = call.getArguments();
  if (NO_OBJECT.has(name)) {
    return "no";
  }
  const own = hasKey(app, base, key, depth);
  if (name === "pick" || name === "omit") {
    const { state } = optionOf(app, first, key);
    const kept = state === (name === "pick" ? "there" : "missing");
    return kept || own === "no" ? own : state === "hidden" ? "hidden" : "no";
  }
  if (!ADDS.has(name)) {
    return own;
  }
  const isShape = Node.isObjectLiteralExpression(valueOf(app, first));
  return anyOf([own, isShape ? shapeHas(app, first, key, depth) : hasKey(app, first, key, depth)]);
}

/** Whether objects of `schema` have `key` at their top level, in any branch of a union. */
export function hasKey(app: UpgradeApp, schema: Node | undefined, key: string, depth = 12): Answer {
  const value = valueOf(app, schema);
  if (!Node.isCallExpression(value) || depth <= 0) {
    return "hidden";
  }
  const callee = plain(value.getExpression());
  const args = value.getArguments();
  if (coreName(app, callee) === "todoSchema") {
    // Without `keys` quickdraw can't see any either.
    const keys = optionOf(app, args[0], "keys");
    const names = keys.state === "there" ? textsOf(app, keys.value) : [];
    return names === undefined ? "hidden" : names.includes(key) ? "yes" : "no";
  }
  // A string, a list, a record and what else a library can build has no keys of its own.
  // Another package's function can give anything.
  const built = (declaration: Node | undefined, name: string): Answer =>
    builtBy(app, name, args, key, depth - 1) ?? (isLibrary(declaration) ? "no" : "hidden");
  if (Node.isIdentifier(callee)) {
    const declaration = declarationOf(app, callee);
    const source = importedBy(declaration);
    return source === undefined
      ? hasKey(app, madeBy(app, value), key, depth - 1)
      : built(declaration, source.name);
  }
  if (!Node.isPropertyAccessExpression(callee)) {
    return "hidden";
  }
  const base = callee.getExpression();
  const name = callee.getName();
  const owner = Node.isIdentifier(base) ? declarationOf(app, base) : undefined;
  return isLibrary(owner)
    ? built(owner, name)
    : changedBy(app, value, { base, name }, key, depth - 1);
}
