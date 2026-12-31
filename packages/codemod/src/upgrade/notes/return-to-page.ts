// A sign-in that is told a whole page to return to, which now comes back to that page:
// before, only its origin counted, and everybody landed on `successPath`.

import { Node, SyntaxKind } from "ts-morph";
import type { UpgradeApp } from "../app";
import { callsOf, filesWith, isOutside, unseen } from "../code/quickdraw";
import { optionOf, placeOf, plain, textOf, valueOf } from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

const NAME = "returnTo";

/** An origin that is written out: `https://app.example.com`. */
const ORIGIN = /^https?:\/\/[^/?#\\]+$/u;

/** The end of the start route's address, up to the value of `returnTo`. */
const START = /\/start\?(?:[^#]*&)?returnTo=$/u;

/** The same with its value, in one text. */
const WRITTEN = /\/start\?(?:[^#]*&)?returnTo=(?<value>[^&#]*)/u;

/** Whether `node` shows that it names no page: `location.origin`, a text without a path, or nothing at all. */
function isOriginAlone(app: UpgradeApp, node: Node | undefined): boolean {
  const written = plain(node);
  // encodeURIComponent(location.origin)
  if (
    Node.isCallExpression(written) &&
    written.getExpression().getText() === "encodeURIComponent"
  ) {
    return isOriginAlone(app, written.getArguments()[0]);
  }
  const value = valueOf(app, node) ?? written;
  return (
    (Node.isPropertyAccessExpression(value) && value.getName() === "origin") ||
    value?.getText() === "undefined" ||
    ORIGIN.test(textOf(app, value) ?? "")
  );
}

/** `signInUrl(provider, { returnTo })`. */
function inCalls(app: UpgradeApp): Finding[] {
  return callsOf(app, "signInUrl").flatMap((call): Finding[] => {
    const option = optionOf(app, call.getArguments()[1], NAME);
    if (option.state === "there") {
      return isOriginAlone(app, option.value) ? [] : [app.at(placeOf(option))];
    }
    return isOutside(app, option) ? [app.at(call, unseen(NAME))] : [];
  });
}

/** `${api}/auth/google/start?returnTo=...`, put together by hand. */
function byHand(app: UpgradeApp): Finding[] {
  const files = filesWith(app, `${NAME}=`);
  const texts = files
    .flatMap((file) => [
      ...file.getDescendantsOfKind(SyntaxKind.StringLiteral),
      ...file.getDescendantsOfKind(SyntaxKind.NoSubstitutionTemplateLiteral),
    ])
    .filter((it) => {
      const value = WRITTEN.exec(it.getLiteralValue())?.groups?.value;
      return (
        value !== undefined && value !== "" && !ORIGIN.test(value.replace(/%3A%2F%2F/iu, "://"))
      );
    });
  const templates = files
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.TemplateExpression))
    .filter((template) => {
      let before = template.getHead().getLiteralText();
      return template.getTemplateSpans().some((span) => {
        const after = span.getLiteral().getLiteralText();
        const isTarget = START.test(before);
        before += `x${after}`;
        const isWhole = after === "" || /^[&#]/u.test(after);
        return isTarget && !(isWhole && isOriginAlone(app, span.getExpression()));
      });
    });
  return [...texts, ...templates].map((it) => app.at(it));
}

export const returnToPage: UpgradeNote = {
  id: "return-to-page",
  title: "A sign-in comes back to the page that `returnTo` names",
  todo: "If each sign-in has to land on `successPath` first, for a page of the app's own that finishes it, send the origin alone: `returnTo: location.origin`. Otherwise there is nothing to do, and code that remembered the page itself, in `sessionStorage` for example, can go. Before, only the origin of `returnTo` counted. An address with a user name in it, or whose path has a backslash or begins with `//`, is refused now.",
  detect: (app) => [...inCalls(app), ...byHand(app)],
};
