// A web app that asks `isKnown` and never `status`: once the server ends a session,
// nobody is known any more, so such an app shows its loading screen for good.

import { Node, type SourceFile, SyntaxKind } from "ts-morph";
import { isTestFile } from "../../project";
import type { UpgradeApp } from "../app";
import { bindingOf, packageFolder } from "../code/names";
import { coreName, filesWith } from "../code/quickdraw";
import { keyOf, plain, resultOf } from "../code/values";
import type { UpgradeNote } from "../notes";

const HOOK = "useQuickdraw";

/** A place where a file reads a member, and what it reads that from. */
interface Read {
  readonly node: Node;
  readonly from: Node;
}

/** Every place where `file` reads the member `name`: `session.name`, and `{ name }` in a pattern. */
function readsOf(file: SourceFile, name: string): Read[] {
  const taken = file.getDescendantsOfKind(SyntaxKind.ObjectBindingPattern).flatMap((pattern) => {
    const holder = pattern.getParent();
    const whole = Node.isVariableDeclaration(holder) ? holder.getInitializer() : undefined;
    return pattern
      .getElements()
      .filter((it) => keyOf(it) === name)
      .map((node) => ({ node, from: whole ?? pattern }));
  });
  const asked = file
    .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
    .filter((access) => access.getName() === name)
    .map((node) => ({ node, from: node.getExpression() }));
  return [...taken, ...asked];
}

/** Whether `node` is `useQuickdraw()`: called there, in a variable, or by a hook of the app's that hands it on. */
function isSession(app: UpgradeApp, node: Node): boolean {
  const value = resultOf(app, node);
  return Node.isCallExpression(value) && coreName(app, value.getExpression()) === HOOK;
}

/** Whether two expressions are one thing. A variable of the same name in another component is another one. */
function isSame(a: Node, b: Node): boolean {
  const [one, other] = [plain(a), plain(b)];
  if (Node.isPropertyAccessExpression(one) && Node.isPropertyAccessExpression(other)) {
    return one.getName() === other.getName() && isSame(one.getExpression(), other.getExpression());
  }
  if (Node.isThisExpression(one) && Node.isThisExpression(other)) {
    const [mine, theirs] = [one, other].map((it) => it.getFirstAncestor(Node.isClassDeclaration));
    return mine === theirs;
  }
  if (Node.isIdentifier(one) && Node.isIdentifier(other)) {
    const binding = bindingOf(one);
    return binding !== undefined && binding === bindingOf(other);
  }
  return one === other;
}

export const sessionEndedScreen: UpgradeNote = {
  id: "session-ended-screen",
  title: "A session that the server ends signs the user out on the screen too",
  todo: 'While `isKnown` is false, show the sign-in when `status` is `"disconnected"` or `"refused"`, and the loading screen otherwise, as `AuthGate` in the README does. Once a session is signed out elsewhere, revoked or expired, `isKnown` stays false, and a screen that asks for nothing else never stops loading.',
  detect: (app) => {
    const filesOf = (word: string): SourceFile[] =>
      filesWith(app, word).filter((file) => !isTestFile(app.at(file).file));
    const folderOf = (file: SourceFile): string => packageFolder(app, app.at(file).file);
    const known = filesOf("isKnown").flatMap((file) =>
      readsOf(file, "isKnown").map((read) => ({ ...read, folder: folderOf(file) })),
    );
    const readsStatus = (folder: string): boolean =>
      filesOf("status")
        .filter((file) => folderOf(file) === folder)
        .flatMap((file) => readsOf(file, "status"))
        // What has an `isKnown` is a session too: a prop, or what a hook of the app's makes.
        .some(({ from }) => isSession(app, from) || known.some((it) => isSame(it.from, from)));
    const folders = new Set(known.map(({ folder }) => folder));
    const ended = new Set([...folders].filter(readsStatus));
    return known
      .filter(({ folder }) => !ended.has(folder))
      .map(({ node }) => app.at(node, "reads `isKnown`, and nothing here reads `status`"));
  },
};
