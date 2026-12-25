// `share: "all"` on a kit's method whose answer depends on who asks: one user got
// the rows of another. `defineService` refuses it, so the server doesn't start.

import {
  type BindingElement,
  Node,
  type ObjectLiteralExpression,
  type PropertyAssignment,
} from "ts-morph";
import type { UpgradeApp } from "../app";
import { bindingOf } from "../code/names";
import { coreName, propertiesCalled } from "../code/quickdraw";
import { membersOf } from "../code/services";
import { plain, textOf, valueOf } from "../code/values";
import type { UpgradeNote } from "../notes";

const KITS = new Set(["crud", "search", "sharing", "admin"].map((kit) => `${kit}.handlers`));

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

function isKit(app: UpgradeApp, node: Node | undefined): boolean {
  const value = valueOf(app, node);
  return Node.isCallExpression(value) && KITS.has(coreName(app, value.getExpression()) ?? "");
}

/** The variable whose value a pattern takes apart: `const { list } = crud.handlers(...)`. */
function takenFrom(element: BindingElement): Node | undefined {
  const variable = element.getParent().getParent();
  return Node.isVariableDeclaration(variable) ? variable.getInitializer() : undefined;
}

/** The kit's method that is spread as `...kit.list` or `...list`, `undefined` for anything else. */
function kitMethod(app: UpgradeApp, spread: Node | undefined): string | undefined {
  const value = plain(spread);
  if (Node.isPropertyAccessExpression(value)) {
    return isKit(app, value.getExpression()) ? value.getName() : undefined;
  }
  const binding = Node.isIdentifier(value) ? bindingOf(value) : undefined;
  return Node.isBindingElement(binding) && isKit(app, takenFrom(binding))
    ? (binding.getPropertyNameNode()?.getText() ?? binding.getName())
    : undefined;
}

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
      .map((it) => ({ spread: it.getExpression(), method: kitMethod(app, it.getExpression()) }))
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
