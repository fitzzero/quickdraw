// What an expression in the app's code is, as far as the code shows it: an object
// that is written in the call, one that a `const` holds, or one that another file
// exports. And whether such an object has an option. Where the code doesn't show it,
// the answer says so, because a note then has to name the place all the same.

import {
  type ArrowFunction,
  type CallExpression,
  type FunctionDeclaration,
  type FunctionExpression,
  type MethodDeclaration,
  Node,
  type ObjectLiteralElementLike,
  type ObjectLiteralExpression,
  type SpreadAssignment,
  SyntaxKind,
} from "ts-morph";
import type { UpgradeApp } from "../app";
import { bindingOf, declarationOf, exportedFrom, moduleOf } from "./names";

/** `node` inside its parentheses, type assertions, `satisfies` and `!`. */
export function plain(node: Node | undefined): Node | undefined {
  let current = node;
  while (
    Node.isParenthesizedExpression(current) ||
    Node.isAsExpression(current) ||
    Node.isTypeAssertion(current) ||
    Node.isSatisfiesExpression(current) ||
    Node.isNonNullExpression(current)
  ) {
    current = current.getExpression();
  }
  return current;
}

/** How many names are followed for one value: enough for an app, and an end for a circle. */
const DEPTH = 12;

function valueOfDeclaration(
  app: UpgradeApp,
  declaration: Node | undefined,
  depth: number,
): Node | undefined {
  if (Node.isVariableDeclaration(declaration)) {
    // A `let` can hold something else by the time it's read.
    const isConst = declaration.getVariableStatement()?.getDeclarationKind() === "const";
    return isConst ? valueOf(app, declaration.getInitializer(), depth - 1) : undefined;
  }
  if (Node.isBindingElement(declaration)) {
    // const { socket } = options
    const variable = declaration.getParent().getParent();
    const key = declaration.getPropertyNameNode()?.getText() ?? declaration.getName();
    return Node.isVariableDeclaration(variable) && !declaration.getDotDotDotToken()
      ? valueOfMember(app, variable.getInitializer(), key, depth - 1)
      : undefined;
  }
  if (Node.isFunctionDeclaration(declaration)) {
    return declaration;
  }
  // `export default { ... }`
  return Node.isExpression(declaration) ? valueOf(app, declaration, depth - 1) : undefined;
}

/** The value of `object`'s member `name`. */
function valueOfMember(
  app: UpgradeApp,
  object: Node | undefined,
  name: string,
  depth: number,
): Node | undefined {
  const target = plain(object);
  const binding = Node.isIdentifier(target) ? bindingOf(target) : undefined;
  if (Node.isNamespaceImport(binding)) {
    const from = moduleOf(binding.getFirstAncestorByKindOrThrow(SyntaxKind.ImportDeclaration));
    const member =
      from === undefined ? undefined : exportedFrom(app, binding.getSourceFile(), from, name);
    return valueOfDeclaration(app, member, depth);
  }
  const option = optionOf(app, object, name, depth);
  return option.state === "there" ? valueOf(app, option.value, depth - 1) : undefined;
}

/**
 * The expression or function that `node` stands for, through constants, imports and
 * members of objects. `undefined` when the code doesn't show it: a parameter, a
 * variable that can change, something from another package.
 */
export function valueOf(app: UpgradeApp, node: Node | undefined, depth = DEPTH): Node | undefined {
  const value = plain(node);
  if (value === undefined || depth <= 0) {
    return undefined;
  }
  if (Node.isIdentifier(value)) {
    return value.getText() === "undefined"
      ? value
      : valueOfDeclaration(app, declarationOf(app, value), depth);
  }
  if (Node.isPropertyAccessExpression(value)) {
    return valueOfMember(app, value.getExpression(), value.getName(), depth);
  }
  if (Node.isCallExpression(value) && value.getExpression().getText() === "Object.freeze") {
    return valueOf(app, value.getArguments()[0], depth - 1);
  }
  return value;
}

/** Whether an object has an option, as far as the code shows. */
export type Option =
  | {
      readonly state: "there";
      /** The property that sets it. */
      readonly node: Node;
      /** What it's set to, as it's written there. */
      readonly value: Node | undefined;
    }
  | { readonly state: "missing" }
  /** The object, or a part of it, is built where this can't see it. */
  | { readonly state: "hidden" };

/** What an option is set to, `undefined` when it isn't there. */
export function setTo(option: Option): Node | undefined {
  return option.state === "there" ? option.value : undefined;
}

const MISSING: Option = { state: "missing" };
const HIDDEN: Option = { state: "hidden" };

/** Of several objects one may be the one: the option is there when any of them has it. */
function anyOf(options: readonly Option[]): Option {
  return (
    options.find(({ state }) => state === "there") ??
    options.find(({ state }) => state === "hidden") ??
    MISSING
  );
}

/** The name of a property, without the quotes and brackets it can have. */
export function propertyName(
  property: Exclude<ObjectLiteralElementLike, SpreadAssignment>,
): string {
  return property.getName().replaceAll(/^["'[]+|["'\]]+$/gu, "");
}

/** What a property is set to, as it's written: a method is its own value. */
export function writtenValue(property: ObjectLiteralElementLike): Node | undefined {
  if (Node.isPropertyAssignment(property)) {
    return property.getInitializer();
  }
  return Node.isShorthandPropertyAssignment(property) ? property.getNameNode() : property;
}

function inLiteral(
  app: UpgradeApp,
  object: ObjectLiteralExpression,
  name: string,
  depth: number,
): Option {
  let isHidden = false;
  // From the last one, which wins.
  for (const property of object.getProperties().toReversed()) {
    if (Node.isSpreadAssignment(property)) {
      const spread = optionOf(app, property.getExpression(), name, depth - 1);
      if (spread.state === "there") {
        return spread;
      }
      isHidden ||= spread.state === "hidden";
    } else if (propertyName(property) === name) {
      return { state: "there", node: property, value: writtenValue(property) };
    }
  }
  return isHidden ? HIDDEN : MISSING;
}

/**
 * What a call of the app's own function gives, when the code shows one thing: what the
 * function returns, or the argument that it hands back, as a helper for types does.
 */
function madeBy(app: UpgradeApp, call: CallExpression, depth: number): Node | undefined {
  const fn = valueOf(app, call.getExpression(), depth);
  const [returned, another] = isFunction(fn) ? returnedBy(fn) : [];
  if (!isFunction(fn) || another !== undefined) {
    return undefined;
  }
  const value = plain(returned);
  const binding = Node.isIdentifier(value) ? bindingOf(value) : undefined;
  return Node.isParameterDeclaration(binding)
    ? call.getArguments()[fn.getParameters().indexOf(binding)]
    : returned;
}

/** What `node` stands for, and for a call of the app's own function what that gives. */
export function resultOf(app: UpgradeApp, node: Node | undefined, depth = DEPTH): Node | undefined {
  const value = valueOf(app, node, depth);
  const made = Node.isCallExpression(value) ? madeBy(app, value, depth) : undefined;
  return made === undefined ? value : resultOf(app, made, depth - 1);
}

/** Whether `object` has the option `name`: written there, spread into it or built elsewhere. */
export function optionOf(
  app: UpgradeApp,
  object: Node | undefined,
  name: string,
  depth = DEPTH,
): Option {
  if (object === undefined) {
    return MISSING;
  }
  const value = valueOf(app, object, depth);
  if (Node.isObjectLiteralExpression(value)) {
    return inLiteral(app, value, name, depth);
  }
  if (Node.isConditionalExpression(value)) {
    return anyOf(
      [value.getWhenTrue(), value.getWhenFalse()].map((it) => optionOf(app, it, name, depth - 1)),
    );
  }
  // options ?? {}, and `...(isDev && { ... })`, whose left side is no object
  if (Node.isBinaryExpression(value)) {
    const right = optionOf(app, value.getRight(), name, depth - 1);
    return value.getOperatorToken().getText() === "&&"
      ? right
      : anyOf([optionOf(app, value.getLeft(), name, depth - 1), right]);
  }
  const nothing =
    Node.isIdentifier(value) || Node.isNullLiteral(value) || Node.isFalseLiteral(value);
  return nothing ? MISSING : HIDDEN;
}

/** A function that is written out, with its body. */
export type Written = ArrowFunction | FunctionExpression | FunctionDeclaration | MethodDeclaration;

export function isFunction(node: Node | undefined): node is Written {
  return (
    Node.isArrowFunction(node) ||
    Node.isFunctionExpression(node) ||
    Node.isFunctionDeclaration(node) ||
    Node.isMethodDeclaration(node)
  );
}

/** Whether `node` is a function of any kind. What ts-morph calls one leaves `function` expressions out. */
export function isAnyFunction(node: Node): boolean {
  return Node.isFunctionLikeDeclaration(node) || Node.isFunctionExpression(node);
}

/** The expressions that a function returns, not those of the functions inside of it. */
export function returnedBy(fn: Written): Node[] {
  const body = fn.getBody();
  if (body === undefined || !Node.isBlock(body)) {
    return body === undefined ? [] : [body];
  }
  return body
    .getDescendantsOfKind(SyntaxKind.ReturnStatement)
    .filter((it) => it.getFirstAncestor(isAnyFunction) === fn)
    .flatMap((it) => it.getExpression() ?? []);
}

/** The text of a string that is written out, `undefined` for any other value. */
export function textOf(app: UpgradeApp, node: Node | undefined): string | undefined {
  const value = valueOf(app, node);
  return Node.isStringLiteral(value) || Node.isNoSubstitutionTemplateLiteral(value)
    ? value.getLiteralValue()
    : undefined;
}

/** The names in a list that is written out: `["get", "list"]`. `undefined` when it can't be read whole. */
export function textsOf(app: UpgradeApp, node: Node | undefined): string[] | undefined {
  const value = valueOf(app, node);
  if (!Node.isArrayLiteralExpression(value)) {
    return undefined;
  }
  const texts = value.getElements().map((element) => textOf(app, element));
  return texts.every((text) => text !== undefined) ? texts : undefined;
}
