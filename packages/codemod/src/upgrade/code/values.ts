// What an expression in the app's code is, as far as the code shows it: an object
// that is written in the call, one that a `const` holds, or one that another file
// exports. And whether such an object has an option. Where the code doesn't show it,
// the answer says so, because a note then has to name the place all the same.

import {
  type CallExpression,
  Node,
  type ObjectLiteralElementLike,
  type ObjectLiteralExpression,
  type ParameterDeclaration,
} from "ts-morph";
import type { UpgradeApp } from "../app";
import { laterOn, laterSet } from "./changes";
import { bindingOf, declarationOf, exportedFrom, wholeModule } from "./names";
import {
  bracketed,
  isAnyFunction,
  isFunction,
  keyOf,
  type Named,
  plain,
  propertyName,
  returnedBy,
  returnOf,
  wholeOf,
  type Written,
  writtenValue,
} from "./syntax";

export {
  isAnyFunction,
  isFunction,
  keyOf,
  plain,
  propertyName,
  returnedBy,
  returnOf,
  writtenValue,
};

/** How many names are followed for one value: enough for an app, and an end for a circle. */
const DEPTH = 12;

function isConst(declaration: Node): boolean {
  // A `let` can hold something else by the time it's read.
  return (
    Node.isVariableDeclaration(declaration) &&
    declaration.getVariableStatement()?.getDeclarationKind() === "const"
  );
}

function valueOfDeclaration(
  app: UpgradeApp,
  declaration: Node | undefined,
  depth: number,
): Node | undefined {
  if (Node.isVariableDeclaration(declaration)) {
    return isConst(declaration) ? valueOf(app, declaration.getInitializer(), depth - 1) : undefined;
  }
  if (Node.isBindingElement(declaration)) {
    // const { socket } = options
    const variable = declaration.getParent().getParent();
    return Node.isVariableDeclaration(variable) && !declaration.getDotDotDotToken()
      ? valueOfMember(app, variable.getInitializer(), keyOf(declaration), depth - 1)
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
  const from = Node.isIdentifier(target) ? wholeModule(bindingOf(target)) : undefined;
  if (target !== undefined && from !== undefined) {
    return valueOfDeclaration(app, exportedFrom(app, target.getSourceFile(), from, name), depth);
  }
  const option = optionOf(app, object, name, undefined, depth);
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

/** A call that led into a function of the app's own: it says what the function's parameters hold. */
export interface Entered {
  readonly fn: Written;
  readonly call: CallExpression;
  /** The call that led to this one, when it stands in such a function itself. */
  readonly from: Entered | undefined;
}

/** What something is set to. */
export interface Setting {
  /** As it's written. */
  readonly value: Node | undefined;
  /** The call that led to where it's written. */
  readonly from: Entered | undefined;
}

/** Whether an object has an option, as far as the code shows. */
export type Option =
  | (Setting & {
      readonly state: "there";
      /** The property that sets it. */
      readonly node: Node;
    })
  | { readonly state: "missing" }
  /** The object, or a part of it, is built where this can't see it. */
  | {
      readonly state: "hidden";
      /** The expressions that can hold it and that the code doesn't show. */
      readonly by: readonly Node[];
    };

/** What an option is set to, `undefined` when it isn't there. */
export function setTo(option: Option): Node | undefined {
  return option.state === "there" ? option.value : undefined;
}

/** Where an option is written: its property, or what a call gives for that. */
export function placeOf({ node, value }: Setting & { readonly node: Node }): Node {
  const isGiven = value !== undefined && value !== node && !value.getAncestors().includes(node);
  return isGiven ? value : node;
}

const MISSING: Option = { state: "missing" };

/** The option is written there and holds `undefined`, which also takes an earlier value away. */
const UNDEFINED: Option = { state: "missing" };

function hidden(...by: readonly Node[]): Option {
  return { state: "hidden", by };
}

/** The option when any of several objects has it, and hidden when one of them may. */
function anyOf(options: readonly Option[]): Option {
  const by = options.flatMap((it) => (it.state === "hidden" ? it.by : []));
  return (
    options.find(({ state }) => state === "there") ?? (by.length > 0 ? hidden(...by) : MISSING)
  );
}

/** The parameter that `node` hands on, whole or a part of it: `options`, `options.reads`, or a `const` that holds one. */
function parameterOf(node: Node | undefined, depth = DEPTH): ParameterDeclaration | undefined {
  const value = plain(node);
  if (depth <= 0) {
    return undefined;
  }
  if (Node.isPropertyAccessExpression(value)) {
    return parameterOf(value.getExpression(), depth - 1);
  }
  // options ?? {}
  if (Node.isBinaryExpression(value)) {
    return parameterOf(value.getLeft(), depth - 1);
  }
  let holder = Node.isIdentifier(value) ? bindingOf(value) : undefined;
  while (Node.isBindingElement(holder)) {
    holder = holder.getParent().getParent();
  }
  if (Node.isVariableDeclaration(holder)) {
    return isConst(holder) ? parameterOf(holder.getInitializer(), depth - 1) : undefined;
  }
  return Node.isParameterDeclaration(holder) ? holder : undefined;
}

/** The call that led into the function of `parameter`. */
function entryOf(parameter: ParameterDeclaration, from: Entered | undefined): Entered | undefined {
  const fn = parameter.getParent();
  return from === undefined || from.fn === fn ? from : entryOf(parameter, from.from);
}

/** What `node` is when it's handed on: itself, or for a parameter what the call gives. */
function handedOn(
  app: UpgradeApp,
  node: Node | undefined,
  from: Entered | undefined,
  depth: number,
): Option {
  const value = plain(node);
  if (node === undefined || (Node.isIdentifier(value) && value.getText() === "undefined")) {
    return MISSING;
  }
  return given(app, node, from, depth) ?? { state: "there", node, value: node, from };
}

/** What a variable, a parameter or a part of a pattern holds: what it's given, or its default. */
function heldBy(
  app: UpgradeApp,
  holder: Node | undefined,
  from: Entered | undefined,
  depth: number,
): Option {
  if (holder === undefined || depth <= 0) {
    return holder === undefined ? MISSING : hidden(holder);
  }
  if (Node.isVariableDeclaration(holder)) {
    return handedOn(app, holder.getInitializer(), from, depth - 1);
  }
  let own: Option = hidden(holder);
  let entry = from;
  if (Node.isBindingElement(holder) && holder.getDotDotDotToken() === undefined) {
    const whole = heldBy(app, holder.getParent().getParent(), from, depth - 1);
    own = within(app, whole, keyOf(holder), depth - 1);
  } else if (Node.isParameterDeclaration(holder)) {
    entry = entryOf(holder, from);
    const fn = entry?.fn;
    const index =
      fn
        ?.getParameters()
        .filter((it) => it.getName() !== "this")
        .indexOf(holder) ?? 0;
    const before = entry?.call.getArguments().slice(0, index + 1) ?? [];
    const isCounted = !holder.isRestParameter() && !before.some((it) => Node.isSpreadElement(it));
    own =
      entry !== undefined && isCounted ? handedOn(app, before[index], entry.from, depth - 1) : own;
  }
  const preset =
    Node.isBindingElement(holder) || Node.isParameterDeclaration(holder)
      ? holder.getInitializer()
      : undefined;
  return own.state === "missing" ? handedOn(app, preset, entry, depth - 1) : own;
}

/**
 * What `node` holds when it's a parameter or a part of one: what the call that led here
 * gives, or the default without that, and hidden when no call did. `undefined` for
 * anything else.
 */
function given(
  app: UpgradeApp,
  node: Node,
  from: Entered | undefined,
  depth: number,
): Option | undefined {
  const value = plain(node);
  if (value === undefined || parameterOf(value) === undefined) {
    return undefined;
  }
  if (Node.isPropertyAccessExpression(value)) {
    return optionOf(app, value.getExpression(), value.getName(), from, depth - 1);
  }
  return Node.isIdentifier(value) ? heldBy(app, bindingOf(value), from, depth - 1) : undefined;
}

/** A setting itself, and for a parameter the one that the call gives it. */
export function passedTo(app: UpgradeApp, { value, from }: Setting): Setting {
  const set = handedOn(app, value, from, DEPTH);
  return set.state === "there" ? set : { value: undefined, from };
}

/** Whether the function that `property` stands in returns its object, or one that has it. */
function isReturned(property: Node): boolean {
  const object = wholeOf(property.getParentOrThrow());
  const fn = object.getFirstAncestor(isAnyFunction);
  return (isFunction(fn) ? returnedBy(fn) : []).some((returned) => {
    const name = plain(returned);
    const variable = Node.isIdentifier(name) ? bindingOf(name) : undefined;
    return (
      returned === object ||
      (Node.isVariableDeclaration(variable) && variable.getInitializer() === object)
    );
  });
}

/**
 * What a property sets. A parameter that it hands on is there only when the call gives it.
 * In a call of quickdraw's that stands in the function itself, it's there as it's written.
 */
function setBy(
  app: UpgradeApp,
  property: Node,
  value: Node | undefined,
  from: Entered | undefined,
  depth: number,
): Option {
  const parameter = parameterOf(value);
  const isGiven =
    parameter === undefined || entryOf(parameter, from) !== undefined || isReturned(property);
  const set = isGiven
    ? handedOn(app, value, from, depth)
    : { state: "there" as const, node: property, value, from };
  return set.state === "there"
    ? { ...set, node: property }
    : set.state === "missing"
      ? UNDEFINED
      : set;
}

/** The name of a property, `undefined` for one in brackets that the code doesn't show: `[name]: value`. */
export function nameIn(app: UpgradeApp, property: Named): string | undefined {
  const name = bracketed(property);
  return name === undefined ? propertyName(property) : textOf(app, name);
}

/** What one property of a literal says about the option `name`. */
function inProperty(
  app: UpgradeApp,
  property: ObjectLiteralElementLike,
  name: string,
  from: Entered | undefined,
  depth: number,
): Option {
  if (Node.isSpreadAssignment(property)) {
    return optionOf(app, property.getExpression(), name, from, depth - 1);
  }
  const key = nameIn(app, property);
  if (key === undefined) {
    return hidden(bracketed(property) ?? property);
  }
  return key === name ? setBy(app, property, writtenValue(property), from, depth) : MISSING;
}

function inLiteral(
  app: UpgradeApp,
  object: ObjectLiteralExpression,
  name: string,
  from: Entered | undefined,
  depth: number,
): Option {
  const options: Option[] = [];
  // From the last one, which wins.
  for (const property of object.getProperties().toReversed()) {
    const option = inProperty(app, property, name, from, depth);
    if (option.state === "there") {
      return option;
    }
    options.push(option);
    const isItself = !Node.isSpreadAssignment(property) && nameIn(app, property) === name;
    if (isItself || option === UNDEFINED) {
      // What stands before it doesn't count any more.
      const all = anyOf(options);
      return all.state === "missing" ? UNDEFINED : all;
    }
  }
  return anyOf(options);
}

/** What a call of the app's own function gives, when that is one expression in the function. */
function enter(
  app: UpgradeApp,
  call: CallExpression,
  from: Entered | undefined,
  depth: number,
): Setting | undefined {
  const fn = valueOf(app, call.getExpression(), depth);
  const value = returnOf(fn);
  return isFunction(fn) && value !== undefined ? { value, from: { fn, call, from } } : undefined;
}

/**
 * What a setting stands for, through the calls of the app's own functions: what a function
 * returns, or the argument that it hands back, as a helper for types does.
 */
export function shownAs(app: UpgradeApp, { value: node, from }: Setting, depth = DEPTH): Setting {
  const held = node === undefined ? undefined : given(app, node, from, depth);
  if (held !== undefined) {
    return held.state === "there" && depth > 0
      ? shownAs(app, held, depth - 1)
      : { value: undefined, from };
  }
  const value = valueOf(app, node, depth);
  const made = Node.isCallExpression(value) ? enter(app, value, from, depth) : undefined;
  return made === undefined ? { value, from } : shownAs(app, made, depth - 1);
}

/** What `node` stands for, and for a call of the app's own function what that gives. */
export function resultOf(app: UpgradeApp, node: Node | undefined): Node | undefined {
  return shownAs(app, { value: node, from: undefined }).value;
}

/** The option in the rest of an object that a pattern took apart, `rest` in `({ handler, ...rest }) =>`. */
function inRest(
  app: UpgradeApp,
  object: Node,
  name: string,
  from: Entered | undefined,
  depth: number,
): Option | undefined {
  const value = plain(object);
  const rest = Node.isIdentifier(value) ? bindingOf(value) : undefined;
  const pattern = Node.isBindingElement(rest) ? rest.getParent() : undefined;
  if (
    !Node.isBindingElement(rest) ||
    rest.getDotDotDotToken() === undefined ||
    !Node.isObjectBindingPattern(pattern)
  ) {
    return undefined;
  }
  return pattern.getElements().some((it) => it !== rest && keyOf(it) === name)
    ? MISSING
    : within(app, heldBy(app, pattern.getParent(), from, depth - 1), name, depth - 1);
}

/** What `object` shows of the option where it's written out, whatever is set on it later. */
export function shownOption(
  app: UpgradeApp,
  object: Node,
  name: string,
  from?: Entered,
  depth = DEPTH,
): Option {
  const rest = depth > 0 ? inRest(app, object, name, from, depth) : undefined;
  if (rest !== undefined) {
    return rest;
  }
  const held = given(app, object, from, depth);
  if (held !== undefined) {
    return within(app, held, name, depth - 1);
  }
  const value = valueOf(app, object, depth);
  if (value !== undefined && value !== plain(object)) {
    // It stands elsewhere, and what holds it there can be changed too.
    return optionOf(app, value, name, from, depth - 1);
  }
  if (Node.isObjectLiteralExpression(value)) {
    return inLiteral(app, value, name, from, depth);
  }
  if (Node.isCallExpression(value)) {
    const made = enter(app, value, from, depth - 1);
    return made === undefined
      ? hidden(value)
      : optionOf(app, made.value, name, made.from, depth - 1);
  }
  if (Node.isConditionalExpression(value)) {
    return anyOf(
      [value.getWhenTrue(), value.getWhenFalse()].map((it) =>
        optionOf(app, it, name, from, depth - 1),
      ),
    );
  }
  // options ?? {}, and `...(isDev && { ... })`, whose left side is no object
  if (Node.isBinaryExpression(value)) {
    const right = optionOf(app, value.getRight(), name, from, depth - 1);
    return value.getOperatorToken().getText() === "&&"
      ? right
      : anyOf([optionOf(app, value.getLeft(), name, from, depth - 1), right]);
  }
  // `undefined`, null, false, and a function, which is no object of options
  const nothing =
    Node.isIdentifier(value) ||
    Node.isNullLiteral(value) ||
    Node.isFalseLiteral(value) ||
    isFunction(value);
  return nothing ? MISSING : hidden(value ?? object);
}

/**
 * Whether `object` has the option `name`: written there, spread into it or built elsewhere.
 * `object` is what stands in the code, and `undefined` when nothing does. What `valueOf`
 * can't follow is `undefined` too, so ask about the node itself, or `within` for an
 * option of an option: something that isn't shown is never something that is missing.
 * `from` is the call that led to `object`, when that stands in a function of the app's own.
 */
export function optionOf(
  app: UpgradeApp,
  object: Node | undefined,
  name: string,
  from?: Entered,
  depth = DEPTH,
): Option {
  if (object === undefined) {
    return MISSING;
  }
  const later = laterSet(app, object, name);
  if (later?.isMaybe === false) {
    return hidden(later.node);
  }
  const option = shownOption(app, object, name, from, depth);
  return option.state === "missing" && later !== undefined ? hidden(later.node) : option;
}

/** An option of what something is set to. */
export function optionIn(app: UpgradeApp, { value, from }: Setting, name: string): Option {
  return optionOf(app, value, name, from);
}

/** An option of an option. It's hidden when the outer one is, and missing when that is. */
export function within(app: UpgradeApp, outer: Option, name: string, depth = DEPTH): Option {
  return outer.state === "there" ? optionOf(app, outer.value, name, outer.from, depth) : outer;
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
  const isChanged = [node, value].some((it) => laterOn(app, it).some(({ isMaybe }) => !isMaybe));
  if (!Node.isArrayLiteralExpression(value) || isChanged) {
    return undefined;
  }
  const texts = value.getElements().map((element) => textOf(app, element));
  return texts.every((text) => text !== undefined) ? texts : undefined;
}
