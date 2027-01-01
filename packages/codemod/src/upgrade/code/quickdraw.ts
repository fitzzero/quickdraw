// Where an app calls quickdraw. A function counts by where it's imported from, under
// whatever name, so an app's own function of the same name is none of quickdraw's.

import { isBuiltin } from "node:module";
import {
  type BinaryExpression,
  type CallExpression,
  type Identifier,
  Node,
  type PropertyAssignment,
  type ShorthandPropertyAssignment,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import type { UpgradeApp } from "../app";
import type { Finding } from "../notes";
import { isOfCore } from "./changes";
import {
  bindingOf,
  declarationOf,
  exportedFrom,
  importedBy,
  isCore,
  isPackage,
  wholeModule,
} from "./names";
import { isAround, keyOf, memberIn, mentionsOf, propertyName } from "./syntax";
import {
  nameIn,
  onEveryPath,
  type Option,
  optionOf,
  plain,
  resultOf,
  setTo,
  textOf,
} from "./values";

/** The sources that have one of `words` in them: the only ones worth walking through. */
export function filesWith(app: UpgradeApp, ...words: readonly string[]): SourceFile[] {
  return app.sources.filter((file) => words.some((word) => file.getFullText().includes(word)));
}

/**
 * What quickdraw exports `node` as, with the members after it: `setupRedisAdapter`,
 * `admin.contract`. `undefined` for anything that doesn't come from quickdraw, or from
 * those of its entries that `isFrom` picks.
 */
export function coreName(
  app: UpgradeApp,
  node: Node | undefined,
  isFrom: (module: string) => boolean = isCore,
): string | undefined {
  const value = plain(node);
  if (Node.isIdentifier(value)) {
    const source = importedBy(declarationOf(app, value));
    return source !== undefined && isFrom(source.module) ? source.name : undefined;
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
    return isFrom(from) ? name : undefined;
  }
  const whole = coreName(app, owner, isFrom);
  return whole === undefined ? undefined : `${whole}.${name}`;
}

/** What else the code calls the thing that `name` stands for here: `start` for `createServer`, in the forms of `namesOf`. */
function otherName(name: Identifier): string | undefined {
  const parent = name.getParent();
  if (Node.isBindingElement(parent)) {
    return parent.getPropertyNameNode() === name ? parent.getName() : undefined;
  }
  if (Node.isExportSpecifier(parent) || Node.isImportSpecifier(parent)) {
    return parent.getNameNode() === name ? parent.getAliasNode()?.getText() : undefined;
  }
  // qd.createServer, and qd.createServer.bind(qd)
  let value: Node = Node.isPropertyAccessExpression(parent) ? parent : name;
  while (isAround(value.getParent()) || boundIn(value.getParent()?.getParent()) === value) {
    const around = value.getParentOrThrow();
    value = isAround(around) ? around : around.getParentOrThrow();
  }
  const holder = value.getParent();
  if (Node.isPropertyAssignment(holder)) {
    return propertyName(holder);
  }
  const own = Node.isVariableDeclaration(holder) ? holder.getNameNode() : undefined;
  return Node.isIdentifier(own) ? own.getText() : undefined;
}

/**
 * `name`, and what else the app calls it: `export { admin as adminKit }`,
 * `const { createServer: start } = qd`, `const start = qd.createServer`.
 */
function namesOf(app: UpgradeApp, name: string, depth = 2): string[] {
  const others = filesWith(app, name)
    .flatMap((file) => mentionsOf(file, name))
    .flatMap((it) => otherName(it) ?? [])
    .filter((it) => it !== name);
  const again = [...new Set(others)].flatMap((it) =>
    depth > 0 ? namesOf(app, it, depth - 1) : [it],
  );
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

/** The function that `node` binds: `qd.createServer` for `qd.createServer.bind(qd)`. */
function boundIn(node: Node | undefined): Node | undefined {
  const member = Node.isCallExpression(node) ? memberIn(plain(node.getExpression())) : undefined;
  return member?.name === "bind" ? member.owner : undefined;
}

/** Where a function comes from that the app calls. */
interface Origin {
  /** What it's called there. */
  readonly name: string;
  /** The import that brings it, or the whole module that it's a member of, when that leads out of the app. */
  readonly source?: { readonly module: string; readonly at: Node };
  /** The module that brings the object which has it, `realtime` for `realtime.createServer`, when that leads out of the app. */
  readonly owner?: string;
  /** That object as the code names it, when nothing shows more about the member. */
  readonly object?: Node;
}

/** The member `name` of `owner`: the app's own object or module can have another function under that name. */
function originOfMember(
  app: UpgradeApp,
  owner: Node | undefined,
  name: string,
  depth: number,
): Origin {
  const target = plain(owner);
  const declaration = Node.isIdentifier(target) ? declarationOf(app, target) : undefined;
  const source = importedBy(declaration);
  // import * as http from "node:http", and import http from "node:http"
  const isDefault = source?.name === "default";
  const whole = isDefault ? source.module : wholeModule(declaration);
  if (declaration !== undefined && whole !== undefined) {
    const own = exportedFrom(app, declaration.getSourceFile(), whole, name);
    const there = { name, source: { module: whole, at: declaration } };
    return originOfDeclaration(app, own, depth - 1) ?? there;
  }
  const own = originOf(app, setTo(optionOf(app, target, name)), depth - 1);
  return own ?? { name, object: target, ...(source === undefined ? {} : { owner: source.module }) };
}

function originOfDeclaration(
  app: UpgradeApp,
  declaration: Node | undefined,
  depth: number,
): Origin | undefined {
  const source = importedBy(declaration);
  if (declaration !== undefined && source !== undefined) {
    return { name: source.name, source: { module: source.module, at: declaration } };
  }
  if (Node.isBindingElement(declaration)) {
    // const { createServer: start } = qd
    const whole = declaration.getParent().getParent();
    const owner = Node.isVariableDeclaration(whole) ? whole.getInitializer() : undefined;
    return originOfMember(app, owner, keyOf(declaration), depth - 1);
  }
  return Node.isVariableDeclaration(declaration)
    ? originOf(app, declaration.getInitializer(), depth - 1)
    : undefined;
}

/** Where the function comes from that `callee` names, through the names that the app has for it. */
function originOf(app: UpgradeApp, callee: Node | undefined, depth = 8): Origin | undefined {
  const value = plain(callee);
  if (depth <= 0) {
    return undefined;
  }
  if (Node.isIdentifier(value)) {
    return originOfDeclaration(app, declarationOf(app, value), depth) ?? { name: value.getText() };
  }
  const member = memberIn(value);
  return member === undefined
    ? boundIn(value) && originOf(app, boundIn(value), depth - 1)
    : originOfMember(app, member.owner, member.name, depth);
}

/** The package that exports a function itself, as Node does with its `createServer`. */
function exporterOf(app: UpgradeApp, { source }: Origin): string | undefined {
  return source !== undefined &&
    !isCore(source.module) &&
    isPackage(app, source.at.getSourceFile(), source.module)
    ? source.module
    : undefined;
}

/** A call, and where its function comes from. */
interface Named {
  readonly call: CallExpression;
  readonly origin: Origin;
}

/**
 * Every call of a function that goes by one of `names` where it comes from: what an app
 * calls `initQuickdraw()` has them as members, and the app can have other names for them.
 */
function callsTo(app: UpgradeApp, names: readonly string[]): Named[] {
  const all = new Set(names.flatMap((name) => namesOf(app, name)));
  return filesWith(app, ...all)
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.CallExpression))
    .flatMap((call): Named[] => {
      const callee = plain(call.getExpression());
      const name = Node.isIdentifier(callee) ? callee.getText() : memberIn(callee)?.name;
      const origin = all.has(name ?? "") ? originOf(app, callee) : undefined;
      if (origin === undefined) {
        return [];
      }
      // An import that this can't follow, through a path of the app's own, counts by its name.
      const isLost = origin.source !== undefined && exporterOf(app, origin) === undefined;
      const isNamed = names.includes(origin.name) || (isLost && all.has(origin.name));
      return isNamed ? [{ call, origin }] : [];
    });
}

/** Every call that makes a service, by whatever name. */
export function serviceCalls(app: UpgradeApp): CallExpression[] {
  return callsTo(app, ["defineService"]).map(({ call }) => call);
}

/** Packages without quickdraw whose servers have nothing to do with its own, as Node's haven't. */
const STRANGERS = new Set(["socket.io", "vite"]);

/** What makes a server of quickdraw's, or a dispatcher or a test's app, which take the same options. */
const MAKERS = ["createServer", "createDispatcher", "createTestApp"];

/**
 * Every call of one of `makers`, by whatever name the app has it. Other packages have
 * functions of these names too, and Node's never count.
 * A company's package can hand on what it gets, and add the `services` itself. So its
 * function counts with `services`, with one of the options `asked` for, and when the code
 * doesn't show what it gets.
 */
export function serverCalls(
  app: UpgradeApp,
  asked: readonly string[] = [],
  makers: readonly string[] = MAKERS,
): CallExpression[] {
  return callsTo(app, makers)
    .filter(({ call, origin }) => {
      const from = exporterOf(app, origin);
      const [options] = call.getArguments();
      const isGiven = (name: string): boolean => optionOf(app, options, name).state !== "missing";
      const isStranger = (module: string): boolean => isBuiltin(module) || STRANGERS.has(module);
      return from === undefined || (!isStranger(from) && ["services", ...asked].some(isGiven));
    })
    .map(({ call }) => call);
}

/**
 * Whether the code shows that the function which `call` calls is quickdraw's: an import of
 * it, or a member of what `initQuickdraw()` gave. A parameter, a class of the app's and what
 * another package made can have one of the same name, so whose that is stays open.
 */
export function isQuickdraws(app: UpgradeApp, call: CallExpression): boolean {
  const origin = originOf(app, call.getExpression());
  if (origin?.source !== undefined) {
    return isCore(origin.source.module);
  }
  const maker = resultOf(app, origin?.object);
  return Node.isCallExpression(maker) && isOfCore(app, maker);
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
    .filter((property) => nameIn(app, property) === name);
}

/** Every assignment to a member called `name`: `options.name = value`, `options["name"] = value`. */
export function assignmentsTo(app: UpgradeApp, name: string): BinaryExpression[] {
  return filesWith(app, name)
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.BinaryExpression))
    .filter((it) => {
      const place = plain(it.getLeft());
      const isAssignment = /^(?:\?\?|\|\||&&)?=$/u.test(it.getOperatorToken().getText());
      const key = Node.isElementAccessExpression(place)
        ? textOf(app, place.getArgumentExpression())
        : memberIn(place)?.name;
      return isAssignment && key === name;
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

/** The same for an option that the call itself has, or a `const`, and that a condition can leave out or change. */
function chosen(option: string): string {
  return `a condition decides about \`${option}\`: look at both sides`;
}

/** Why `option`, called `name`, isn't sure to be there, or to have one value. */
export function openFor(option: Option, name: string): string {
  const isShown =
    option.state === "there" && option.isIndirect !== true && option.isReplaced !== true;
  return isShown ? chosen(name) : unseen(name);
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
    const { state } = onEveryPath(found);
    return state === "there"
      ? []
      : [app.at(call, state === "hidden" ? openFor(found, option) : detail(call))];
  });
}
