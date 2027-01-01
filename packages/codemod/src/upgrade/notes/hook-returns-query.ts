// A hook of the server that returns a Prisma query: a query runs once somebody calls
// `then` on it, which the server does now with what a hook returns.

import { Node, SyntaxKind } from "ts-morph";
import { isTestFile } from "../../project";
import type { UpgradeApp } from "../app";
import {
  coreName,
  filesWith,
  knowsQuickdraw,
  openFor,
  packageOf,
  serverCalls,
  unseenAt,
} from "../code/quickdraw";
import { assignmentsTo, isSetBy, propertiesCalled } from "../code/settings";
import {
  isFunction,
  type Option,
  optionOf,
  plain,
  resultOf,
  returnedBy,
  valueOf,
  withOneValue,
  writtenValue,
} from "../code/values";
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

/** Where the app sets the hook `name`, and what to: in an object, as a method of one, or on one. */
function settersOf(app: UpgradeApp, name: string): { place: Node; value: Node | undefined }[] {
  const methods = filesWith(app, name)
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.MethodDeclaration))
    .filter((it) => it.getName() === name && Node.isObjectLiteralExpression(it.getParent()));
  return [
    ...[...propertiesCalled(app, name), ...methods].map((it) => ({
      place: it,
      value: writtenValue(it),
    })),
    ...assignmentsTo(app, name).map(({ node, value }) => ({ place: node, value })),
  ];
}

/**
 * Whether nothing shows that the object is for quickdraw: it has no `services`, and it goes
 * right into another package's function, or its file has nothing of quickdraw's. Other
 * things have an `onCall` too, a telephone for example.
 */
function isForOthers(app: UpgradeApp, place: Node): boolean {
  const object = place.getParent();
  const user = object?.getParent();
  const isGiven =
    (Node.isCallExpression(user) || Node.isNewExpression(user)) &&
    packageOf(app, user.getExpression()) !== undefined;
  const hasServices =
    Node.isObjectLiteralExpression(object) && optionOf(app, object, "services").state !== "missing";
  return !hasServices && (isGiven || !knowsQuickdraw(app, place.getSourceFile()));
}

/**
 * The hooks that no server is seen to get. An app can name the call that makes its server
 * in more ways than this can follow, and a query in one of its hooks runs all the same.
 */
function elsewhere(app: UpgradeApp, inServers: readonly Option[]): Finding[] {
  return HOOKS.flatMap((name) =>
    settersOf(app, name)
      .filter(({ place }) => !inServers.some((option) => isSetBy(option, place)))
      .filter(({ place }) => !/\.tsx$/u.test(app.at(place).file) && !isForOthers(app, place))
      .filter(({ place }) => !isTestFile(app.at(place).file))
      .flatMap(({ value }) => outcomes(resultOf(app, value) ?? value))
      .flatMap((hook) => queriesOf(app, resultOf(app, hook)))
      .map((node) =>
        app.at(
          node,
          `\`${name}\` returns this call; if a server of quickdraw's gets this hook, look whether it's a Prisma query`,
        ),
      ),
  );
}

export const hookReturnsQuery: UpgradeNote = {
  id: "hook-returns-query",
  title: "A hook that returns a Prisma query runs it",
  todo: "If the call is a Prisma query, it did nothing before, and now it runs for each call or read. If that is what the hook is for, there is nothing to do. If not, don't return the query.",
  detect: (app) => {
    const servers = serverCalls(app, HOOKS).map((call) => ({
      call,
      hooks: HOOKS.map((name) => ({ name, option: optionOf(app, call.getArguments()[0], name) })),
    }));
    const found = servers.flatMap(({ call, hooks }) => [
      ...hooks.flatMap(({ name, option }) =>
        option.state === "there"
          ? outcomes(resultOf(app, option.value) ?? option.value).flatMap((hook) =>
              findingsOf(app, name, hook, option.node),
            )
          : [],
      ),
      ...hooks
        .filter(({ option }) => withOneValue(option).state === "hidden")
        .slice(0, 1)
        .map(({ name, option }) =>
          unseenAt(app, call, openFor(option, option.state === "there" ? name : "onCall")),
        ),
    ]);
    const options = servers.flatMap(({ hooks }) => hooks.map(({ option }) => option));
    const others = elsewhere(app, options).filter(
      ({ file, line }) => !found.some((it) => it.file === file && it.line === line),
    );
    return [...found, ...others];
  },
};
