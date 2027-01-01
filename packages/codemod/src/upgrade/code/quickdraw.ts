// Where an app calls quickdraw. A function counts by where it's imported from, under
// whatever name, so an app's own function of the same name is none of quickdraw's.

import { isBuiltin } from "node:module";
import {
  type CallExpression,
  type Identifier,
  type JsxOpeningElement,
  type JsxSelfClosingElement,
  Node,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import type { UpgradeApp } from "../app";
import type { Finding } from "../notes";
import { callsOfOwn, functionOf, isOfCore } from "./changes";
import {
  declarationOf,
  exportedFrom,
  firstOf,
  importedBy,
  isCore,
  isPackage,
  membersFrom,
  moduleOf,
  modulesIn,
  sourcesOf,
  wholeModule,
} from "./names";
import {
  isAround,
  isFunction,
  keyOf,
  memberIn,
  mentionsOf,
  parametersOf,
  propertyName,
} from "./syntax";
import { onEveryPath, type Option, optionOf, plain, resultOf, setTo } from "./values";

/** The sources that have one of `words` in them: the only ones worth walking through. */
export function filesWith(app: UpgradeApp, ...words: readonly string[]): SourceFile[] {
  return app.sources.filter((file) => words.some((word) => file.getFullText().includes(word)));
}

/** What the code gives for `declaration`, a parameter or a part of one: its default, and what each call of the function has there. */
function givenTo(app: UpgradeApp, declaration: Node | undefined): Node[] {
  const isPart = Node.isBindingElement(declaration);
  const parameter = isPart ? declaration.getParent().getParent() : declaration;
  if (!Node.isParameterDeclaration(parameter)) {
    return [];
  }
  const fn = parameter.getParent();
  const index = isFunction(fn) ? parametersOf(fn).indexOf(parameter) : -1;
  const given = index < 0 ? [] : callsOfOwn(app, fn).map((call) => call.getArguments()[index]);
  const preset = isPart ? declaration.getInitializer() : undefined;
  return [
    preset,
    // The whole object where the code doesn't show its part.
    ...[parameter.getInitializer(), ...given].map((it) =>
      isPart ? (setTo(optionOf(app, it, keyOf(declaration))) ?? it) : it,
    ),
  ].filter((it) => it !== undefined);
}

/** What `name` stands for in the class around it: `setUp` of `this.setUp`, for `setUp = setupRedisAdapter`. */
function fieldOf(owner: Node, name: string): Node | undefined {
  const own = Node.isThisExpression(owner)
    ? owner.getFirstAncestor(Node.isClassDeclaration)?.getInstanceProperty(name)
    : undefined;
  return Node.isPropertyDeclaration(own) ? own.getInitializer() : undefined;
}

/** One search for a name: which modules count, and where it has been, so that it goes to each place once. */
interface Search {
  readonly isFrom: (module: string) => boolean;
  readonly seen: Set<Node>;
}

/** What quickdraw exports the thing as that `declaration` binds, also as another name for it. */
function coreNameOf(
  app: UpgradeApp,
  declaration: Node | undefined,
  search: Search,
): string | undefined {
  // `export default resolver` is its own declaration.
  if (Node.isExpression(declaration)) {
    return coreNameIn(app, declaration, search);
  }
  // A function that calls itself hands the same parameter on in each of these calls.
  if (declaration === undefined || search.seen.has(declaration)) {
    return undefined;
  }
  search.seen.add(declaration);
  const sources = sourcesOf(app, declaration);
  if (sources.length > 0) {
    return sources.find(({ module }) => search.isFrom(module))?.name;
  }
  if (Node.isVariableDeclaration(declaration)) {
    return coreNameIn(app, declaration.getInitializer(), search);
  }
  const whole = Node.isBindingElement(declaration)
    ? declaration.getParent().getParent()
    : undefined;
  return Node.isBindingElement(declaration) && Node.isVariableDeclaration(whole)
    ? coreMember(app, whole.getInitializer(), keyOf(declaration), search)
    : firstOf(givenTo(app, declaration), (it) => coreNameIn(app, it, search));
}

/** The same for the member `name` of `object`. */
function coreMember(
  app: UpgradeApp,
  object: Node | undefined,
  name: string,
  search: Search,
): string | undefined {
  const owner = plain(object);
  if (owner === undefined) {
    return undefined;
  }
  const binding = Node.isIdentifier(owner) ? declarationOf(app, owner) : undefined;
  const from = wholeModule(binding);
  if (binding !== undefined && from !== undefined) {
    const file = binding.getSourceFile();
    const own = search.isFrom(from) ? undefined : exportedFrom(app, file, from, name);
    return own === undefined
      ? membersFrom(app, file, from, name).find(({ module }) => search.isFrom(module))?.name
      : coreNameOf(app, own, search);
  }
  const whole = coreNameIn(app, owner, search);
  // An object or a class of the app's can have it too: `{ setUp: setupRedisAdapter }`
  const own = fieldOf(owner, name) ?? setTo(optionOf(app, owner, name));
  return whole === undefined ? coreNameIn(app, own, search) : `${whole}.${name}`;
}

/** The same for an expression, or a name in a type. */
function coreNameIn(app: UpgradeApp, node: Node | undefined, search: Search): string | undefined {
  const value = plain(node);
  if (value === undefined || search.seen.has(value)) {
    return undefined;
  }
  search.seen.add(value);
  if (Node.isIdentifier(value)) {
    return coreNameOf(app, declarationOf(app, value), search);
  }
  // In a type, `core.CallRecord` is a qualified name.
  if (Node.isQualifiedName(value)) {
    return coreMember(app, value.getLeft(), value.getRight().getText(), search);
  }
  const member = Node.isPropertyAccessExpression(value) ? memberIn(value) : undefined;
  if (member !== undefined) {
    return coreMember(app, member.owner, member.name, search);
  }
  // With more than its `this`, what the bound function gets isn't what the other one gets.
  const isSame = Node.isCallExpression(value) && value.getArguments().length < 2;
  return isSame ? coreNameIn(app, boundIn(value), search) : undefined;
}

/**
 * What quickdraw exports `node` as, with the members after it: `setupRedisAdapter`,
 * `admin.contract`. That also goes for another name of the app's for it: a `const`, a member, a
 * parameter, a class's field, a `bind`, or what a file hands on with `export *`. `undefined`
 * for anything that doesn't come from quickdraw, or from those of its entries that `isFrom` picks.
 */
export function coreName(
  app: UpgradeApp,
  node: Node | undefined,
  isFrom: (module: string) => boolean = isCore,
): string | undefined {
  return coreNameIn(app, node, { isFrom, seen: new Set() });
}

/** The parameter that gets the argument `index` of `call`, in a function of the app's own. */
function takerOf(app: UpgradeApp, call: CallExpression, index: number): Node | undefined {
  const fn = functionOf(app, plain(call.getExpression()));
  return fn && parametersOf(fn)[index];
}

/** What else the code calls the thing that `name` stands for here: `start` for `createServer`, in the forms of `namesOf`. */
function otherName(app: UpgradeApp, name: Identifier): string | undefined {
  const parent = name.getParent();
  // { createServer: start }, and { start = createServer }
  if (Node.isBindingElement(parent)) {
    const isValue = [parent.getPropertyNameNode(), parent.getInitializer()].includes(name);
    return isValue ? parent.getName() : undefined;
  }
  if (Node.isExportSpecifier(parent) || Node.isImportSpecifier(parent)) {
    return parent.getNameNode() === name ? parent.getAliasNode()?.getText() : undefined;
  }
  // qd.createServer, and qd.createServer.bind(qd)
  const isMember = Node.isPropertyAccessExpression(parent) && parent.getName() !== "bind";
  let value: Node = isMember ? parent : name;
  while (isAround(value.getParent()) || boundIn(value.getParent()?.getParent()) === value) {
    const around = value.getParentOrThrow();
    value = isAround(around) ? around : around.getParentOrThrow();
  }
  return holderName(app, value);
}

/** Whether `value` is something of quickdraw's, or a variable that has it: `r` for `const r = resolver`. */
function isCores(app: UpgradeApp, value: Node, depth = 3): boolean {
  const declaration = Node.isIdentifier(value) ? declarationOf(app, value) : undefined;
  const holder = Node.isBindingElement(declaration)
    ? declaration.getParent().getParent()
    : declaration;
  const held = Node.isVariableDeclaration(holder) ? plain(holder.getInitializer()) : undefined;
  const isName = Node.isIdentifier(held) || Node.isPropertyAccessExpression(held);
  return isOfCore(app, value) || (isName && depth > 0 && isCores(app, held, depth - 1));
}

/** The name of what holds `value`: a variable, a member, a class's field, or the parameter that gets it. */
function holderName(app: UpgradeApp, value: Node): string | undefined {
  const holder = value.getParent();
  if (Node.isPropertyAssignment(holder)) {
    return propertyName(holder);
  }
  if (Node.isPropertyDeclaration(holder)) {
    return holder.getName();
  }
  // start(setupRedisAdapter), and then the name of the parameter. Much is called `admin` that
  // an app hands to its functions, so only what is quickdraw's has another name there.
  const index = Node.isCallExpression(holder) ? holder.getArguments().indexOf(value) : -1;
  const taker =
    Node.isCallExpression(holder) && index >= 0 && isCores(app, value)
      ? takerOf(app, holder, index)
      : holder;
  const own =
    Node.isVariableDeclaration(taker) ||
    Node.isParameterDeclaration(taker) ||
    Node.isBindingElement(taker)
      ? taker.getNameNode()
      : undefined;
  return Node.isIdentifier(own) ? own.getText() : undefined;
}

/**
 * `name`, and what else the app calls it: `export { admin as adminKit }`,
 * `const { createServer: start } = qd`, `const start = qd.createServer`.
 */
function namesOf(app: UpgradeApp, name: string, depth = 2): string[] {
  const others = filesWith(app, name)
    .flatMap((file) => mentionsOf(file, name))
    .flatMap((it) => otherName(app, it) ?? [])
    .filter((it) => it !== name);
  const again = [...new Set(others)].flatMap((it) =>
    depth > 0 ? namesOf(app, it, depth - 1) : [it],
  );
  return [name, ...again];
}

/** What the app calls the member `name` of something called by one of `owners`: `const { contract: make } = admin`. */
function takenAs(app: UpgradeApp, owners: readonly string[], name: string): string[] {
  const taken = filesWith(app, ...owners)
    .flatMap((file) => mentionsOf(file, name))
    .flatMap((it) => {
      const element = it.getParent();
      const own = Node.isBindingElement(element) ? element.getNameNode() : undefined;
      return Node.isIdentifier(own) ? [own.getText()] : [];
    });
  return [...new Set(taken)].flatMap((it) => namesOf(app, it));
}

/** Those of the nodes that `nodesIn` finds in a file whose `calleeOf` is what quickdraw exports as `name`. */
function named<T extends Node>(
  app: UpgradeApp,
  name: string,
  nodesIn: (file: SourceFile) => readonly T[],
  calleeOf: (node: T) => Node,
): T[] {
  const [first = name, ...more] = name.split(".");
  const member = more.at(-1);
  const owners = namesOf(app, first);
  const words = [...owners, ...(member === undefined ? [] : takenAs(app, owners, member))];
  const names = new Set([...words, member ?? first]);
  return filesWith(app, ...words).flatMap((file) => {
    // What a file exports as its default has any name where it's imported.
    const defaults = file
      .getImportDeclarations()
      .map((it) => it.getDefaultImport()?.getText() ?? "");
    return nodesIn(file).filter((node) => {
      const callee = plain(calleeOf(node));
      // Read first, because it tells most of them apart without following a name.
      const text = Node.isIdentifier(callee)
        ? callee.getText()
        : Node.isPropertyAccessExpression(callee)
          ? callee.getName()
          : undefined;
      const isOther = text !== undefined && !names.has(text) && !defaults.includes(text);
      return !isOther && coreName(app, callee) === name;
    });
  });
}

/** Every call of the function that quickdraw exports as `name` (`admin.contract`). */
export function callsOf(app: UpgradeApp, name: string): CallExpression[] {
  return named(
    app,
    name,
    (file) => file.getDescendantsOfKind(SyntaxKind.CallExpression),
    (call) => call.getExpression(),
  );
}

/** Every element of the component that quickdraw exports as `name`: `<QuickdrawProvider url="/">`. */
export function elementsOf(
  app: UpgradeApp,
  name: string,
): (JsxOpeningElement | JsxSelfClosingElement)[] {
  return named(
    app,
    name,
    (file) => [
      ...file.getDescendantsOfKind(SyntaxKind.JsxOpeningElement),
      ...file.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
    ],
    (element) => element.getTagNameNode(),
  );
}

/** What a chain of members and calls starts with, `presets` for `options.socket = presets.local()`. */
function startOf(node: Node | undefined): Node | undefined {
  let root = plain(Node.isBinaryExpression(node) ? node.getRight() : node);
  while (
    Node.isCallExpression(root) ||
    Node.isPropertyAccessExpression(root) ||
    Node.isAwaitExpression(root)
  ) {
    root = plain(root.getExpression());
  }
  return root;
}

/**
 * The package that made `node`, through the app's variables: `otelOnCall({ meter })`.
 * `undefined` for what the app's own code makes, and for what a function of it is given.
 */
export function packageOf(app: UpgradeApp, node: Node | undefined, depth = 6): string | undefined {
  const root = startOf(node);
  const declaration = Node.isIdentifier(root) ? declarationOf(app, root) : undefined;
  const whole = wholeModule(declaration);
  const from = whole === undefined ? sourcesOf(app, declaration).map((it) => it.module) : [whole];
  if (declaration !== undefined && from.length > 0) {
    return from.find((it) => isPackage(app, declaration.getSourceFile(), it));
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
  // A file can take a member out of a module that takes it out of this one.
  if (depth <= 0) {
    return { name };
  }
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
  if (depth <= 0) {
    return undefined;
  }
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
const STRANGERS = new Set(["http-proxy", "miragejs", "restify", "socket.io", "vite"]);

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
 * A finding at a server's `call` whose options the code doesn't show. It's a guess when
 * another package's function gets them and none of them is one that a server has.
 */
export function unseenAt(app: UpgradeApp, call: CallExpression, detail: string): Finding {
  const origin = originOf(app, call.getExpression());
  const { owner } = origin ?? {};
  const isStrange =
    (origin !== undefined && exporterOf(app, origin) !== undefined) ||
    (owner !== undefined && !isCore(owner) && isPackage(app, call.getSourceFile(), owner));
  const isShown = ["services", "auth", "socket", "onCall"].some(
    (name) => optionOf(app, call.getArguments()[0], name).state === "there",
  );
  return { ...app.at(call, detail), ...(isStrange && !isShown ? { isGuess: true } : {}) };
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

/** Whether `file` itself names a module of quickdraw's: in an import, or to hand something on. */
function namesCore(file: SourceFile): boolean {
  return [...file.getImportDeclarations(), ...file.getExportDeclarations()].some((it) =>
    isCore(moduleOf(it) ?? ""),
  );
}

/**
 * Whether `file` has something of quickdraw's: an import of it, or of a file of the app's
 * that names it. That goes for a whole module too, and for what a barrel hands on.
 */
export function knowsQuickdraw(app: UpgradeApp, file: SourceFile): boolean {
  const isKnown = (binding: Node | undefined): boolean => {
    const from = binding?.getSourceFile();
    const isOther = from !== undefined && from !== file && namesCore(from);
    return isOther || sourcesOf(app, binding).some(({ module }) => isCore(module));
  };
  return (
    namesCore(file) ||
    file.getImportDeclarations().some((it) => {
      const names = [
        it.getDefaultImport(),
        ...it.getNamedImports().map((one) => one.getAliasNode() ?? one.getNameNode()),
      ];
      const isNamed = names.some((name) => name !== undefined && isKnown(declarationOf(app, name)));
      const isWhole = it.getNamespaceImport() !== undefined;
      return isNamed || (isWhole && modulesIn(app, file, moduleOf(it) ?? "").some(namesCore));
    })
  );
}

/**
 * Whether `node` can be something that no code of the app's shows: what another package
 * made, or a JSON file, also as what a function of the app's gets or has as a default.
 */
function isUnwritten(
  app: UpgradeApp,
  node: Node | undefined,
  seen: Set<Node> = new Set(),
): boolean {
  const root = startOf(node);
  const declaration = Node.isIdentifier(root) ? declarationOf(app, root) : root;
  if (declaration === undefined || seen.has(declaration)) {
    return false;
  }
  seen.add(declaration);
  if (packageOf(app, node) !== undefined || importedBy(declaration)?.module.endsWith(".json")) {
    return true;
  }
  const holder = Node.isBindingElement(declaration)
    ? declaration.getParent().getParent()
    : declaration;
  const given = Node.isObjectLiteralExpression(root)
    ? root.getProperties().flatMap((it) => (Node.isSpreadAssignment(it) ? it.getExpression() : []))
    : Node.isVariableDeclaration(holder)
      ? [holder.getInitializer()]
      : givenTo(app, declaration);
  return given.some((it) => isUnwritten(app, it, seen));
}

/**
 * Whether another package can have set an option. What the app's own code sets is found
 * by the option's name, so a note that looks for that asks here about the rest.
 */
export function isOutside(app: UpgradeApp, option: Option): boolean {
  return option.state === "hidden" && option.by.some((it) => isUnwritten(app, it));
}

/** Why a finding can't be sure, when a part of the options is built somewhere else. */
export function unseen(option: string): string {
  return `its options are built outside of the call, so \`${option}\` may be there: look inside`;
}

/** The same for an option that the call itself has, or a `const`, though a condition can leave it out or change it. */
function chosen(option: string): string {
  return `\`${option}\` can have more than one value here, or none: look at each`;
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
