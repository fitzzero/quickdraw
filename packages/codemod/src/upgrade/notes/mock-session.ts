// A mock client whose session isn't known: it reads nothing until it is, as the real
// client does, so a test or a story that counted on its reads sees none.

import { Node, type ObjectLiteralExpression, type PropertyAssignment, SyntaxKind } from "ts-morph";
import type { UpgradeApp } from "../app";
import { callsOf, filesWith, propertiesCalled } from "../code/quickdraw";
import { optionOf, plain, propertyName, valueOf } from "../code/values";
import type { UpgradeNote } from "../notes";

/** All that a mock client's session can have. An object with something else is no session. */
const SESSION = new Set(["userId", "serviceAccess", "isConnected", "isKnown"]);

/** The objects that the code shows to be the session of a mock client. */
function sessions(app: UpgradeApp): Set<Node | undefined> {
  const started = callsOf(app, "createMockClient").map((call) => {
    const session = optionOf(app, call.getArguments()[1], "session");
    return session.state === "there" ? session.value : undefined;
  });
  const set = filesWith(app, "$session")
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.CallExpression))
    .filter((call) => {
      const callee = plain(call.getExpression());
      return Node.isPropertyAccessExpression(callee) && callee.getName() === "$session";
    })
    .map((call) => call.getArguments()[0]);
  // <qd.$Provider session={{ ... }}>
  const shown = filesWith(app, "$Provider")
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.JsxAttribute))
    .filter((attribute) => attribute.getNameNode().getText() === "session")
    .map((attribute) => {
      const value = attribute.getInitializer();
      return Node.isJsxExpression(value) ? value.getExpression() : undefined;
    });
  return new Set([...started, ...set, ...shown].map((node) => valueOf(app, node)));
}

function isUnknown(property: Node): property is PropertyAssignment {
  return (
    Node.isPropertyAssignment(property) && Node.isFalseLiteral(plain(property.getInitializer()))
  );
}

/** Whether `object` can be a session: with a `status` it's what `useQuickdraw()` returns, say. */
function canBeSession(object: ObjectLiteralExpression): boolean {
  return object
    .getProperties()
    .every((it) => Node.isSpreadAssignment(it) || SESSION.has(propertyName(it)));
}

export const mockSession: UpgradeNote = {
  id: "mock-session",
  title: "A mock client reads nothing while its session isn't known",
  todo: "Look at what the test or the story expects. With `isKnown: false` no query is read before `$session({ isKnown: true })`, and the same user who is known again reads each query once more, which `calls` counts.",
  detect: (app) => {
    if (callsOf(app, "createMockClient").length === 0) {
      return [];
    }
    const known = sessions(app);
    return propertiesCalled(app, "isKnown")
      .filter(isUnknown)
      .filter((property) => canBeSession(property.getParent()))
      .map((property) => {
        const object: ObjectLiteralExpression = property.getParent();
        return app.at(
          property,
          known.has(object)
            ? undefined
            : "the code doesn't show whether a mock client gets this session",
        );
      });
  },
};
