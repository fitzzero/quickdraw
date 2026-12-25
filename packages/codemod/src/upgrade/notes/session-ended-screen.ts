// A web app that asks `isKnown` and never `status`: once the server ends a session,
// nobody is known any more, so such an app shows its loading screen for good.

import { type BindingElement, Node, type SourceFile, SyntaxKind } from "ts-morph";
import { isTestFile } from "../../project";
import type { UpgradeApp } from "../app";
import { bindingOf, packageFolder } from "../code/names";
import { coreName, filesWith } from "../code/quickdraw";
import { plain } from "../code/values";
import type { UpgradeNote } from "../notes";

const HOOK = "useQuickdraw";

/** Whether `node` is `useQuickdraw()`, or a variable that holds what it returned. */
function isSession(app: UpgradeApp, node: Node | undefined): boolean {
  const value = plain(node);
  if (Node.isIdentifier(value)) {
    const binding = bindingOf(value);
    return Node.isVariableDeclaration(binding) && isSession(app, binding.getInitializer());
  }
  return Node.isCallExpression(value) && coreName(app, value.getExpression()) === HOOK;
}

function nameOf(element: BindingElement): string {
  return element.getPropertyNameNode()?.getText() ?? element.getName();
}

/** Where a file reads `isKnown`, and whether it reads the session's `status`. */
function readsOf(app: UpgradeApp, file: SourceFile): { known: Node[]; readsStatus: boolean } {
  const known: Node[] = [];
  let readsStatus = false;
  for (const pattern of file.getDescendantsOfKind(SyntaxKind.ObjectBindingPattern)) {
    const elements = pattern.getElements();
    const isKnown = elements.find((element) => nameOf(element) === "isKnown");
    const variable = pattern.getParent();
    const taken = Node.isVariableDeclaration(variable) && isSession(app, variable.getInitializer());
    if (isKnown !== undefined) {
      known.push(isKnown);
    }
    // An app's own hook can hand the session on. `isKnown` beside it tells that it does.
    readsStatus ||=
      (taken || isKnown !== undefined) && elements.some((element) => nameOf(element) === "status");
  }
  const accesses = file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression);
  const asked = accesses.filter((access) => access.getName() === "isKnown");
  known.push(...asked);
  // A component can get the session as a prop. What `isKnown` is read from is one.
  const owners = new Set(asked.map((access) => access.getExpression().getText()));
  readsStatus ||= accesses
    .filter((access) => access.getName() === "status")
    .map((access) => access.getExpression())
    .some((owner) => owners.has(owner.getText()) || isSession(app, owner));
  return { known, readsStatus };
}

export const sessionEndedScreen: UpgradeNote = {
  id: "session-ended-screen",
  title: "A session that the server ends signs the user out on the screen too",
  todo: 'While `isKnown` is false, show the sign-in when `status` is `"disconnected"` or `"refused"`, and the loading screen otherwise, as `AuthGate` in the README does. Once a session is signed out elsewhere, revoked or expired, `isKnown` stays false, and a screen that asks for nothing else never stops loading.',
  detect: (app) => {
    const packages = new Map<string, { known: Node[]; readsStatus: boolean }>();
    for (const file of filesWith(app, "isKnown", HOOK)) {
      const path = app.at(file).file;
      if (!isTestFile(path)) {
        const folder = packageFolder(app, path);
        const reads = readsOf(app, file);
        const before = packages.get(folder);
        packages.set(folder, {
          known: [...(before?.known ?? []), ...reads.known],
          readsStatus: reads.readsStatus || before?.readsStatus === true,
        });
      }
    }
    return [...packages.values()]
      .filter(({ readsStatus }) => !readsStatus)
      .flatMap(({ known }) =>
        known.map((node) => app.at(node, "reads `isKnown`, and nothing here reads `status`")),
      );
  },
};
