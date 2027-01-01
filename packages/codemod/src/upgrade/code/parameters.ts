// The parameters of the app's own functions: which one an expression hands on, and the call
// that says what it holds.

import { Node, type ParameterDeclaration } from "ts-morph";
import { bindingOf } from "./names";
import type { Entered } from "./option";
import { plain } from "./syntax";

/** How many names are followed for one value: enough for an app, and an end for a circle. */
export const DEPTH = 12;

export function isConst(declaration: Node): boolean {
  // A `let` can hold something else by the time it's read.
  return (
    Node.isVariableDeclaration(declaration) &&
    declaration.getVariableStatement()?.getDeclarationKind() === "const"
  );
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

/** Whether `node` can come to a parameter, on a side of a condition too: `isOwn && methods`, `isOwn ? methods : {}`. */
export function canBeParameter(node: Node | undefined): boolean {
  const value = plain(node);
  if (Node.isConditionalExpression(value)) {
    return [value.getWhenTrue(), value.getWhenFalse()].some(canBeParameter);
  }
  if (Node.isBinaryExpression(value)) {
    const isAnd = value.getOperatorToken().getText() === "&&";
    return canBeParameter(value.getRight()) || (!isAnd && canBeParameter(value.getLeft()));
  }
  return parameterOf(value) !== undefined;
}

/** The call that led into the function of `parameter`. */
export function entryOf(
  parameter: ParameterDeclaration,
  from: Entered | undefined,
): Entered | undefined {
  const fn = parameter.getParent();
  return from === undefined || from.fn === fn ? from : entryOf(parameter, from.from);
}
