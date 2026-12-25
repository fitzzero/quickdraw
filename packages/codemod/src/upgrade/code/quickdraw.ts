// Where an app calls quickdraw. A function counts by where it's imported from, under
// whatever name, so an app's own function of the same name is none of quickdraw's.

import {
  type CallExpression,
  Node,
  type PropertyAssignment,
  type ShorthandPropertyAssignment,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import type { UpgradeApp } from "../app";
import type { Finding } from "../notes";
import { bindingOf, declarationOf, importedBy, isCore, isPackage, wholeModule } from "./names";
import { type Option, optionOf, plain, propertyName } from "./values";

/** The sources that have one of `words` in them: the only ones worth walking through. */
export function filesWith(app: UpgradeApp, ...words: readonly string[]): SourceFile[] {
  return app.sources.filter((file) => words.some((word) => file.getFullText().includes(word)));
}

/**
 * What quickdraw exports `node` as, with the members after it: `setupRedisAdapter`,
 * `admin.contract`. `undefined` for anything that doesn't come from quickdraw.
 */
export function coreName(app: UpgradeApp, node: Node | undefined): string | undefined {
  const value = plain(node);
  if (Node.isIdentifier(value)) {
    const source = importedBy(declarationOf(app, value));
    return source !== undefined && isCore(source.module) ? source.name : undefined;
  }
  // In a type, `core.CallRecord` is a qualified name.
  const isMember = Node.isPropertyAccessExpression(value);
  if (!isMember && !Node.isQualifiedName(value)) {
    return undefined;
  }
  const [owner, name] = isMember
    ? [value.getExpression(), value.getName()]
    : [value.getLeft(), value.getRight().getText()];
  const from = Node.isIdentifier(owner) ? wholeModule(bindingOf(owner)) : undefined;
  if (from !== undefined) {
    return isCore(from) ? name : undefined;
  }
  const whole = coreName(app, owner);
  return whole === undefined ? undefined : `${whole}.${name}`;
}

/** `name`, and what files of the app call it when they export it again: `export { admin as adminKit }`. */
function namesOf(app: UpgradeApp, name: string): string[] {
  const again = filesWith(app, name)
    .flatMap((file) => file.getExportDeclarations())
    .flatMap((declaration) => declaration.getNamedExports())
    .filter((it) => it.getName() === name)
    .flatMap((it) => it.getAliasNode()?.getText() ?? []);
  return [name, ...again];
}

/** Every call of the function that quickdraw exports as `name` (`admin.contract`). */
export function callsOf(app: UpgradeApp, name: string): CallExpression[] {
  const [first = name] = name.split(".");
  const last = name.split(".").at(-1) ?? name;
  return filesWith(app, ...namesOf(app, first))
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.CallExpression))
    .filter((call) => {
      const callee = plain(call.getExpression());
      // Read first, because it tells most calls apart without following a name. An
      // import can have another name here, so an identifier alone is always followed.
      const isOther = Node.isPropertyAccessExpression(callee) && callee.getName() !== last;
      return !isOther && coreName(app, callee) === name;
    });
}

/**
 * The package that made `node`, through the app's variables: `otelOnCall({ meter })`.
 * `undefined` for what the app's own code makes, and for what a function of it is given.
 */
export function packageOf(app: UpgradeApp, node: Node | undefined, depth = 6): string | undefined {
  let root = plain(node);
  while (
    Node.isCallExpression(root) ||
    Node.isPropertyAccessExpression(root) ||
    Node.isAwaitExpression(root)
  ) {
    root = plain(root.getExpression());
  }
  const declaration = Node.isIdentifier(root) ? declarationOf(app, root) : undefined;
  const from = importedBy(declaration)?.module ?? wholeModule(declaration);
  if (declaration !== undefined && from !== undefined) {
    return isPackage(app, declaration.getSourceFile(), from) ? from : undefined;
  }
  // const { socket } = shared
  const variable = Node.isBindingElement(declaration)
    ? declaration.getParent().getParent()
    : declaration;
  return Node.isVariableDeclaration(variable) && depth > 0
    ? packageOf(app, variable.getInitializer(), depth - 1)
    : undefined;
}

/**
 * Every call of a function that goes by one of `names`: members of what an app calls
 * `initQuickdraw()`, so they count by their names. Another package can have one of the
 * same name, as Node's `createServer`, which takes a listener.
 */
export function callsNamed(app: UpgradeApp, ...names: readonly string[]): CallExpression[] {
  return filesWith(app, ...names)
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.CallExpression))
    .filter((call) => {
      const callee = plain(call.getExpression());
      const name = Node.isPropertyAccessExpression(callee)
        ? callee.getName()
        : Node.isIdentifier(callee)
          ? (importedBy(bindingOf(callee))?.name ?? callee.getText())
          : "";
      if (!names.includes(name)) {
        return false;
      }
      const from = packageOf(app, callee);
      return from === undefined || isCore(from);
    });
}

/** Every call that makes a server of quickdraw's, or a dispatcher or a test's app, which take the same options. */
export function serverCalls(app: UpgradeApp): CallExpression[] {
  return callsNamed(app, "createServer", "createDispatcher", "createTestApp");
}

/** Every property called `name` that an object of the app sets, `{ name }` included. */
export function propertiesCalled(
  app: UpgradeApp,
  name: string,
): (PropertyAssignment | ShorthandPropertyAssignment)[] {
  return filesWith(app, name)
    .flatMap((file) => [
      ...file.getDescendantsOfKind(SyntaxKind.PropertyAssignment),
      ...file.getDescendantsOfKind(SyntaxKind.ShorthandPropertyAssignment),
    ])
    .filter((property) => propertyName(property) === name);
}

/**
 * Whether another package can have set an option. What the app's own code sets is found
 * by the option's name, so a note that looks for that asks here about the rest.
 */
export function isOutside(app: UpgradeApp, option: Option): boolean {
  return option.state === "hidden" && option.by.some((it) => packageOf(app, it) !== undefined);
}

/** Why a finding can't be sure, when a part of the options is built somewhere else. */
export function unseen(option: string): string {
  return `its options are built outside of the call, so \`${option}\` may be there: look inside`;
}

/** A finding at each of `calls` whose options, its argument `index`, don't have `option`. */
export function withoutOption(
  app: UpgradeApp,
  calls: readonly CallExpression[],
  index: number,
  option: string,
  detail: (call: CallExpression) => string,
): Finding[] {
  return calls.flatMap((call) => {
    const found = optionOf(app, call.getArguments()[index], option);
    return found.state === "there"
      ? []
      : [app.at(call, found.state === "hidden" ? unseen(option) : detail(call))];
  });
}
