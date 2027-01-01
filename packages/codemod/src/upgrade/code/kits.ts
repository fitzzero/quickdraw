// The kits' methods in an app's code. `...crud.handlers(task, { access })` spreads all
// that the kit made, and an app takes a single one as `kit.get`, as
// `{ ...kit.get, ttlMs }` or out of a pattern, `const { get } = kit`.

import { type CallExpression, Node } from "ts-morph";
import type { UpgradeApp } from "../app";
import { isChoice, usesOf } from "./changes";
import { declarationOf, firstOf } from "./names";
import { coreName } from "./quickdraw";
import { isAround, propertyName, wholeOf } from "./syntax";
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
  if (Node.isPropertyAccessExpression(value)) {
    const [owner, name] = [value.getExpression(), value.getName()];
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

/**
 * Whether something takes the object that `node` stands for as a part of another one: a
 * spread, a list, or a function that gets or gives it. For one that a `const` holds, itself
 * or as a member, that goes for each place that names it.
 */
export function isTakenOn(app: UpgradeApp, node: Node, seen: Set<Node> = new Set()): boolean {
  let whole = node;
  for (let around = node.getParent(); isAround(around) || isChoice(around, whole); ) {
    whole = around;
    around = whole.getParent();
  }
  const parent = whole.getParent();
  if (parent === undefined || seen.has(parent)) {
    return false;
  }
  seen.add(parent);
  if (Node.isVariableDeclaration(parent)) {
    return usesOf(app, parent).some((use) => isTakenOn(app, use, seen));
  }
  if (Node.isPropertyAssignment(parent) || Node.isShorthandPropertyAssignment(parent)) {
    // const methods = { list: { ... } }, and then { ...methods.list }
    const name = propertyName(parent);
    const holder = wholeOf(parent).getParent();
    return (Node.isVariableDeclaration(holder) ? usesOf(app, holder) : []).some((use) => {
      const member = use.getParent();
      const isIt = Node.isPropertyAccessExpression(member) && member.getName() === name;
      return isIt && isTakenOn(app, member, seen);
    });
  }
  return (
    Node.isSpreadAssignment(parent) ||
    Node.isArrayLiteralExpression(parent) ||
    Node.isReturnStatement(parent) ||
    Node.isArrowFunction(parent) ||
    ((Node.isCallExpression(parent) || Node.isNewExpression(parent)) &&
      parent.getExpression() !== whole)
  );
}
