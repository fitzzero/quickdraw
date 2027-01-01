// The kits' methods in an app's code. `...crud.handlers(task, { access })` spreads all
// that the kit made, and an app takes a single one as `kit.get` or
// `kit["get"]`, as `{ ...kit.get, ttlMs }` or out of a pattern, `const { get } = kit`.

import { type BindingElement, type CallExpression, Node, type VariableDeclaration } from "ts-morph";
import type { UpgradeApp } from "../app";
import { boxOf, reach, usesOf } from "./changes";
import { declarationOf, firstOf } from "./names";
import { coreName } from "./quickdraw";
import { keyOf, memberIn } from "./syntax";
import {
  optionOf,
  passedTo,
  plain,
  resultOf,
  type Setting,
  setTo,
  shownAs,
  textOf,
  textsOf,
} from "./values";

/** A kit, and its methods. A name in neither list is the contract's own for one of them. */
export interface Kit {
  readonly name: string;
  /** Their input has `id`, and the check of that row is left to their access form. */
  readonly asks: readonly string[];
  /** They check the rows themselves, or take no `id`. */
  readonly rest: readonly string[];
  /** Whether the contract's half can have the method `name`, by the options that it's made with. */
  has(app: UpgradeApp, options: Node | undefined, name: string): boolean;
}

/** Whether `name` is in the list that is the option `list`: all are without it, but the opt-in one. */
function isListed(app: UpgradeApp, options: Node | undefined, list: string, name: string): boolean {
  const names = optionOf(app, options, list);
  return names.state === "missing"
    ? name !== "shareByName"
    : textsOf(app, setTo(names))?.includes(name) !== false;
}

const KITS: readonly Kit[] = [
  {
    name: "crud",
    asks: ["get"],
    rest: [
      ...["list", "getMany", "create", "update", "delete", "reorder"],
      ...["bulkUpdate", "bulkDelete"],
    ],
    has: (app, options, name) => optionOf(app, options, name).state !== "missing",
  },
  { name: "search", asks: [], rest: ["search"], has: () => true },
  {
    name: "sharing",
    asks: ["share", "shareByName", "unshare", "setLevel", "listShares"],
    rest: ["invite", "inviteByName", "remove", "setRole", "listMembers", "leave"],
    has: (app, options, name) =>
      textOf(app, setTo(optionOf(app, options, "mode"))) !== "members" &&
      isListed(app, options, "methods", name),
  },
  {
    name: "admin",
    asks: ["adminGet", "adminUpdate", "adminDelete", "adminSubscribers", "adminReemit"],
    rest: ["adminList", "adminCreate", "adminMeta"],
    has: (app, options, name) => isListed(app, options, "expose", name),
  },
];

/** The two calls of a kit: `crud.contract({ ... })` and `crud.handlers(contract, { ... })`. */
export type Half = "contract" | "handlers";

/** The kit whose half `call` makes. */
export function kitOf(app: UpgradeApp, call: CallExpression, half: Half): Kit | undefined {
  const callee = coreName(app, call.getExpression());
  return KITS.find(({ name }) => callee === `${name}.${half}`);
}

/** One method of what a kit's call made. */
export interface KitMethod {
  readonly kit: Kit;
  readonly call: CallExpression;
  readonly name: string;
}

/** The member `name` of `object`, when a kit's call made that. */
function memberOf(
  app: UpgradeApp,
  object: Node | undefined,
  name: string,
  half: Half,
): KitMethod | undefined {
  const call = resultOf(app, object);
  const kit = Node.isCallExpression(call) ? kitOf(app, call, half) : undefined;
  return Node.isCallExpression(call) && kit !== undefined ? { kit, call, name } : undefined;
}

/** The kit's method that `node` is, under whatever name; `undefined` for anything else. */
export function kitMethodOf(
  app: UpgradeApp,
  node: Node | undefined,
  half: Half = "handlers",
  depth = 6,
): KitMethod | undefined {
  const value = plain(node);
  if (depth === 0) {
    return undefined;
  }
  const member = memberIn(value);
  if (member !== undefined) {
    const { owner, name } = member;
    // Or an object of the app's own has it: `{ read: kit.get }`
    return (
      memberOf(app, owner, name, half) ??
      kitMethodOf(app, setTo(optionOf(app, owner, name)), half, depth - 1)
    );
  }
  const declaration = Node.isIdentifier(value) ? declarationOf(app, value) : undefined;
  if (Node.isVariableDeclaration(declaration)) {
    return kitMethodOf(app, declaration.getInitializer(), half, depth - 1);
  }
  if (!Node.isBindingElement(declaration)) {
    return undefined;
  }
  const variable = declaration.getParent().getParent();
  const name = declaration.getPropertyNameNode()?.getText() ?? declaration.getName();
  return Node.isVariableDeclaration(variable)
    ? memberOf(app, variable.getInitializer(), name, half)
    : undefined;
}

/**
 * The kit's method that something is set to, or that is spread into it, in a function of the
 * app's own too: `{ ...kit.get, ttlMs: 5_000 }`, `cached(kit.get)`.
 */
export function kitMethodIn(app: UpgradeApp, setting: Setting, depth = 6): KitMethod | undefined {
  if (depth === 0) {
    return undefined;
  }
  const passed = passedTo(app, setting);
  const { value, from } = shownAs(app, passed);
  const spreads = Node.isObjectLiteralExpression(value)
    ? value.getProperties().filter((it) => Node.isSpreadAssignment(it))
    : [];
  return (
    kitMethodOf(app, passed.value) ??
    firstOf(spreads.toReversed(), (it) =>
      kitMethodIn(app, { value: it.getExpression(), from }, depth - 1),
    )
  );
}

/** What `holder` calls the object that has the method at `keys`, and the keys that are left from there. */
function namedBy(
  holder: VariableDeclaration | BindingElement,
  keys: readonly string[],
): { readonly name: Node; readonly left: readonly string[] }[] {
  const names = holder.getNameNode();
  if (!Node.isObjectBindingPattern(names)) {
    return [{ name: holder, left: keys }];
  }
  const [key, ...left] = keys;
  return names.getElements().flatMap((it) => {
    // const { get, ...rest } = all: `rest` has the others under the same names
    if (it.getDotDotDotToken() !== undefined) {
      return [{ name: it, left: keys }];
    }
    // const { [name]: method } = all: it can be any of them
    const name = it.getPropertyNameNode();
    const own = Node.isStringLiteral(name) ? name.getLiteralValue() : keyOf(it);
    const isIt = key !== undefined && (own === key || Node.isComputedPropertyName(name));
    return isIt ? namedBy(it, left) : [];
  });
}

/**
 * Whether something takes the object that `node` stands for as a part of another one: a
 * spread, a list, or a function that gets or gives it. For one that a `const` holds, itself
 * or as a member, that goes for each place that names it. With `keys`, it's about the object
 * that these names lead to from `node`: `["list"]` for the `list` of `all`.
 */
export function isTakenOn(
  app: UpgradeApp,
  node: Node,
  keys: readonly string[] = [],
  seen: Set<Node> = new Set(),
): boolean {
  // By the use, not by what holds it: `{ first: cached, second: cached }` has the object twice.
  if (seen.has(node)) {
    return false;
  }
  seen.add(node);
  const { box, keys: outer } = boxOf(node);
  const path = [...outer, ...keys];
  const parent = box.getParent();
  if (Node.isVariableDeclaration(parent)) {
    return namedBy(parent, path).some(({ name, left }) =>
      usesOf(app, name).some((use) => {
        const { top, path: taken } = reach(use);
        const isOnTheWay =
          taken.length <= left.length &&
          taken.every((key, index) => [undefined, left[index]].includes(key));
        return isOnTheWay && isTakenOn(app, top, left.slice(taken.length), seen);
      }),
    );
  }
  if (path.length > 0) {
    // `{ ...all }` has the same methods
    return Node.isSpreadAssignment(parent) && isTakenOn(app, parent, path, seen);
  }
  return (
    Node.isSpreadAssignment(parent) ||
    Node.isArrayLiteralExpression(parent) ||
    Node.isReturnStatement(parent) ||
    Node.isArrowFunction(parent) ||
    ((Node.isCallExpression(parent) || Node.isNewExpression(parent)) &&
      parent.getExpression() !== box)
  );
}
