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
import { bindingOf, declarationOf, importedBy, isCore, moduleOf } from "./names";
import { optionOf, plain, propertyName } from "./values";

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
  const binding = Node.isIdentifier(owner) ? bindingOf(owner) : undefined;
  if (Node.isNamespaceImport(binding)) {
    const from = moduleOf(binding.getFirstAncestorByKindOrThrow(SyntaxKind.ImportDeclaration));
    return from !== undefined && isCore(from) ? name : undefined;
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
 * Every call that makes a server of quickdraw's, or a dispatcher or a test's app, which
 * take the same options. The first two are members of what an app calls
 * `initQuickdraw()`, so they count by their names.
 */
export function serverCalls(app: UpgradeApp): CallExpression[] {
  return filesWith(app, "createServer", "createDispatcher", "createTestApp")
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.CallExpression))
    .filter((call) => {
      const callee = plain(call.getExpression());
      const name = Node.isPropertyAccessExpression(callee)
        ? callee.getName()
        : Node.isIdentifier(callee)
          ? (importedBy(bindingOf(callee))?.name ?? callee.getText())
          : "";
      if (!["createServer", "createDispatcher", "createTestApp"].includes(name)) {
        return false;
      }
      // Node's own `createServer`, which takes a listener, and any other package's.
      const root = Node.isPropertyAccessExpression(callee) ? callee.getExpression() : callee;
      const source = importedBy(Node.isIdentifier(root) ? declarationOf(app, root) : undefined);
      return source === undefined || isCore(source.module);
    });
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
