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

/** A `share: "all"` beside a kit's method, and the method's name. */
interface Shared {
  readonly property: PropertyAssignment;
  readonly method: string;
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
      .map((it) => kitMethod(app, it.getExpression()))
      .filter((method) => method !== undefined && !ALLOWED.has(method))
      .map((method) => ({ property, method: method ?? "" }));
  });
}

export const kitShareAll: UpgradeNote = {
  id: "kit-share-all",
  title: "A kit's method can't be `share: \"all\"` when its answer depends on who asks",
  todo: 'Write `share: "caller"`, which still runs the same call of one user only once. With `"all"` the server doesn\'t start.',
  detect: (app) =>
    sharedMethods(app).map(({ property, method }) =>
      app.at(
        property,
        REFUSED.has(method)
          ? `on \`${method}\``
          : `on \`${method}\`, a name of the contract's own: only \`get\` may stay \`"all"\``,
      ),
    ),
  fix: (app) => {
    for (const { property, method } of sharedMethods(app)) {
      const written = plain(property.getInitializer());
      // A constant that holds "all" can be used for other methods too.
      if (REFUSED.has(method) && Node.isStringLiteral(written)) {
        written.setLiteralValue("caller");
      }
    }
  },
};
