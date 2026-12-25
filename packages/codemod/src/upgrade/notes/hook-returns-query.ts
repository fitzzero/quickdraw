// A hook of the server that returns a Prisma query: a query runs once somebody calls
// `then` on it, which the server does now with what a hook returns.

import { Node } from "ts-morph";
import type { UpgradeApp } from "../app";
import { declarationOf, importedBy } from "../code/names";
import { coreName, serverCalls, unseen } from "../code/quickdraw";
import { isFunction, optionOf, plain, returnedBy, valueOf } from "../code/values";
import type { UpgradeNote } from "../notes";

const HOOKS = ["onCall", "onCollectionReadStart", "onCollectionRead"];

/** The function a hook is: written there, held by a name, or made by a function of the app. */
function hookFunction(app: UpgradeApp, node: Node | undefined): Node | undefined {
  const value = valueOf(app, node);
  if (!Node.isCallExpression(value)) {
    return value;
  }
  const maker = valueOf(app, value.getExpression());
  return isFunction(maker) ? valueOf(app, returnedBy(maker)[0]) : undefined;
}

/** Whether another package made the hook, `otelOnCall({ meter })`: then it's no query of the app's. */
function isOthers(app: UpgradeApp, node: Node | undefined, depth = 4): boolean {
  let root = plain(node);
  while (Node.isCallExpression(root) || Node.isPropertyAccessExpression(root)) {
    root = plain(root.getExpression());
  }
  const declaration = Node.isIdentifier(root) ? declarationOf(app, root) : undefined;
  if (Node.isVariableDeclaration(declaration) && depth > 0) {
    return isOthers(app, declaration.getInitializer(), depth - 1);
  }
  return Node.isNamespaceImport(declaration) || importedBy(declaration) !== undefined;
}

/** What may come out of `node`: both sides of a condition, and what comes after `&&`. */
function outcomes(node: Node | undefined): Node[] {
  const value = plain(node);
  if (Node.isConditionalExpression(value)) {
    return [value.getWhenTrue(), value.getWhenFalse()].flatMap(outcomes);
  }
  if (Node.isBinaryExpression(value)) {
    return [value.getLeft(), value.getRight()].flatMap(outcomes);
  }
  return value === undefined ? [] : [value];
}

/** The calls that a function returns and that can be a query, through functions of the app. */
function queriesOf(app: UpgradeApp, fn: Node | undefined, depth = 3): Node[] {
  // What an async function returns was awaited before too, so its query ran.
  if (!isFunction(fn) || fn.isAsync() || depth === 0) {
    return [];
  }
  return returnedBy(fn)
    .flatMap(outcomes)
    .filter((it) => {
      if (!Node.isCallExpression(it)) {
        return false;
      }
      const callee = plain(it.getExpression());
      const text = callee?.getText() ?? "";
      if (/^console\.|\.push$/u.test(text) || coreName(app, callee) !== undefined) {
        return false;
      }
      const own = valueOf(app, callee);
      return !isFunction(own) || queriesOf(app, own, depth - 1).length > 0;
    });
}

export const hookReturnsQuery: UpgradeNote = {
  id: "hook-returns-query",
  title: "A hook that returns a Prisma query runs it",
  todo: "If the call is a Prisma query, it did nothing before, and now it runs for each call or read. If that is what the hook is for, there is nothing to do. If not, don't return the query.",
  detect: (app) =>
    serverCalls(app).flatMap((call) => {
      const [options] = call.getArguments();
      const hooks = HOOKS.map((name) => ({ name, option: optionOf(app, options, name) }));
      const found = hooks.flatMap(({ name, option }) => {
        if (option.state !== "there") {
          return [];
        }
        const fn = hookFunction(app, option.value);
        if (fn === undefined) {
          const doubt = `the code doesn't show what \`${name}\` returns`;
          return isOthers(app, option.value) ? [] : [app.at(option.node, doubt)];
        }
        return queriesOf(app, fn).map((node) =>
          app.at(
            node,
            `\`${name}\` returns this call; the code can't show whether it's a Prisma query`,
          ),
        );
      });
      return hooks.some(({ option }) => option.state === "hidden")
        ? [...found, app.at(call, unseen("onCall"))]
        : found;
    }),
};
