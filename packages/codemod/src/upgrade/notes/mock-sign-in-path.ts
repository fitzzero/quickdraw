// Code that takes the redirects of the mock's sign-in for whole addresses: a test, mostly.

import { Node, type SourceFile, SyntaxKind } from "ts-morph";
import type { UpgradeApp } from "../app";
import { declarationOf } from "../code/names";
import { filesWith } from "../code/quickdraw";
import type { Finding, UpgradeNote } from "../notes";

/** A route of the mock's, also as a regular expression writes it: `\/auth\/mock\/start`. */
const MOCK_ROUTE = /\/mock\\?\/(?:start|provider|callback)\b/u;

/** The two redirects: to the picker, and to the callback with its `code`. */
const REDIRECT = /\/mock\/(?:provider\/authorize|callback\?)/u;

/** An address in front of the path: a scheme, or a template's `${url}`. */
const WHOLE = /^[^/]*(?:https?:|\$\{[^}]*\})[^ ]*\/mock\//u;

/** Where the browser itself is: `location.href`, `window.location`. */
const PAGE = /\blocation\s*\.\s*(?:href|origin)\b|\bwindow\s*\.\s*location\b/u;

/** What `node` is written as, or what its variable was set to. */
function writtenAs(app: UpgradeApp, node: Node): string {
  const holder = Node.isIdentifier(node) ? declarationOf(app, node) : undefined;
  const set = Node.isVariableDeclaration(holder) ? holder.getInitializer() : undefined;
  return (set ?? node).getText();
}

/** `new URL(location)` and `fetch(location)`, with nothing for a path to stand under. */
function followed(app: UpgradeApp, file: SourceFile): Finding[] {
  const isRedirect = (given: Node | undefined): boolean => {
    const text = given === undefined ? "" : writtenAs(app, given);
    return /location/iu.test(text) && !/\bnew URL\b/u.test(text) && !PAGE.test(text);
  };
  const urls = file
    .getDescendantsOfKind(SyntaxKind.NewExpression)
    .filter((it) => it.getExpression().getText() === "URL" && it.getArguments().length === 1);
  const fetches = file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((it) => it.getExpression().getText() === "fetch");
  return [
    ...urls.map((it) => ({ it, name: "new URL" })),
    ...fetches.map((it) => ({ it, name: "fetch" })),
  ]
    .filter(({ it }) => isRedirect(it.getArguments()[0]))
    .map(({ it, name }) =>
      app.at(it, `\`${name}\` of a redirect; the code can't show whether it's one of the mock's`),
    );
}

/** `expect(location).toMatch(/^http:.../)`: an address that a test expects a redirect to have. */
function expected(app: UpgradeApp, file: SourceFile): Finding[] {
  return file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => {
      const matcher = call.getExpression();
      return Node.isPropertyAccessExpression(matcher) && /^to[A-Z]/u.test(matcher.getName());
    })
    .flatMap((call) => call.getArguments())
    .filter((given) => {
      const text = given
        .getText()
        .replaceAll("\\", "")
        .replace(/^[/"'`^]+/u, "");
      return WHOLE.test(text) && REDIRECT.test(text);
    })
    .map((given) => app.at(given, "expects the API's address in a redirect of the mock's"));
}

export const mockSignInPath: UpgradeNote = {
  id: "mock-sign-in-path",
  title: "The mock's sign-in redirects by path, so the browser stays at the address it came by",
  todo: "Read the `Location` of `/auth/mock/start` and of the mock's picker as a path of the API: `new URL(location, apiUrl)`. `new URL(location)` and Node's `fetch(location)` throw on it, and a test that expects the API's address there fails. Code of the app's own that cut the address off can go. The `redirect_uri` in it is the whole address as before, and so are the redirects to a real provider and to the app's pages.",
  detect: (app) =>
    filesWith(app, "mock")
      .filter((file) => MOCK_ROUTE.test(file.getFullText()))
      .filter((file) => /location/iu.test(file.getFullText()))
      .flatMap((file) => [...followed(app, file), ...expected(app, file)]),
};
