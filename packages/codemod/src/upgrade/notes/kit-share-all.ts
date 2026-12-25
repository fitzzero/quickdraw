// `share: "all"` on a kit's method whose answer depends on who asks: one user got
// the rows of another. `defineService` refuses it, so the server doesn't start.

import { Node, type ObjectLiteralExpression, type PropertyAssignment } from "ts-morph";
import type { UpgradeApp } from "../app";
import { kitMethodOf } from "../code/kits";
import { coreName, propertiesCalled } from "../code/quickdraw";
import { membersOf } from "../code/services";
import { plain, textOf, valueOf } from "../code/values";
import type { UpgradeNote } from "../notes";

/** The methods that answer each caller with what that caller may see. */
const REFUSED = new Set([
  "list",
  "getMany",
  "search",
  "listShares",
  "listMembers",
  "adminList",
  "adminGet",
]);

/** The rest of what the kits can make. A name in neither can be a contract's own for one of them. */
const ALLOWED = new Set(["get", "adminMeta", "adminSubscribers"]);

/** Whether the code shows what is spread: a method of the app's own, or something else of quickdraw's. */
function isShown(app: UpgradeApp, spread: Node): boolean {
  const value = plain(spread);
  const owner = Node.isPropertyAccessExpression(value)
    ? valueOf(app, value.getExpression())
    : undefined;
  const isOther =
    Node.isCallExpression(owner) && coreName(app, owner.getExpression()) !== undefined;
  return isOther || membersOf(app, spread).hidden.length === 0;
}

/** A `share: "all"` beside a kit's method, and the method's name. */
interface Shared {
  readonly property: PropertyAssignment;
  /** `undefined` when the code doesn't show what method that is. */
  readonly method: string | undefined;
}

function sharedMethods(app: UpgradeApp): Shared[] {
  return propertiesCalled(app, "share").flatMap((property): Shared[] => {
    if (!Node.isPropertyAssignment(property) || textOf(app, property.getInitializer()) !== "all") {
      return [];
    }
    const object: ObjectLiteralExpression = property.getParent();
    return object
      .getProperties()
      .filter((it) => Node.isSpreadAssignment(it))
      .map((it) => ({
        spread: it.getExpression(),
        method: kitMethodOf(app, it.getExpression())?.name,
      }))
      .filter(({ spread, method }) =>
        method === undefined ? !isShown(app, spread) : !ALLOWED.has(method),
      )
      .map(({ method }) => ({ property, method }));
  });
}

function detailOf(method: string | undefined): string {
  if (method === undefined) {
    return "the code doesn't show whether this is a kit's method";
  }
  return REFUSED.has(method)
    ? `on \`${method}\``
    : `on \`${method}\`, a name of the contract's own: only \`get\` may stay \`"all"\``;
}

export const kitShareAll: UpgradeNote = {
  id: "kit-share-all",
  title: "A kit's method can't be `share: \"all\"` when its answer depends on who asks",
  todo: 'Write `share: "caller"`, which still runs the same call of one user only once. With `"all"` the server doesn\'t start.',
  detect: (app) =>
    sharedMethods(app).map(({ property, method }) => app.at(property, detailOf(method))),
  fix: (app) => {
    for (const { property, method } of sharedMethods(app)) {
      const written = plain(property.getInitializer());
      // A constant that holds "all" can be used for other methods too.
      if (REFUSED.has(method ?? "") && Node.isStringLiteral(written)) {
        written.setLiteralValue("caller");
      }
    }
  },
};
