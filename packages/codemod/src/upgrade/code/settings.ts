// Where an app sets something by its name: in an object that it writes out, or later on one
// that is there already.

import {
  Node,
  type PropertyAssignment,
  type ShorthandPropertyAssignment,
  SyntaxKind,
} from "ts-morph";
import type { UpgradeApp } from "../app";
import { isAssigned, SETS } from "./changes";
import { filesWith } from "./quickdraw";
import { memberIn } from "./syntax";
import { nameIn, type Option, optionOf, setTo, textOf, valueOf, within } from "./values";

/** What a file has that sets properties by a list, which can stand in another file with their names. */
const DEFINES = "defineProperties(";

/**
 * The objects that say how to define `name`, `{ name: { value } }`: nothing has these as its
 * options. Only those whose call `assignmentsTo` names.
 */
function descriptorsIn(app: UpgradeApp, name: string): Set<Node | undefined> {
  const calls = filesWith(app, DEFINES)
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.CallExpression))
    .filter((it) => it.getExpression().getText() === "Object.defineProperties")
    .filter((it) => assignedBy(app, it, name) !== undefined);
  return new Set(calls.map((it) => valueOf(app, it.getArguments()[1])));
}

/** Every property called `name` that an object of the app sets, `{ name }` included. */
export function propertiesCalled(
  app: UpgradeApp,
  name: string,
): (PropertyAssignment | ShorthandPropertyAssignment)[] {
  const descriptors = descriptorsIn(app, name);
  return filesWith(app, name)
    .flatMap((file) => [
      ...file.getDescendantsOfKind(SyntaxKind.PropertyAssignment),
      ...file.getDescendantsOfKind(SyntaxKind.ShorthandPropertyAssignment),
    ])
    .filter((property) => nameIn(app, property) === name)
    .filter((property) => !descriptors.has(property.getParent()));
}

/** Something that the code sets on an object that is there already. */
export interface Assigned {
  readonly node: Node;
  /** What it's set to, `undefined` when that stands in no place of its own. */
  readonly value: Node | undefined;
}

/** What one node sets as a member called `name`, if it does. */
function assignedBy(app: UpgradeApp, node: Node, name: string): Assigned | undefined {
  if (Node.isCallExpression(node)) {
    // Object.defineProperty(options, "name", { value }), and Reflect.set(options, "name", value)
    const [, key, given] = node.getArguments();
    const callee = node.getExpression().getText();
    if (callee === "Object.defineProperties") {
      const descriptor = optionOf(app, key, name);
      const isThere = descriptor.state === "there";
      return isThere ? { node, value: setTo(within(app, descriptor, "value")) } : undefined;
    }
    const isSetter = SETS.has(callee) && callee !== "Reflect.deleteProperty";
    const value = callee === "Reflect.set" ? given : setTo(optionOf(app, given, "value"));
    return isSetter && textOf(app, key) === name ? { node, value } : undefined;
  }
  const key = Node.isElementAccessExpression(node)
    ? textOf(app, node.getArgumentExpression())
    : memberIn(node)?.name;
  const parent = node.getParentOrThrow();
  if (key !== name || !isAssigned(node)) {
    return undefined;
  }
  if (Node.isBinaryExpression(parent)) {
    const isPlain = /^(?:\?\?|\|\||&&)?=$/u.test(parent.getOperatorToken().getText());
    return isPlain ? { node: parent, value: parent.getRight() } : undefined;
  }
  // ({ name: options.name } = given), and [options.name] = given
  const isPattern = Node.isPropertyAssignment(parent) || Node.isArrayLiteralExpression(parent);
  return isPattern ? { node: parent, value: undefined } : undefined;
}

/**
 * Every place that sets a member called `name`: `options.name = value`, in brackets and in a
 * pattern too, and `Object.defineProperty(options, "name", { value })`.
 */
export function assignmentsTo(app: UpgradeApp, name: string): Assigned[] {
  return filesWith(app, name, DEFINES)
    .flatMap((file) => [
      ...file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression),
      ...file.getDescendantsOfKind(SyntaxKind.ElementAccessExpression),
      ...file.getDescendantsOfKind(SyntaxKind.CallExpression),
    ])
    .flatMap((it) => assignedBy(app, it, name) ?? []);
}

/** Whether the code shows that `option` is what `setter`, a property or an assignment, sets. */
export function isSetBy(option: Option, setter: Node): boolean {
  return option.state === "there"
    ? option.node === setter
    : option.state === "hidden" && option.by.includes(setter);
}
