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
  SyntaxKind,
} from "ts-morph";
import type { UpgradeApp } from "../app";
import { isOfCore, isReassigned, laterOn, laterSet } from "./changes";
import { bindingOf, declarationOf, exportedFrom, wholeModule } from "./names";
import {
  anyOf,
  type Entered,
  hidden,
  isSet,
  isWhole,
  MISSING,
  oneOf,
  type Option,
  type Setting,
  setTo,
  UNDEFINED,
} from "./option";
import {
  bracketed,
  isAnyFunction,
  isFunction,
  keyOf,
  type Named,
  onlyReturnOf,
  plain,
  propertyName,
  returnedBy,
  returnOf,
  wholeOf,
  writtenValue,
} from "./syntax";

export {
  type Entered,
  isWhole,
  onEveryPath,
  type Option,
  placeOf,
  type Setting,
  setTo,
  withOneValue,
} from "./option";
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
  return valueOf(app, setTo(optionOf(app, object, name, undefined, depth)), depth - 1);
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

/**
 * What `object` is set to when it's a part of something: `config().redis`, or `redis` after
 * `const { redis } = config()`. `undefined` when it's none.
 */
function partOf(
  app: UpgradeApp,
  object: Node | undefined,
  from: Entered | undefined,
  depth: number,
): Option | undefined {
  const value = plain(object);
  if (Node.isPropertyAccessExpression(value)) {
    const owner = plain(value.getExpression());
    const isModule = Node.isIdentifier(owner) && wholeModule(bindingOf(owner)) !== undefined;
    return isModule ? undefined : optionOf(app, owner, value.getName(), from, depth - 1);
  }
  const holder = Node.isIdentifier(value) && depth > 0 ? declarationOf(app, value) : undefined;
  if (Node.isVariableDeclaration(holder)) {
    return isConst(holder) ? partOf(app, holder.getInitializer(), from, depth - 1) : undefined;
  }
  const whole = Node.isBindingElement(holder) ? holder.getParent().getParent() : undefined;
  return Node.isBindingElement(holder) &&
    holder.getDotDotDotToken() === undefined &&
    Node.isVariableDeclaration(whole)
    ? optionOf(app, whole.getInitializer(), keyOf(holder), from, depth - 1)
    : undefined;
}

/** The kinds of what `valueOf` gives that hold something the code doesn't show. */
const UNSHOWN: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.ElementAccessExpression,
  SyntaxKind.AwaitExpression,
  SyntaxKind.GetAccessor,
]);

/** Whether something can hold `undefined`: `unseen` when only its value isn't shown, as with `env.NAME`. */
type Emptiness = "no" | "unseen" | "yes";

/** What `option` says about itself. */
function emptinessOf(option: Option): Emptiness {
  if (option.state !== "there") {
    return option.state === "hidden" ? "unseen" : "yes";
  }
  return isWhole(option) ? "no" : isSet(option) && option.isUnseen === true ? "unseen" : "yes";
}

/**
 * Whether `node` can hold `undefined` as far as the code shows: `isSet ? name : undefined`, a
 * function that gives this, and anything that the code doesn't show, `env.NAME` for example.
 */
function canBeNothing(app: UpgradeApp, node: Node | undefined, depth: number): Emptiness {
  const any = (nodes: readonly (Node | undefined)[]): Emptiness => {
    const all = nodes.map((it) => canBeNothing(app, it, depth - 1));
    return all.includes("yes") ? "yes" : all.includes("unseen") ? "unseen" : "no";
  };
  const part = partOf(app, node, undefined, depth);
  if (part !== undefined) {
    return emptinessOf(part);
  }
  const value = valueOf(app, node, depth);
  if (Node.isConditionalExpression(value)) {
    return any([value.getWhenTrue(), value.getWhenFalse()]);
  }
  if (Node.isBinaryExpression(value)) {
    const operator = value.getOperatorToken().getText();
    const isChoice = /^(?:\|\||\?\?)$/u.test(operator);
    return operator === "&&" ? "yes" : isChoice ? any([value.getRight()]) : "no";
  }
  if (Node.isCallExpression(value)) {
    const callee = value.getExpression();
    const fn = valueOf(app, callee, depth);
    return isFunction(fn) ? any([onlyReturnOf(fn)]) : isOfCore(app, callee) ? "no" : "unseen";
  }
  // A name that is left there is `undefined` itself.
  if (Node.isIdentifier(value) || Node.isVoidExpression(value)) {
    return "yes";
  }
  return value === undefined || UNSHOWN.has(value.getKind()) ? "unseen" : "no";
}

/** The parameter that `node` hands on, whole or a part of it: `options`, `options.reads`, or a `const` that holds one. */
export function parameterOf(
  node: Node | undefined,
  depth = DEPTH,
): ParameterDeclaration | undefined {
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
  // In a function, a part of an object of its own can hold what this call gives:
  // `all.name`, with `const all = { ...defaults, ...options }`.
  const part = from === undefined ? undefined : partOf(app, node, from, depth);
  const held = given(app, node, from, depth) ?? (part?.state === "hidden" ? undefined : part);
  const emptiness = held === undefined ? canBeNothing(app, node, depth) : "no";
  const [isEmptied, isUnseen] = [emptiness !== "no", emptiness === "unseen"];
  return held ?? { state: "there", node, value: node, from, isEmptied, isUnseen };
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
  if (isReassigned(app, holder)) {
    return { ...hidden(holder), isSetLater: true };
  }
  let own: Option = hidden(holder);
  let entry = from;
  if (Node.isBindingElement(holder) && holder.getDotDotDotToken() === undefined) {
    const object = holder.getParent().getParent();
    const part = within(app, heldBy(app, object, from, depth - 1), keyOf(holder), depth - 1);
    // Who calls the function isn't known here, and a note can ask for this part of what it gets.
    own = part.state === "hidden" && part.by.includes(object) ? own : part;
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
  if (own.state === "missing") {
    return handedOn(app, preset, entry, depth - 1);
  }
  // Where the call leaves it out, the default counts, which is another value.
  return own.state === "there" && preset !== undefined && !isWhole(own)
    ? { ...own, isVarying: true }
    : own;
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
    ? {
        ...set,
        node: property,
        isPartly: false,
        isEmptied: !isWhole(set),
        isUnseen: emptinessOf(set) === "unseen",
      }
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
  const option = key === name ? setBy(app, property, writtenValue(property), from, depth) : MISSING;
  // [NAME]: value
  const isIndirect = propertyName(property) !== name;
  return option.state === "there" && isIndirect ? { ...option, isIndirect } : option;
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
    options.push(option);
    const isItself = !Node.isSpreadAssignment(property) && nameIn(app, property) === name;
    if (isItself || isSet(option)) {
      // What stands before it doesn't count any more.
      break;
    }
  }
  return oneOf(options, !isSet(options.at(-1) ?? MISSING));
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
  const option = rest ?? writtenOption(app, object, name, from, depth);
  const isIndirect = rest !== undefined || from !== undefined;
  return option.state === "there" && isIndirect ? { ...option, isIndirect } : option;
}

/** The same, without a mark for the function or the pattern that leads there. */
function writtenOption(
  app: UpgradeApp,
  object: Node,
  name: string,
  from: Entered | undefined,
  depth: number,
): Option {
  const held = given(app, object, from, depth);
  const part = held === undefined ? partOf(app, object, from, depth) : undefined;
  if (part !== undefined && part.state !== "there") {
    return hidden(object);
  }
  const outer = held ?? part;
  if (outer !== undefined) {
    return within(app, outer, name, depth - 1);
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
    const isAnd = value.getOperatorToken().getText() === "&&";
    const left = isAnd ? MISSING : optionOf(app, value.getLeft(), name, from, depth - 1);
    return anyOf([left, optionOf(app, value.getRight(), name, from, depth - 1)]);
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
    return { ...hidden(later.node), isSetLater: true };
  }
  const option = shownOption(app, object, name, from, depth);
  return option.state === "missing" && later !== undefined ? hidden(later.node) : option;
}

/** An option of what something is set to. */
export function optionIn(app: UpgradeApp, { value, from }: Setting, name: string): Option {
  return optionOf(app, value, name, from);
}

/**
 * An option of an option. It's hidden when the outer one is, and missing when that is. A
 * condition that the outer one stands under counts for it too.
 */
export function within(app: UpgradeApp, outer: Option, name: string, depth = DEPTH): Option {
  if (outer.state !== "there") {
    return outer;
  }
  const option = optionOf(app, outer.value, name, outer.from, depth);
  // Another side of a condition can have another object there, which isn't looked at.
  const isOther = outer.isVarying === true;
  if (option.state === "missing" && isOther) {
    return hidden(outer.node);
  }
  return option.state === "there"
    ? {
        ...option,
        isPartly: isOther || !isWhole(outer) || !isSet(option),
        isVarying: isOther || option.isVarying === true,
        isIndirect: outer.isIndirect === true || option.isIndirect === true,
      }
    : option;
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
