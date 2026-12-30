// A page that asks the schema of a contract's method: those of a kit aren't sent to a browser
// now. An app's own schemas are, so a method that `query` or `mutation` made is left out.

import { Node, SyntaxKind } from "ts-morph";
import { isTestFile } from "../../project";
import type { UpgradeApp } from "../app";
import { usesOf } from "../code/changes";
import { declarationOf, packageFolder } from "../code/names";
import { coreName, filesWith } from "../code/quickdraw";
import { optionOf, plain, setTo, within } from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

const SCHEMAS = ["input", "output"];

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

/** Where a schema of the method that `node` stands for is read: `node.input`, or through a `const`. */
function readsOf(app: UpgradeApp, node: Node): Node[] {
  const parent = node.getParent();
  if (parent !== undefined && ownerOf(parent) === node) {
    return SCHEMAS.includes(memberName(parent) ?? "") ? [parent] : [];
  }
  if (!Node.isVariableDeclaration(parent)) {
    return [];
  }
  const name = parent.getNameNode();
  return Node.isObjectBindingPattern(name)
    ? name
        .getElements()
        .filter((it) => SCHEMAS.includes(it.getPropertyNameNode()?.getText() ?? it.getName()))
    : usesOf(app, parent).flatMap((it) => readsOf(app, it));
}

/** The methods that a file takes out of a contract: `task.methods.update`, `task.methods[name]`. */
function placesOf(app: UpgradeApp, node: Node): Finding[] {
  const methods = ownerOf(node);
  if (methods === undefined || memberName(methods) !== "methods") {
    return [];
  }
  const name = memberName(node);
  return isOwn(app, ownerOf(methods), name)
    ? []
    : readsOf(app, node).map((read) =>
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
      ])
      .flatMap((node) => placesOf(app, node));
  },
};
