// Where an app calls quickdraw. A function counts by where it's imported from, under
// whatever name, so an app's own function of the same name is none of quickdraw's.

import { isBuiltin } from "node:module";
import {
  type BinaryExpression,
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
  // options.socket = presets.socket
  let root = plain(Node.isBinaryExpression(node) ? node.getRight() : node);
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
 * The package that exports `callee` itself, as Node does with its `createServer`. A member
 * of something that a package made has none: `qd.createServer`, where a package that
 * several apps share has the `qd`.
 */
function exporterOf(app: UpgradeApp, callee: Node | undefined): string | undefined {
  const isMember = Node.isPropertyAccessExpression(callee);
  const owner = isMember ? plain(callee.getExpression()) : callee;
  const declaration = Node.isIdentifier(owner) ? declarationOf(app, owner) : undefined;
  const source = importedBy(declaration);
  // import * as http from "node:http", and import http from "node:http"
  const isWhole = source === undefined || source.name === "default";
  const from = isMember && !isWhole ? undefined : (source?.module ?? wholeModule(declaration));
  return declaration !== undefined &&
    from !== undefined &&
    !isCore(from) &&
    isPackage(app, declaration.getSourceFile(), from)
    ? from
    : undefined;
}

/** Every call of a function that goes by one of `names`: what an app calls `initQuickdraw()` has them as members. */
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
      return names.includes(name);
    });
}

/**
 * Every call that makes a server of quickdraw's, or a dispatcher or a test's app, which take
 * the same options. Other packages have functions of these names too: Node's never count,
 * and another one's doesn't without `services`, which quickdraw's need.
 */
export function serverCalls(app: UpgradeApp): CallExpression[] {
  return callsNamed(app, "createServer", "createDispatcher", "createTestApp").filter((call) => {
    const from = exporterOf(app, plain(call.getExpression()));
    const services = (): Option => optionOf(app, call.getArguments()[0], "services");
    return from === undefined || (!isBuiltin(from) && services().state !== "missing");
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

/** Every assignment to a member called `name`: `options.name = value`. */
export function assignmentsTo(app: UpgradeApp, name: string): BinaryExpression[] {
  return filesWith(app, name)
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.BinaryExpression))
    .filter((it) => {
      const place = plain(it.getLeft());
      const isAssignment = /^(?:\?\?|\|\||&&)?=$/u.test(it.getOperatorToken().getText());
      return isAssignment && Node.isPropertyAccessExpression(place) && place.getName() === name;
    });
}

/** Whether the code shows that `option` is what `setter`, a property or an assignment, sets. */
export function isSetBy(option: Option, setter: Node): boolean {
  return option.state === "there"
    ? option.node === setter
    : option.state === "hidden" && option.by.includes(setter);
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
