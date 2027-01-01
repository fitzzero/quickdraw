// `share: "all"` on a kit's method whose answer depends on who asks: one user got
// the rows of another. `defineService` refuses it, so the server doesn't start.

import {
  Node,
  type ObjectLiteralElementLike,
  type ObjectLiteralExpression,
  type PropertyAssignment,
  type ShorthandPropertyAssignment,
  type SpreadAssignment,
  SyntaxKind,
} from "ts-morph";
import type { UpgradeApp } from "../app";
import { laterSet } from "../code/changes";
import { isTakenOn, kitMethodIn, kitMethodOf } from "../code/kits";
import { firstOf } from "../code/names";
import { coreName } from "../code/quickdraw";
import { definedIn, membersOf, servicesOf } from "../code/services";
import { propertiesCalled } from "../code/settings";
import {
  isFunction,
  isWhole,
  nameIn,
  onEveryPath,
  type Option,
  optionIn,
  optionOf,
  plain,
  type Setting,
  setTo,
  shownAs,
  textOf,
  valueOf,
  withOneValue,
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

/** Why a method with a `handler` beside the kit's may be refused all the same. */
const UNLESS = ", if its `handler` is still the kit's";

/** Whose handler a method has in the end. The server refuses only the kit's own one. */
type Owner = "app" | "hidden" | "kit";

/** Whose function `setting`, the value of a `handler`, is. */
function ownerOf(app: UpgradeApp, setting: Setting): Owner {
  const value = plain(setting.value);
  const isKits = Node.isPropertyAccessExpression(value) && value.getName() === "handler";
  if (isKits && kitMethodOf(app, value.getExpression()) !== undefined) {
    return "kit";
  }
  return isFunction(shownAs(app, setting).value) ? "app" : "hidden";
}

/** Whose handler `property` gives the method that it stands in, `undefined` when it gives none. */
function handlerIn(app: UpgradeApp, property: ObjectLiteralElementLike): Owner | undefined {
  if (!Node.isSpreadAssignment(property)) {
    const name = nameIn(app, property);
    const setting = { value: writtenValue(property), from: undefined };
    return name === undefined ? "hidden" : name === "handler" ? ownerOf(app, setting) : undefined;
  }
  const spread = property.getExpression();
  if (kitMethodOf(app, spread) !== undefined) {
    // It takes the place of the one before it, and has a finding of its own.
    return "app";
  }
  const handler = onEveryPath(withOneValue(optionOf(app, spread, "handler")));
  return handler.state === "missing"
    ? undefined
    : handler.state === "there"
      ? ownerOf(app, handler)
      : "hidden";
}

/** Whose handler a method has with the kit's `spread` in it: the last one that is set counts. */
function handlerAfter(app: UpgradeApp, spread: SpreadAssignment): Owner {
  const object = spread.getParentIfKindOrThrow(SyntaxKind.ObjectLiteralExpression);
  if (laterSet(app, object, "handler") !== undefined) {
    return "hidden";
  }
  const properties = object.getProperties();
  const after = properties.slice(properties.findIndex((it) => it === spread) + 1);
  return firstOf(after.toReversed(), (it) => handlerIn(app, it)) ?? "kit";
}

/** The objects that are methods of a service as they stand there. */
function methodsIn(app: UpgradeApp): Set<Node | undefined> {
  const members = servicesOf(app).flatMap(({ call }) => definedIn(app, call, "methods").members);
  return new Set(members.map((it) => shownAs(app, it).value));
}

/** A `share: "all"` beside something that is spread, and why it's refused or may be. */
interface Shared {
  readonly property: PropertyAssignment | ShorthandPropertyAssignment;
  /** The kit's method, `undefined` when the code doesn't show that it still is one. */
  readonly method: string | undefined;
  readonly detail: string;
}

function sharedMethods(app: UpgradeApp): Shared[] {
  const methods = methodsIn(app);
  return propertiesCalled(app, "share")
    .filter((property) => textOf(app, writtenValue(property)) === "all")
    .flatMap((property) => {
      const object: ObjectLiteralExpression = property.getParent();
      const spreads = object.getProperties().filter((it) => Node.isSpreadAssignment(it));
      const found = spreads.flatMap((it): Shared[] => {
        const spread = it.getExpression();
        const method = kitMethodOf(app, spread)?.name;
        const own = handlerAfter(app, it);
        // The server sees the object itself, or another one that it's a part of.
        const isOpen = own === "kit" && !methods.has(object) && isTakenOn(app, object);
        const handler = isOpen ? "hidden" : own;
        const isClear = handler === "app" || (method === undefined && isShown(app, spread));
        const detail =
          method === undefined
            ? "the code doesn't show whether this is a kit's method"
            : refusalOf(method);
        if (isClear || detail === undefined) {
          return [];
        }
        return handler === "hidden" && method !== undefined
          ? [{ property, method: undefined, detail: `${detail}${UNLESS}` }]
          : [{ property, method, detail }];
      });
      // What is surely spread says more than what may be.
      const ofKits = found.filter(({ detail }) => detail.startsWith("on "));
      return ofKits.length > 0 ? ofKits : found;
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
      const mode = textOf(app, setTo(share));
      if (detail === undefined || mode === "caller" || share.state === "missing") {
        return [];
      }
      if (share.state === "there" && mode === "all" && isWhole(share)) {
        const isBeside = share.node.getParent() === valueOf(app, value);
        // It's the kit's handler that the server refuses.
        const why = isAsMade(app, optionIn(app, member, "handler"))
          ? "; it comes from what is spread here"
          : UNLESS;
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
