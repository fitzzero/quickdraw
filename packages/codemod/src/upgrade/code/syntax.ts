// What the syntax says by itself, without following a name.

import {
  type ArrowFunction,
  type BindingElement,
  type FunctionDeclaration,
  type FunctionExpression,
  type Identifier,
  type MethodDeclaration,
  Node,
  type ObjectLiteralElementLike,
  type ParameterDeclaration,
  type SourceFile,
  type SpreadAssignment,
  SyntaxKind,
} from "ts-morph";

/** Whether `node` only stands around an expression: parentheses, a type assertion, `satisfies` or `!`. */
export function isAround(node: Node | undefined): node is Node & { getExpression(): Node } {
  return (
    Node.isParenthesizedExpression(node) ||
    Node.isAsExpression(node) ||
    Node.isTypeAssertion(node) ||
    Node.isSatisfiesExpression(node) ||
    Node.isNonNullExpression(node)
  );
}

/** `node` inside its parentheses, type assertions, `satisfies` and `!`. */
export function plain(node: Node | undefined): Node | undefined {
  let current = node;
  while (isAround(current)) {
    current = current.getExpression();
  }
  return current;
}

/** A property of an object literal that has a name, which a spread hasn't. */
export type Named = Exclude<ObjectLiteralElementLike, SpreadAssignment>;

/** The expression of a name that stands in brackets: `NAME` for `[NAME]: value`. */
export function bracketed(property: Named): Node | undefined {
  const name = property.getNameNode();
  return Node.isComputedPropertyName(name) ? name.getExpression() : undefined;
}

/** The name of a property, without the quotes and brackets it can have. */
export function propertyName(property: Named): string {
  return property.getName().replaceAll(/^["'[]+|["'\]]+$/gu, "");
}

/** The name of what a part of a pattern takes: `socket` for `{ socket }` and for `{ socket: options }`. */
export function keyOf(element: BindingElement): string {
  return element.getPropertyNameNode()?.getText() ?? element.getName();
}

/** The object and the name of a member: `qd.createServer`, `qd["createServer"]`. */
export function memberIn(
  node: Node | undefined,
): { readonly owner: Node; readonly name: string } | undefined {
  if (Node.isPropertyAccessExpression(node)) {
    return { owner: node.getExpression(), name: node.getName() };
  }
  const key = Node.isElementAccessExpression(node) ? node.getArgumentExpression() : undefined;
  return Node.isElementAccessExpression(node) && Node.isStringLiteral(key)
    ? { owner: node.getExpression(), name: key.getLiteralValue() }
    : undefined;
}

/** Where `file` has the name `name`, whatever it stands for there. */
export function mentionsOf(file: SourceFile, name: string): Identifier[] {
  // The app can have any text for one: { "make(server": qd.createServer }
  const text = name.replaceAll(/[$()*+./?[\\\]^{|}]/gu, String.raw`\$&`);
  const word = new RegExp(String.raw`(?<![\p{ID_Continue}$])${text}(?![\p{ID_Continue}$])`, "gu");
  return [...file.getFullText().matchAll(word)]
    .map(({ index }) => file.getDescendantAtPos(index))
    .filter((it) => Node.isIdentifier(it));
}

/** What a property is set to, as it's written: a method is its own value. */
export function writtenValue(property: ObjectLiteralElementLike): Node | undefined {
  if (Node.isPropertyAssignment(property)) {
    return property.getInitializer();
  }
  return Node.isShorthandPropertyAssignment(property) ? property.getNameNode() : property;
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

/** The parameters that the arguments of a call go to: TypeScript's `this` is none of them. */
export function parametersOf(fn: Written): ParameterDeclaration[] {
  return fn.getParameters().filter((it) => it.getName() !== "this");
}

/** Whether `node` is a function of any kind. What ts-morph calls one leaves `function` expressions out. */
export function isAnyFunction(node: Node): boolean {
  return Node.isFunctionLikeDeclaration(node) || Node.isFunctionExpression(node);
}

/** The whole expression that `node` is a part of, through literals, spreads and conditions: `{ url, ...options }`. */
export function wholeOf(node: Node): Node {
  const parent = node.getParent();
  const isPart =
    isAround(parent) ||
    Node.isPropertyAssignment(parent) ||
    Node.isShorthandPropertyAssignment(parent) ||
    Node.isSpreadAssignment(parent) ||
    Node.isObjectLiteralExpression(parent) ||
    Node.isArrayLiteralExpression(parent) ||
    Node.isConditionalExpression(parent) ||
    Node.isBinaryExpression(parent);
  return isPart ? wholeOf(parent) : node;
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

/** What a function returns, when that is one expression. */
export function returnOf(fn: Node | undefined): Node | undefined {
  const [returned, another] = isFunction(fn) ? returnedBy(fn) : [];
  return another === undefined ? returned : undefined;
}

/** The same, unless the `return` stands in an `if` or the like, so that a call can give nothing. */
export function onlyReturnOf(fn: Written): Node | undefined {
  const returned = returnOf(fn);
  const holder = returned?.getParent();
  return holder === fn || holder?.getParent() === fn.getBody() ? returned : undefined;
}
