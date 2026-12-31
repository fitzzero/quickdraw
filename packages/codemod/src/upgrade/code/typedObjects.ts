// The objects that an app writes out as a type of quickdraw's, in a test most often,
// and the fields that one lacks since the type has more of them.

import { Node, SyntaxKind } from "ts-morph";
import { listText } from "../../text";
import type { UpgradeApp } from "../app";
import type { Finding } from "../notes";
import { declarationOf, isCore } from "./names";
import { coreName, filesWith } from "./quickdraw";
import { memberIn } from "./syntax";
import { isFunction, onEveryPath, plain, returnedBy, shownOption } from "./values";

/** Types that have more fields now, and what tells an object that has them already. */
export interface NewFields {
  /** The new fields of each type, by its name. */
  readonly types: Readonly<Record<string, readonly string[]>>;
  /** Whether `module` has these types, for a name that another entry of quickdraw's has too. */
  readonly isFrom?: (module: string) => boolean;
  /** The members and functions that give a whole object of such a type: `useEntity`. */
  readonly givenBy?: readonly string[];
}

/** The types whose argument is the type of what is written out. */
const AROUND = ["Array", "ReadonlyArray", "Promise"];

/** What the type annotation `type` is about: the value of a variable, of an assertion or of a function. */
function typed(type: Node): Node[] {
  const parent = type.getParent();
  // CallRecord[], readonly CallRecord[], Array<CallRecord>, Promise<CallRecord>
  const isAround = Node.isTypeReference(parent) && AROUND.includes(parent.getTypeName().getText());
  if (Node.isArrayTypeNode(parent) || Node.isTypeOperatorTypeNode(parent) || isAround) {
    return typed(parent);
  }
  if (Node.isInitializerExpressionGetable(parent)) {
    return [parent.getInitializer()].flatMap((it) => it ?? []);
  }
  // Right in a function stands only the type of what it returns.
  if (isFunction(parent)) {
    return returnedBy(parent);
  }
  return Node.isAsExpression(parent) ||
    Node.isSatisfiesExpression(parent) ||
    Node.isTypeAssertion(parent)
    ? [parent.getExpression()]
    : [];
}

/** The objects that are written out in `node`: itself, or the elements of a list. */
function objectsIn(node: Node): Node[] {
  const value = plain(node);
  if (Node.isArrayLiteralExpression(value)) {
    return value.getElements().flatMap(objectsIn);
  }
  return Node.isObjectLiteralExpression(value) ? [value] : [];
}

/** A finding at each object that is written out as one of `types` without all of its new fields. */
export function withoutFields(
  app: UpgradeApp,
  { types, isFrom = isCore, givenBy = [] }: NewFields,
): Finding[] {
  const nameOf = (type: Node | undefined): string =>
    (Node.isTypeReference(type) && coreName(app, type.getTypeName(), isFrom)) || "";

  /** Whether `node` is a whole `name` itself: quickdraw gave it, or it's declared as one. */
  const isWhole = (node: Node, name: string): boolean => {
    const giver = Node.isCallExpression(node) ? node.getExpression() : node;
    const given = memberIn(giver)?.name ?? coreName(app, giver, isFrom) ?? "";
    const holder = Node.isIdentifier(node) ? declarationOf(app, node) : node;
    return (
      givenBy.includes(given) || (Node.isTyped(holder) && nameOf(holder.getTypeNode()) === name)
    );
  };

  const findingsAt = (object: Node, name: string): Finding[] => {
    const lacking = (types[name] ?? []).flatMap((field) => {
      // `{ live }`: whatever a parameter holds, the field is there.
      if (Node.isObjectLiteralExpression(object) && object.getProperty(field) !== undefined) {
        return [];
      }
      // What sets the field later comes too late for the type.
      const option = onEveryPath(shownOption(app, object, field));
      const isHidden = option.state === "hidden";
      const isThere = isHidden
        ? option.by.some((it) => isWhole(it, name))
        : option.state === "there";
      return isThere ? [] : [{ field: `\`${field}\``, isHidden }];
    });
    if (lacking.length === 0) {
      return [];
    }
    const what = `${/^[AEIO]/u.test(name) ? "an" : "a"} \`${name}\``;
    const them = lacking.length > 1 ? "them" : "it";
    const isOpen = lacking.some(({ isHidden }) => isHidden);
    const rest = isOpen ? `, unless something spread into it has ${them}` : "";
    return [app.at(object, `${what} without ${listText(lacking.map((it) => it.field))}${rest}`)];
  };

  return filesWith(app, ...Object.keys(types))
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.TypeReference))
    .flatMap((type) => {
      const name = nameOf(type);
      const objects = name in types ? typed(type).flatMap(objectsIn) : [];
      return objects.flatMap((object) => findingsAt(object, name));
    });
}
