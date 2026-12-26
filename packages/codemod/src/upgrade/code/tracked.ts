// Which expressions of an app are its tracked database client, the one that
// `trackPrisma` made: what the app gives its server, what a handler or a kit gets as
// `db`, and a transaction on one of these.

import { Node, SyntaxKind, type VariableDeclaration } from "ts-morph";
import type { UpgradeApp } from "../app";
import { bindingOf, declarationOf } from "./names";
import { coreName, filesWith, serverCalls } from "./quickdraw";
import { isFunction, optionOf, plain } from "./values";

/** Prisma's own names for its client and for a transaction's. */
const CLIENTS = ["PrismaClient", "TransactionClient"];

/** The words that a file has when one of its types can be Prisma's client: its names, and the app's for it. */
export function trackedTypes(app: UpgradeApp): string[] {
  const aliases = filesWith(app, ...CLIENTS)
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.TypeAliasDeclaration))
    .filter((alias) => isUntrackedType(app, alias.getTypeNode()))
    .map((alias) => alias.getName());
  return [...CLIENTS, ...aliases];
}

/** Whether `type` is Prisma's client: `PrismaClient`, `Prisma.TransactionClient` or the app's name for one. */
export function isUntrackedType(app: UpgradeApp, type: Node | undefined, depth = 4): boolean {
  if (Node.isUnionTypeNode(type)) {
    return type.getTypeNodes().every((it) => isUntrackedType(app, it, depth));
  }
  if (!Node.isTypeReference(type) || depth === 0) {
    return false;
  }
  const name = type.getTypeName();
  const last = Node.isQualifiedName(name) ? name.getRight().getText() : name.getText();
  if (CLIENTS.includes(last)) {
    return true;
  }
  if (last === "Omit") {
    return isUntrackedType(app, type.getTypeArguments()[0], depth - 1);
  }
  const alias = declarationOf(app, name);
  return Node.isTypeAliasDeclaration(alias) && isUntrackedType(app, alias.getTypeNode(), depth - 1);
}

/** Whether `type` says that it's the tracked client: quickdraw's own type, or `typeof db`. */
function isTrackedType(app: UpgradeApp, type: Node | undefined, depth = 4): boolean {
  if (Node.isTypeQuery(type)) {
    const declaration = declarationOf(app, type.getExprName());
    return Node.isVariableDeclaration(declaration) && isDatabase(app, declaration);
  }
  if (!Node.isTypeReference(type) || depth === 0) {
    return false;
  }
  if (["Tracked", "TrackedTransaction"].includes(coreName(app, type.getTypeName()) ?? "")) {
    return true;
  }
  const alias = declarationOf(app, type.getTypeName());
  return Node.isTypeAliasDeclaration(alias) && isTrackedType(app, alias.getTypeNode(), depth - 1);
}

/** The app's tracked client, and whether it was declared with Prisma's own type. */
interface Database {
  readonly declaration: VariableDeclaration;
  readonly isUntyped: boolean;
}

const known = new WeakMap<UpgradeApp, readonly Database[]>();

/** What the app gives its servers as `db`. */
export function serverDatabases(app: UpgradeApp): readonly Database[] {
  const found = known.get(app) ?? findDatabases(app);
  known.set(app, found);
  return found;
}

function findDatabases(app: UpgradeApp): Database[] {
  const declarations = serverCalls(app, ["db"]).flatMap((call) => {
    const db = optionOf(app, call.getArguments()[0], "db");
    const value = db.state === "there" ? plain(db.value) : undefined;
    const declaration = Node.isIdentifier(value) ? declarationOf(app, value) : undefined;
    return Node.isVariableDeclaration(declaration) ? [declaration] : [];
  });
  return [...new Set(declarations)].map((declaration) => {
    const initializer = declaration.getInitializer();
    // A client that is made on its first use: new Proxy({} as PrismaClient, ...)
    const [target] = Node.isNewExpression(initializer) ? initializer.getArguments() : [initializer];
    const written = Node.isAsExpression(target) ? target.getTypeNode() : undefined;
    return {
      declaration,
      isUntyped: isUntrackedType(app, declaration.getTypeNode() ?? written),
    };
  });
}

function isDatabase(app: UpgradeApp, declaration: VariableDeclaration): boolean {
  const initializer = plain(declaration.getInitializer());
  return (
    (Node.isCallExpression(initializer) &&
      coreName(app, initializer.getExpression()) === "trackPrisma") ||
    isTrackedType(app, declaration.getTypeNode()) ||
    serverDatabases(app).some((it) => it.declaration === declaration)
  );
}

/** The property that a function is the value of: `handler: async ({ db }) => ...`, or a method. */
function propertyOf(fn: Node | undefined): Node | undefined {
  return Node.isMethodDeclaration(fn) ? fn : fn?.getParentIfKind(SyntaxKind.PropertyAssignment);
}

/** Whether a kit calls `fn` and gives it a transaction's tracked client as its third argument. */
function isKitHook(app: UpgradeApp, fn: Node): boolean {
  const property = propertyOf(fn);
  const call = property?.getParent()?.getParent();
  return (
    Node.isPropertyNamed(property) &&
    ["prepare", "onWrite", "onChange"].includes(property.getName()) &&
    Node.isCallExpression(call) &&
    /^(?:crud|sharing|admin)\.handlers$/u.test(coreName(app, call.getExpression()) ?? "")
  );
}

/** Whether `node`, a name in the app's code, is the tracked client or a transaction's. */
export function isTracked(app: UpgradeApp, node: Node | undefined): boolean {
  const value = plain(node);
  if (!Node.isIdentifier(value)) {
    return false;
  }
  const binding = bindingOf(value);
  if (Node.isBindingElement(binding)) {
    // handler: async ({ input, db }) => ...
    const fn = binding.getFirstAncestor((it) => isFunction(it));
    const property = propertyOf(fn);
    const key = binding.getPropertyNameNode()?.getText() ?? binding.getName();
    return key === "db" && Node.isPropertyNamed(property) && property.getName() === "handler";
  }
  if (!Node.isParameterDeclaration(binding)) {
    const declaration = declarationOf(app, value);
    return Node.isVariableDeclaration(declaration) && isDatabase(app, declaration);
  }
  if (isTrackedType(app, binding.getTypeNode())) {
    return true;
  }
  const fn = binding.getParent();
  const index = Node.isParametered(fn) ? fn.getParameters().indexOf(binding) : -1;
  // db.$transaction(async (tx) => ...)
  const call = fn.getParent();
  const callee = Node.isCallExpression(call) ? plain(call.getExpression()) : undefined;
  if (Node.isPropertyAccessExpression(callee) && callee.getName() === "$transaction") {
    return index === 0 && isTracked(app, callee.getExpression());
  }
  return index === 2 && isKitHook(app, fn);
}
