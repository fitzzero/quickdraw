// `share: "all"` on a kit's method whose answer depends on who asks: one user got
// the rows of another. `defineService` refuses it, so the server doesn't start.

import {
  Node,
  type ObjectLiteralExpression,
  type PropertyAssignment,
  type ShorthandPropertyAssignment,
} from "ts-morph";
import type { UpgradeApp } from "../app";
import { kitMethodIn, kitMethodOf } from "../code/kits";
import { coreName, propertiesCalled } from "../code/quickdraw";
import { definedIn, membersOf, servicesOf } from "../code/services";
import {
  isWhole,
  type Option,
  optionIn,
  plain,
  setTo,
  textOf,
  valueOf,
  writtenValue,
} from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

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

/** Why the kit's method `name` can't be `"all"`, `undefined` when it can. */
function refusalOf(name: string): string | undefined {
  if (ALLOWED.has(name)) {
    return undefined;
  }
  return REFUSED.has(name)
    ? `on \`${name}\``
    : `on \`${name}\`, a name of the contract's own: only \`get\` may stay \`"all"\``;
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

/** A `share: "all"` beside something that is spread, and why it's refused or may be. */
interface Shared {
  readonly property: PropertyAssignment | ShorthandPropertyAssignment;
  /** The kit's method, `undefined` when the code doesn't show what is spread. */
  readonly method: string | undefined;
  readonly detail: string;
}

function sharedMethods(app: UpgradeApp): Shared[] {
  return propertiesCalled(app, "share")
    .filter((property) => textOf(app, writtenValue(property)) === "all")
    .flatMap((property) => {
      const object: ObjectLiteralExpression = property.getParent();
      const spreads = object.getProperties().filter((it) => Node.isSpreadAssignment(it));
      return spreads.flatMap((it): Shared[] => {
        const spread = it.getExpression();
        const method = kitMethodOf(app, spread)?.name;
        const isClear = method === undefined && isShown(app, spread);
        const detail =
          method === undefined
            ? "the code doesn't show whether this is a kit's method"
            : refusalOf(method);
        return isClear || detail === undefined ? [] : [{ property, method, detail }];
      });
    });
}

/** Whether an option of a kit's method is as the kit made it: the code shows nobody else who may set it. */
function isAsMade(app: UpgradeApp, option: Option): boolean {
  return option.state === "hidden" && option.by.every((it) => kitMethodOf(app, it) !== undefined);
}

/** The kits' methods in services whose `share` isn't written beside them, or can't be read there. */
function sharedElsewhere(app: UpgradeApp): Finding[] {
  return servicesOf(app)
    .flatMap(({ call }) => definedIn(app, call, "methods").members)
    .flatMap((member) => {
      const { node, value } = member;
      const method = kitMethodIn(app, member)?.name;
      const detail = method === undefined ? undefined : refusalOf(method);
      const share = optionIn(app, member, "share");
      const isVarying = share.state === "there" && share.isVarying === true;
      const mode = isVarying ? undefined : textOf(app, setTo(share));
      if (detail === undefined || mode === "caller" || share.state === "missing") {
        return [];
      }
      if (share.state === "there" && mode === "all" && isWhole(share)) {
        const isBeside = share.node.getParent() === valueOf(app, value);
        // It's the kit's handler that the server refuses.
        const why = isAsMade(app, optionIn(app, member, "handler"))
          ? "; it comes from what is spread here"
          : ", if its `handler` is still the kit's";
        return isBeside ? [] : [app.at(node, `${detail}${why}`)];
      }
      // What a kit makes has no `share` that it would refuse.
      const doubt = `${detail}, if its \`share\` is \`"all"\`: the code doesn't show that`;
      return isAsMade(app, share) ? [] : [app.at(node, doubt)];
    });
}

export const kitShareAll: UpgradeNote = {
  id: "kit-share-all",
  title: "A kit's method can't be `share: \"all\"` when its answer depends on who asks",
  todo: 'Write `share: "caller"`, which still runs the same call of one user only once. With `"all"` the server doesn\'t start.',
  detect: (app) => [
    ...sharedMethods(app).map(({ property, detail }) => app.at(property, detail)),
    ...sharedElsewhere(app),
  ],
  fix: (app) => {
    for (const { property, method } of sharedMethods(app)) {
      const written = plain(writtenValue(property));
      // A constant that holds "all" can be used for other methods too.
      if (REFUSED.has(method ?? "") && Node.isStringLiteral(written)) {
        written.setLiteralValue("caller");
      }
    }
  },
};
