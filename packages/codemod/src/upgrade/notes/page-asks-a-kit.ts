// A page that asks the schema of a contract's method: those of a kit aren't sent to a browser
// now. An app's own schemas are, so a method that `query` or `mutation` made is left out.

import {
  type BindingElement,
  Node,
  type ObjectBindingPattern,
  type ParameterDeclaration,
  SyntaxKind,
  type VariableDeclaration,
} from "ts-morph";
import { isTestFile } from "../../project";
import type { UpgradeApp } from "../app";
import { usesOf } from "../code/changes";
import { declarationOf, packageFolder } from "../code/names";
import { coreName, filesWith } from "../code/quickdraw";
import { isAround, isFunction, keyOf } from "../code/syntax";
import { optionOf, plain, setTo, within } from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

const SCHEMAS = ["input", "output"];
/** What calls a function with each one of a list. */
const GOES_THROUGH = new Set([
  ...["map", "flatMap", "forEach", "filter", "reduce"],
  ...["some", "every", "find", "findIndex"],
]);

/** What gives something a name, or takes it apart. */
type Holder = VariableDeclaration | ParameterDeclaration | BindingElement;
interface Read {
  /** The method's, `undefined` when only running the code would tell. */
  readonly name: string | undefined;
  readonly read: Node;
}

/** The name of a member, `undefined` when only running the code would tell: `methods[name]`. */
function memberName(node: Node): string | undefined {
  if (Node.isPropertyAccessExpression(node)) {
    return node.getName();
  }
  const key = Node.isElementAccessExpression(node) ? node.getArgumentExpression() : undefined;
  return Node.isStringLiteral(key) ? key.getLiteralText() : undefined;
}

/** What `node` is a member of. */
function ownerOf(node: Node): Node | undefined {
  return Node.isPropertyAccessExpression(node) || Node.isElementAccessExpression(node)
    ? plain(node.getExpression())
    : undefined;
}

/** Whether the code shows that `name` of the contract isn't a kit's: `query` or `mutation` made it. */
function isOwn(app: UpgradeApp, contract: Node | undefined, name: string | undefined): boolean {
  const declaration = Node.isIdentifier(contract) ? declarationOf(app, contract) : undefined;
  const made = Node.isVariableDeclaration(declaration)
    ? plain(declaration.getInitializer())
    : undefined;
  if (name === undefined || !Node.isCallExpression(made)) {
    return false;
  }
  const methods = optionOf(app, made.getArguments().at(-1), "methods");
  const method = plain(setTo(within(app, methods, name)));
  const maker = Node.isCallExpression(method) ? coreName(app, method.getExpression()) : undefined;
  return maker === "query" || maker === "mutation";
}

/** The expression that `node` is, with the parentheses and type assertions around it. */
function outer(node: Node): Node {
  const parent = node.getParent();
  return isAround(parent) ? outer(parent) : node;
}

/** The parts of a pattern that take a schema of a method: `{ input }`. */
function schemasIn(pattern: ObjectBindingPattern): Node[] {
  return pattern.getElements().filter((it) => SCHEMAS.includes(keyOf(it)));
}

/** Where a schema of the method is read that a `const`, a parameter or a part of a pattern holds. */
function readsIn(app: UpgradeApp, holder: Holder | undefined): Node[] {
  const name = holder?.getNameNode();
  return Node.isObjectBindingPattern(name)
    ? schemasIn(name)
    : holder === undefined
      ? []
      : usesOf(app, holder).flatMap((it) => readsOf(app, it));
}

/** Where a schema of the method that `node` stands for is read: `node.input`, or through a `const`. */
function readsOf(app: UpgradeApp, node: Node): Node[] {
  const parent = outer(node).getParent();
  if (parent !== undefined && ownerOf(parent) === node) {
    return SCHEMAS.includes(memberName(parent) ?? "") ? [parent] : [];
  }
  return Node.isVariableDeclaration(parent) ? readsIn(app, parent) : [];
}

/** The same for one of `Object.entries`, which has the method behind its name: `[name, method]`. */
function readsOfEntry(app: UpgradeApp, holder: Holder | undefined): Node[] {
  const name = holder?.getNameNode();
  if (Node.isArrayBindingPattern(name)) {
    const method = name.getElements()[1];
    return Node.isBindingElement(method) ? readsIn(app, method) : [];
  }
  return Node.isIdentifier(name) && holder !== undefined
    ? usesOf(app, holder).flatMap((it) => {
        const parent = it.getParent();
        const key = Node.isElementAccessExpression(parent)
          ? parent.getArgumentExpression()
          : undefined;
        return parent !== undefined && key?.getText() === "1" ? readsOf(app, parent) : [];
      })
    : [];
}

/** Where a schema is read of the methods in a list: `list.map((method) => method.input)`, `for (const method of list)`. */
function readsOfList(
  app: UpgradeApp,
  list: Node,
  readsOfOne: (app: UpgradeApp, holder: Holder | undefined) => Node[],
): Node[] {
  const whole = outer(list);
  const parent = whole.getParent();
  if (Node.isVariableDeclaration(parent)) {
    return usesOf(app, parent).flatMap((it) => readsOfList(app, it, readsOfOne));
  }
  if (Node.isForOfStatement(parent) && parent.getExpression() === whole) {
    const each = parent.getInitializer();
    return Node.isVariableDeclarationList(each) ? readsOfOne(app, each.getDeclarations()[0]) : [];
  }
  const call = parent?.getParent();
  const member = Node.isPropertyAccessExpression(parent) ? parent.getName() : "";
  if (
    !Node.isCallExpression(call) ||
    call.getExpression() !== parent ||
    !GOES_THROUGH.has(member)
  ) {
    return [];
  }
  const each = plain(call.getArguments()[0]);
  const one = isFunction(each) ? each.getParameters()[member === "reduce" ? 1 : 0] : undefined;
  return [
    ...readsOfOne(app, one),
    // What it leaves is a list of the same
    ...(member === "filter" ? readsOfList(app, call, readsOfOne) : []),
  ];
}

/** What a file reads of all methods of a contract, `task.methods`: the name of the method, and where. */
function readsOfAll(app: UpgradeApp, node: Node): Read[] {
  const parent = outer(node).getParent();
  if (parent !== undefined && ownerOf(parent) === node) {
    const name = memberName(parent);
    return readsOf(app, parent).map((read) => ({ name, read }));
  }
  if (Node.isVariableDeclaration(parent)) {
    return readsOfAllIn(app, parent);
  }
  const [of] = Node.isCallExpression(parent) ? parent.getArguments() : [];
  const lists = Node.isCallExpression(parent) ? parent.getExpression().getText() : "";
  if (parent === undefined || of === undefined || plain(of) !== node) {
    return [];
  }
  const reads =
    lists === "Object.values"
      ? readsOfList(app, parent, readsIn)
      : lists === "Object.entries"
        ? readsOfList(app, parent, readsOfEntry)
        : [];
  return reads.map((read) => ({ name: undefined, read }));
}

/** The same for what holds them: `const methods = task.methods`, `const { update } = task.methods`. */
function readsOfAllIn(app: UpgradeApp, holder: Holder): Read[] {
  const name = holder.getNameNode();
  return Node.isObjectBindingPattern(name)
    ? name
        .getElements()
        .flatMap((it) =>
          it.getDotDotDotToken() === undefined
            ? readsIn(app, it).map((read) => ({ name: keyOf(it), read }))
            : readsOfAllIn(app, it),
        )
    : usesOf(app, holder).flatMap((it) => readsOfAll(app, it));
}

/** The schemas that a file reads of a contract's methods. `node` is any part of it, and most have none. */
function placesOf(app: UpgradeApp, node: Node): Finding[] {
  let contract: Node | undefined;
  let reads: Read[] = [];
  if (Node.isBindingElement(node)) {
    // const { methods } = task
    const from = node.getParent().getParent();
    if (keyOf(node) === "methods" && Node.isVariableDeclaration(from)) {
      contract = plain(from.getInitializer());
      reads = readsOfAllIn(app, node);
    }
  } else if (memberName(node) === "methods") {
    contract = ownerOf(node);
    reads = readsOfAll(app, node);
  }
  return reads
    .filter(({ name }) => !isOwn(app, contract, name))
    .map(({ name, read }) =>
      app.at(
        read,
        name === undefined
          ? "reads a schema of a method; the code doesn't show which one"
          : `reads a schema of \`${name}\`; nothing shows that it's the app's own`,
      ),
    );
}

export const pageAsksAKit: UpgradeNote = {
  id: "page-asks-a-kit",
  title: "A page has no schemas of the kits",
  todo: "If a kit made the method (`crud`, `search`, `sharing` or `admin`), check the value in the page with a schema of the app's own, or with a plain condition. In a browser, asking the kit's schema throws \"Contract schemas are not sent to the browser\". A schema that the app wrote itself, for a method of `query` or `mutation`, works as before, and so does code that only runs on a server or in a test.",
  detect: (app) => {
    const pages = new Set(
      filesWith(app, "@fitzzero/quickdraw-core/client")
        .map((file) => app.at(file).file)
        .filter((file) => !isTestFile(file))
        .map((file) => packageFolder(app, file)),
    );
    return filesWith(app, "methods")
      .filter((file) => {
        const path = app.at(file).file;
        const isServer = file.getFullText().includes("@fitzzero/quickdraw-core/server");
        return pages.has(packageFolder(app, path)) && !isTestFile(path) && !isServer;
      })
      .flatMap((file) => [
        ...file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression),
        ...file.getDescendantsOfKind(SyntaxKind.ElementAccessExpression),
        ...file.getDescendantsOfKind(SyntaxKind.BindingElement),
      ])
      .flatMap((node) => placesOf(app, node));
  },
};
