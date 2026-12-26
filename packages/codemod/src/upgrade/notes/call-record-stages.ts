// An object that the app writes out as a `CallRecord` or a `SharedData`, in a test
// most often, without the field that the type has since.

import { Node, SyntaxKind } from "ts-morph";
import type { UpgradeApp } from "../app";
import { coreName, filesWith } from "../code/quickdraw";
import { isFunction, onEveryPath, plain, returnedBy, shownOption } from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

/** The field that each of the two types has now. */
const FIELDS: Readonly<Record<string, string>> = { CallRecord: "stages", SharedData: "bytes" };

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

function findingsOf(app: UpgradeApp, name: string, objects: readonly Node[]): Finding[] {
  const field = FIELDS[name] ?? "";
  return objects.flatMap((object) => {
    // What sets the field later comes too late for the type.
    const { state } = onEveryPath(shownOption(app, object, field));
    if (state === "there") {
      return [];
    }
    const rest = state === "hidden" ? ", unless something spread into it has it" : "";
    return [app.at(object, `a \`${name}\` without \`${field}\`${rest}`)];
  });
}

export const callRecordStages: UpgradeNote = {
  id: "call-record-stages",
  title: "`CallRecord` has `stages`, and `SharedData` has `bytes()`",
  todo: "Add the field: `stages: { input: 0, access: 0, version: 0, handler: 0, output: 0 }` to a record, and `bytes: () => 0` to shared data. Without it the object doesn't compile, or code that reads the field finds nothing.",
  detect: (app) =>
    filesWith(app, ...Object.keys(FIELDS))
      .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.TypeReference))
      .flatMap((type) => {
        const name = coreName(app, type.getTypeName()) ?? "";
        return name in FIELDS ? findingsOf(app, name, typed(type).flatMap(objectsIn)) : [];
      }),
};
