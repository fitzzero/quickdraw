// What an app's code does to an object after it's written out: `options.retries = 3`,
// `Object.assign(options, more)`, or a function that gets the object and sets something on
// it. A literal shows an object only as far as nothing of this touches it.

import {
  type BindingElement,
  type CallExpression,
  type Identifier,
  type NewExpression,
  Node,
  type ParameterDeclaration,
  type SourceFile,
  SyntaxKind,
  type VariableDeclaration,
} from "ts-morph";
import type { UpgradeApp } from "../app";
import {
  bindingOf,
  declarationOf,
  exportedFrom,
  followed,
  isCore,
  sourcesOf,
  wholeModule,
} from "./names";
import {
  bracketed,
  isAround,
  isFunction,
  keyOf,
  mentionsOf,
  parametersOf,
  plain,
  propertyName,
  wholeOf,
  type Written,
  writtenValue,
} from "./syntax";

/** The names that lead from an object to a part of it. `undefined` is one that the code doesn't show. */
type Path = readonly (string | undefined)[];

/** Something that is set on an object by code that stands elsewhere. */
interface Change {
  readonly node: Node;
  /**
   * What is set: `["socket", "retries"]` by `options.socket.retries = 3`. Nothing by
   * `options = other`, after which the variable has another object.
   */
  readonly path: Path;
  /**
   * Whether the code doesn't show that it is: a function of another package gets the object,
   * for example. That can add an option. It isn't taken to replace one that is written out.
   */
  readonly isMaybe: boolean;
}

/** The methods of a list that change it. */
const CHANGES_LIST = new Set([
  ...["push", "unshift", "pop", "shift", "splice"],
  ...["sort", "reverse", "fill", "copyWithin"],
]);

/** What sets something on its first argument, by names that it's given. */
export const SETS: ReadonlySet<string> = new Set([
  ...["Object.defineProperty", "Object.defineProperties", "Object.setPrototypeOf"],
  ...["Reflect.set", "Reflect.defineProperty", "Reflect.deleteProperty"],
]);

/** What only looks at what it gets, with whatever stands after the dot: the language's own, and a test's `expect`. */
const LOOKS = new Set([
  ...["Array", "Boolean", "Error", "JSON", "Map", "Number", "Object", "Promise", "Reflect"],
  ...["Set", "String", "WeakMap", "console", "expect", "structuredClone"],
]);

/**
 * Functions that change nothing of what they get, by their names: those that keep it or log
 * it, and quickdraw's own, which an app has from its `initQuickdraw()`.
 */
const KEEPS = new Set([
  ...["add", "push", "unshift", "debug", "error", "fatal", "info", "log", "trace", "warn"],
  ...["createDispatcher", "createServer", "createTestApp", "defineService"],
]);

/** Whether something is put into `place`, or taken out: `place = 1`, `place++`, `delete place`, `[place] = list`. */
export function isAssigned(place: Node): boolean {
  const parent = place.getParent();
  if (Node.isBinaryExpression(parent)) {
    const operator = parent.getOperatorToken().getKind();
    const isAssignment =
      operator >= SyntaxKind.FirstAssignment && operator <= SyntaxKind.LastAssignment;
    return isAssignment && parent.getLeft() === place;
  }
  if (Node.isPrefixUnaryExpression(parent) || Node.isPostfixUnaryExpression(parent)) {
    return [SyntaxKind.PlusPlusToken, SyntaxKind.MinusMinusToken].includes(
      parent.getOperatorToken(),
    );
  }
  if (Node.isForOfStatement(parent) || Node.isForInStatement(parent)) {
    return parent.getInitializer() === place;
  }
  // ({ url: options.url } = env), and [options.url] = urls
  if (Node.isPropertyAssignment(parent)) {
    return isAssigned(parent.getParent());
  }
  return Node.isArrayLiteralExpression(parent)
    ? isAssigned(parent)
    : Node.isDeleteExpression(parent);
}

/** All of `options.socket["retries"]!` for the `options` in it, and the names on the way. */
export function reach(use: Node): { readonly top: Node; readonly path: Path } {
  const path: (string | undefined)[] = [];
  let top = use;
  for (let parent = top.getParent(); parent !== undefined; parent = top.getParent()) {
    if (Node.isPropertyAccessExpression(parent) && parent.getExpression() === top) {
      path.push(parent.getName());
    } else if (Node.isElementAccessExpression(parent) && parent.getExpression() === top) {
      const name = plain(parent.getArgumentExpression());
      path.push(Node.isStringLiteral(name) ? name.getLiteralValue() : undefined);
    } else if (!isAround(parent)) {
      break;
    }
    top = parent;
  }
  return { top, path };
}

/** Whether `parent` can come to `node` itself: `node ?? {}`, `isOn ? node : other`. */
function isChoice(parent: Node | undefined, node: Node): parent is Node {
  return (
    (Node.isConditionalExpression(parent) && parent.getCondition() !== node) ||
    (Node.isBinaryExpression(parent) &&
      /^(?:&&|\|\||\?\?|,)$/u.test(parent.getOperatorToken().getText()))
  );
}

/** The literal that has `node` in it, `{ redis: { options } }`, and the names that lead from there to `node`. */
export function boxOf(node: Node): {
  readonly box: Node;
  readonly keys: readonly string[];
} {
  const keys: string[] = [];
  let box = node;
  for (let parent = box.getParent(); parent !== undefined; parent = box.getParent()) {
    if (Node.isPropertyAssignment(parent) || Node.isShorthandPropertyAssignment(parent)) {
      keys.unshift(propertyName(parent));
    } else if (
      !Node.isObjectLiteralExpression(parent) &&
      !isAround(parent) &&
      !isChoice(parent, box)
    ) {
      break;
    }
    box = parent;
  }
  return { box, keys };
}

/** What `changes` to an object are to its part that `keys` lead to. Another object in the part's place is none. */
function toPart(changes: readonly Change[], keys: readonly string[]): Change[] {
  return changes.flatMap((it) => {
    const isThere = keys.every((key, index) => [undefined, key].includes(it.path[index]));
    const path = it.path.slice(keys.length);
    // A function that the code doesn't show got all of it, and can reach the part.
    const own = path.length === 0 && it.path.includes(undefined) ? [undefined] : path;
    return isThere && own.length > 0 ? [{ ...it, path: own }] : [];
  });
}

/** The name that `variable` binds: that of a `const`, a parameter or a part of a pattern, unless it's a pattern itself. */
function nameOf(variable: Node): Identifier | undefined {
  const name =
    Node.isVariableDeclaration(variable) ||
    Node.isParameterDeclaration(variable) ||
    Node.isBindingElement(variable)
      ? variable.getNameNode()
      : undefined;
  return Node.isIdentifier(name) ? name : undefined;
}

/** The names that `Object.assign` takes from `source`. */
function namesIn(app: UpgradeApp, source: Node): (string | undefined)[] {
  const name = plain(source);
  const value = Node.isIdentifier(name) ? named(app, name) : name;
  if (!Node.isObjectLiteralExpression(value)) {
    return [undefined];
  }
  return value
    .getProperties()
    .map((it) =>
      Node.isSpreadAssignment(it) || bracketed(it) !== undefined ? undefined : propertyName(it),
    );
}

/** The changes to an object that something else has too, as `holder`: a parameter, another `const`, or a pattern. */
function changesBy(
  app: UpgradeApp,
  holder: BindingElement | ParameterDeclaration | VariableDeclaration,
  isMade: boolean,
): Change[] {
  const names = holder.getNameNode();
  if (!Node.isObjectBindingPattern(names)) {
    return toPart(changesOf(app, holder, isMade), []);
  }
  // What is taken out by its name is still a part of the object. The rest is a new one.
  return names
    .getElements()
    .filter((element) => element.getDotDotDotToken() === undefined)
    .flatMap((element) =>
      changesBy(app, element, isMade).map((it) => ({
        ...it,
        path: [keyOf(element), ...it.path],
      })),
    );
}

/** Whether nothing takes what `call` gives, so that it's there for what it does: `applyDefaults(options);`. */
function isForEffect(call: Node): boolean {
  const parent = call.getParent();
  if (Node.isArrowFunction(parent)) {
    // plugins.forEach((plugin) => plugin(options))
    const user = parent.getParentIfKind(SyntaxKind.CallExpression)?.getExpression();
    return Node.isPropertyAccessExpression(user) && user.getName() === "forEach";
  }
  const isPassedOn =
    isAround(parent) ||
    Node.isAwaitExpression(parent) ||
    Node.isVoidExpression(parent) ||
    isChoice(parent, call);
  return Node.isExpressionStatement(parent) || (isPassedOn && isForEffect(parent));
}

/** The function that `declaration` is, or what a `const` holds. */
function heldBy(declaration: Node | undefined): Node | undefined {
  return Node.isVariableDeclaration(declaration)
    ? plain(declaration.getInitializer())
    : declaration;
}

/** What `node` stands for when it's a name. */
function named(app: UpgradeApp, node: Node | undefined): Node | undefined {
  return Node.isIdentifier(node) ? heldBy(declarationOf(app, node)) : undefined;
}

/** The function of the app's own that is called, with its body: `harden`, or `helpers.harden` of a module or an object. */
export function functionOf(app: UpgradeApp, callee: Node | undefined): Written | undefined {
  let fn = named(app, callee);
  if (Node.isPropertyAccessExpression(callee)) {
    const [owner, name] = [plain(callee.getExpression()), callee.getName()];
    const from = Node.isIdentifier(owner) ? wholeModule(bindingOf(owner)) : undefined;
    const object = named(app, owner);
    if (from !== undefined) {
      fn = heldBy(exportedFrom(app, callee.getSourceFile(), from, name));
    } else if (Node.isObjectLiteralExpression(object)) {
      const property = object.getProperty(name);
      const value = property === undefined ? undefined : plain(writtenValue(property));
      fn = named(app, value) ?? value;
    }
  }
  return isFunction(fn) && fn.getBody() !== undefined ? fn : undefined;
}

/** What a chain of members and calls starts with: `admin` for `admin.handlers(contract).adminList`. */
function rootOf(node: Node | undefined): Node | undefined {
  let root = plain(node);
  while (Node.isPropertyAccessExpression(root) || Node.isCallExpression(root)) {
    root = plain(root.getExpression());
  }
  return root;
}

/** Whether `callee` is one of quickdraw's own functions. */
export function isOfCore(app: UpgradeApp, callee: Node | undefined): boolean {
  const root = rootOf(callee);
  const declaration = Node.isIdentifier(root) ? declarationOf(app, root) : undefined;
  const whole = wholeModule(declaration);
  const from = whole === undefined ? sourcesOf(app, declaration).map((it) => it.module) : [whole];
  return from.some(isCore);
}

/** Whether what `callee` names changes nothing of what it gets. */
function isHarmless(app: UpgradeApp, callee: Node | undefined): boolean {
  const name = Node.isPropertyAccessExpression(callee) ? callee.getName() : callee?.getText();
  return (
    isOfCore(app, callee) || KEEPS.has(name ?? "") || LOOKS.has(rootOf(callee)?.getText() ?? "")
  );
}

/** Where a call gets an object: in which argument, and the names that lead from there to it. */
interface Argument {
  readonly index: number;
  readonly keys: readonly string[];
}

/**
 * What `call` does to the object that it gets. When the code doesn't show the function,
 * that can be anything for an object that the function around it makes and returns
 * (`isMade`). For another one it's only a doubt, when nothing takes what the call gives.
 */
function changesIn(
  app: UpgradeApp,
  call: CallExpression | NewExpression,
  { index, keys }: Argument,
  isMade: boolean,
): Change[] {
  const callee = plain(call.getExpression());
  const [name, all] = [callee?.getText() ?? "", { node: call, path: [undefined] }];
  const isTarget = index === 0 && keys.length === 0;
  if (isTarget && name === "Object.assign") {
    const sources = call.getArguments().slice(1);
    return sources.flatMap((source) =>
      namesIn(app, source).map((it) => ({ node: source, path: [it], isMaybe: false })),
    );
  }
  if (isTarget && SETS.has(name)) {
    return [{ ...all, isMaybe: false }];
  }
  const fn = functionOf(app, callee);
  if (fn !== undefined) {
    const parameter = parametersOf(fn)[index];
    return parameter === undefined || parameter.isRestParameter()
      ? []
      : toPart(changesBy(app, parameter, isMade), keys).map((it) => ({ ...it, node: call }));
  }
  return !isHarmless(app, callee) && (isMade || isForEffect(call))
    ? [{ ...all, isMaybe: !isMade }]
    : [];
}

/** Whether a function returns `node`, or something that has it in it. */
function isGivenBack(node: Node): boolean {
  const parent = wholeOf(node).getParent();
  return Node.isReturnStatement(parent) || Node.isArrowFunction(parent);
}

/** Whether something else has `node` from now on, which can change it: `all = [node]`, `this.options = node`. */
function isHeld(node: Node): boolean {
  const parent = node.getParent();
  return (
    Node.isArrayLiteralExpression(parent) ||
    Node.isPropertyDeclaration(parent) ||
    (Node.isBinaryExpression(parent) &&
      parent.getOperatorToken().getKind() === SyntaxKind.EqualsToken)
  );
}

/** The changes that one use of a variable makes to what it holds. */
function changesAt(app: UpgradeApp, use: Node, isMade: boolean): Change[] {
  const { top, path } = reach(use);
  if (isAssigned(top)) {
    return [{ node: top.getParentOrThrow(), path, isMaybe: false }];
  }
  const { box, keys } = boxOf(top);
  const parent = box.getParentOrThrow();
  const any = { node: parent, path: [...path, undefined] };
  const inside = (changes: readonly Change[]): Change[] =>
    changes.map((it) => ({ ...it, path: [...path, ...it.path] }));
  if (Node.isVariableDeclaration(parent)) {
    // const same = options, and const context = { options }
    return inside(toPart(changesBy(app, parent, isMade), keys));
  }
  if (Node.isCallExpression(parent) || Node.isNewExpression(parent)) {
    if (parent.getExpression() !== box) {
      const index = parent.getArguments().indexOf(box);
      return inside(changesIn(app, parent, { index, keys }, isMade));
    }
    // names.push("get")
    return CHANGES_LIST.has(path.at(-1) ?? "")
      ? [{ node: parent, path: [...path.slice(0, -1), undefined], isMaybe: false }]
      : [];
  }
  // What a function makes counts as shown only when each use of it is known to change nothing.
  const isKnown = path.length > 0 || Node.isSpreadAssignment(parent) || isGivenBack(top);
  return isHeld(box) || (isMade && !isKnown) ? [{ ...any, isMaybe: false }] : [];
}

/** What a file can call the thing with the name `mention`: `own` in `import { options as own }`, also in a pattern. */
function renamed(mention: Identifier): string | undefined {
  const parent = mention.getParent();
  if (Node.isImportSpecifier(parent) || Node.isExportSpecifier(parent)) {
    return parent.getNameNode() === mention ? parent.getAliasNode()?.getText() : undefined;
  }
  // const { options: own } = await import("./config")
  return Node.isBindingElement(parent) && parent.getPropertyNameNode() === mention
    ? parent.getName()
    : undefined;
}

/** Whether `mention` is the member of a module that has `variable` under this name: `config.options`. */
function isMemberFor(app: UpgradeApp, mention: Identifier, variable: Node): boolean {
  const member = mention.getParent();
  if (!Node.isPropertyAccessExpression(member) || member.getNameNode() !== mention) {
    return false;
  }
  const owner = plain(member.getExpression());
  const space = Node.isIdentifier(owner) ? declarationOf(app, owner) : undefined;
  const from = wholeModule(space);
  return (
    space !== undefined &&
    from !== undefined &&
    exportedFrom(app, space.getSourceFile(), from, mention.getText()) === variable
  );
}

/** Where files other than `variable`'s own name it, under the names that they have for it. */
function usesElsewhere(app: UpgradeApp, variable: Node, name: string): Node[] {
  const own = variable.getSourceFile();
  const names = new Set([name]);
  const uses: Node[] = [];
  // A name that is found on the way is looked for too.
  for (const word of names) {
    const mentions = app.sources
      .filter((it) => it !== own && it.getFullText().includes(word))
      .flatMap((it) => mentionsOf(it, word));
    for (const mention of mentions) {
      const other = renamed(mention);
      const parent = mention.getParentOrThrow();
      if (other !== undefined) {
        // `export { options as socket }` of what the file imports itself
        const isOwn =
          Node.isExportSpecifier(parent) && !parent.getExportDeclaration().hasModuleSpecifier();
        const isSame = (isOwn ? declarationOf(app, mention) : followed(app, parent)) === variable;
        names.add(isSame ? other : word);
      } else if (isMemberFor(app, mention, variable)) {
        uses.push(parent);
      } else if (!Node.isImportSpecifier(parent) && declarationOf(app, mention) === variable) {
        uses.push(mention);
      }
    }
  }
  return uses;
}

/** Where the app names `variable` again, in other files too when it's exported: a name, or a member of a module. */
export function usesOf(app: UpgradeApp, variable: Node): Node[] {
  const isNamed = Node.isFunctionDeclaration(variable);
  const own = isNamed ? variable.getNameNode() : nameOf(variable);
  if (own === undefined) {
    return [];
  }
  const uses = mentionsOf(own.getSourceFile(), own.getText()).filter(
    (it) => it !== own && bindingOf(it) === variable,
  );
  const statement = Node.isVariableDeclaration(variable)
    ? variable.getVariableStatement()
    : isNamed
      ? variable
      : undefined;
  const exported = uses.flatMap((it) => {
    const specifier = it.getParent();
    return Node.isExportSpecifier(specifier) ? [renamed(it) ?? it.getText()] : [];
  });
  const names = statement?.hasExportKeyword() === true ? [own.getText(), ...exported] : exported;
  return [...uses, ...new Set(names.flatMap((name) => usesElsewhere(app, variable, name)))];
}

/** The calls of the app's own function `fn`, by the name that it has. */
export function callsOfOwn(app: UpgradeApp, fn: Node): CallExpression[] {
  const holder = Node.isFunctionDeclaration(fn) ? fn : wholeOf(fn).getParent();
  const uses =
    Node.isFunctionDeclaration(holder) || Node.isVariableDeclaration(holder)
      ? usesOf(app, holder)
      : [];
  return uses.flatMap((use) => {
    const call = use.getParent();
    return Node.isCallExpression(call) && call.getExpression() === use ? [call] : [];
  });
}

/** The changes to what each variable of a file holds, as long as the file has this text. */
interface Known {
  readonly text: string;
  readonly made: Map<Node, readonly Change[]>;
  readonly others: Map<Node, readonly Change[]>;
}

const known = new WeakMap<SourceFile, Known>();

/**
 * What the code does later to the object that `variable` holds: a `const`, a parameter or a
 * part of a pattern. `isMade` when a function makes that object and returns it.
 */
function changesOf(app: UpgradeApp, variable: Node, isMade = false): readonly Change[] {
  if (nameOf(variable) === undefined) {
    return [];
  }
  const file = variable.getSourceFile();
  const text = file.getFullText();
  let all = known.get(file);
  if (all?.text !== text) {
    all = { text, made: new Map(), others: new Map() };
    known.set(file, all);
  }
  const changes = isMade ? all.made : all.others;
  if (!changes.has(variable)) {
    // An end for a circle: a function that hands the object to itself.
    changes.set(variable, []);
    const uses = usesOf(app, variable);
    const isReturned = uses.some((use) => {
      const { top, path } = reach(use);
      return path.length === 0 && isGivenBack(top);
    });
    changes.set(
      variable,
      uses.flatMap((use) => changesAt(app, use, isMade || isReturned)),
    );
  }
  return changes.get(variable) ?? [];
}

/** Whether the code gives `variable` another value later: `given = other`, in an `if` too. */
export function isReassigned(app: UpgradeApp, variable: Node): boolean {
  return changesOf(app, variable).some(({ path, isMaybe }) => path.length === 0 && !isMaybe);
}

/** The variable that holds an object, and the names that lead from it to the object. */
interface Place {
  readonly variable: Node;
  readonly path: readonly string[];
}

function partOf(places: readonly Place[], name: string): Place[] {
  return places.map(({ variable, path }) => ({ variable, path: [...path, name] }));
}

/** The same for what `variable` was taken out of: `options` with `socket`, for `const { socket } = options`. */
function sourceOf(app: UpgradeApp, variable: Node, depth: number): Place[] {
  if (Node.isBindingElement(variable)) {
    const whole = variable.getParent().getParent();
    return Node.isVariableDeclaration(whole)
      ? partOf(placesOf(app, whole.getInitializer(), depth), keyOf(variable))
      : [];
  }
  // const socket = options.socket
  const from = Node.isVariableDeclaration(variable) ? plain(variable.getInitializer()) : undefined;
  return Node.isPropertyAccessExpression(from) ? placesOf(app, from, depth) : [];
}

/** The variables through which the code can change the object that `node` stands for. */
function placesOf(app: UpgradeApp, node: Node | undefined, depth = 6): Place[] {
  const value = plain(node);
  if (value === undefined || depth === 0) {
    return [];
  }
  if (Node.isPropertyAccessExpression(value)) {
    return partOf(placesOf(app, value.getExpression(), depth - 1), value.getName());
  }
  if (Node.isIdentifier(value)) {
    const variable = declarationOf(app, value);
    return variable === undefined
      ? []
      : [{ variable, path: [] }, ...sourceOf(app, variable, depth - 1)];
  }
  // The literal itself: in a `const`, or in an object that is
  let parent = value.getParent();
  while (isAround(parent)) {
    parent = parent.getParent();
  }
  if (Node.isVariableDeclaration(parent)) {
    return [{ variable: parent, path: [] }];
  }
  return Node.isPropertyAssignment(parent)
    ? partOf(placesOf(app, parent.getParent(), depth - 1), propertyName(parent))
    : [];
}

/** Something that the code sets later on an object. */
export interface Later {
  /** The option that is set, `undefined` when it can be any. */
  readonly name: string | undefined;
  readonly node: Node;
  /** Whether it only may be: then what the object has already is still there. */
  readonly isMaybe: boolean;
}

/** What the code sets later on the object that `node` stands for: a name, a member of one, or a literal. */
export function laterOn(app: UpgradeApp, node: Node | undefined): Later[] {
  return placesOf(app, node).flatMap(({ variable, path }) =>
    changesOf(app, variable).flatMap(({ path: set, node: at, isMaybe }) => {
      // A name that isn't shown can be this one, and what holds the object can be another one.
      const isThere = path.every((name, index) => [undefined, name].includes(set[index]));
      // `options.socket.retries = 3` leaves `options` its `socket`.
      const isDeeper = set.length > path.length + 1;
      return isThere && !isDeeper ? [{ name: set[path.length], node: at, isMaybe }] : [];
    }),
  );
}

/** What sets the option `name` later on that object, or may; the surest one. */
export function laterSet(app: UpgradeApp, node: Node | undefined, name: string): Later | undefined {
  const all = laterOn(app, node).filter((it) => it.name === undefined || it.name === name);
  return all.find(({ isMaybe }) => !isMaybe) ?? all[0];
}
