// A hook of the server that returns a Prisma query: a query runs once somebody calls
// `then` on it, which the server does now with what a hook returns.

import { Node } from "ts-morph";
import type { UpgradeApp } from "../app";
import { coreName, packageOf, serverCalls, unseen } from "../code/quickdraw";
import { isFunction, optionOf, plain, resultOf, returnedBy, valueOf } from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

const HOOKS = ["onCall", "onCollectionReadStart", "onCollectionRead"];

/** What `node` can come to: both sides of a condition or of `??`, and what stands after `&&`, `,` and `=`. */
function outcomes(node: Node | undefined): Node[] {
  const value = plain(node);
  if (Node.isConditionalExpression(value)) {
    return [value.getWhenTrue(), value.getWhenFalse()].flatMap(outcomes);
  }
  if (Node.isBinaryExpression(value)) {
    const operator = value.getOperatorToken().getText();
    const left = ["??", "||"].includes(operator) ? outcomes(value.getLeft()) : [];
    const isPassedOn = /^(?:,|=|(?:\?\?|\|\||&&)=?)$/u.test(operator);
    const right = isPassedOn ? outcomes(value.getRight()) : [];
    return [...left, ...right];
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
    .flatMap((it) => outcomes(valueOf(app, it)))
    .filter((it) => {
      if (!Node.isCallExpression(it)) {
        // db.$executeRaw`insert ...`
        return Node.isTaggedTemplateExpression(it);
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

/** What `hook`, which stands at `place` or is a part of it, returns that may be a query. */
function findingsOf(app: UpgradeApp, name: string, hook: Node, place: Node): Finding[] {
  const value = resultOf(app, hook);
  if (isFunction(value)) {
    const detail = `\`${name}\` returns this call; the code can't show whether it's a Prisma query`;
    return queriesOf(app, value).map((node) => app.at(node, detail));
  }
  // `undefined`, or what another package made, `otelOnCall({ meter })`: no query of the app's
  const isNone = Node.isIdentifier(value) || Node.isNullLiteral(value);
  return isNone || packageOf(app, hook) !== undefined
    ? []
    : [app.at(place, `the code doesn't show what \`${name}\` returns`)];
}

export const hookReturnsQuery: UpgradeNote = {
  id: "hook-returns-query",
  title: "A hook that returns a Prisma query runs it",
  todo: "If the call is a Prisma query, it did nothing before, and now it runs for each call or read. If that is what the hook is for, there is nothing to do. If not, don't return the query.",
  detect: (app) =>
    serverCalls(app).flatMap((call) => {
      const [options] = call.getArguments();
      const hooks = HOOKS.map((name) => ({ name, option: optionOf(app, options, name) }));
      const found = hooks.flatMap(({ name, option }) =>
        option.state === "there"
          ? outcomes(resultOf(app, option.value) ?? option.value).flatMap((hook) =>
              findingsOf(app, name, hook, option.node),
            )
          : [],
      );
      return hooks.some(({ option }) => option.state === "hidden")
        ? [...found, app.at(call, unseen("onCall"))]
        : found;
    }),
};
