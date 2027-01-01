// `allowCodespaces`, which `validateRedirectOrigin` ignores: it refuses a Codespace.

import { Node } from "ts-morph";
import { callsOf, isOutside, unseen } from "../code/quickdraw";
import { assignmentsTo, isSetBy, propertiesCalled } from "../code/settings";
import { optionOf, plain } from "../code/values";
import type { UpgradeNote } from "../notes";

const NAME = "allowCodespaces";

export const codespacesOrigin: UpgradeNote = {
  id: "codespaces-origin",
  title: "The origin of a GitHub Codespace is refused",
  todo: `Take \`${NAME}\` out: \`validateRedirectOrigin\` ignores it, because anybody can open a Codespace. If development needs one, list a pattern for it in \`allowedPatterns\`, and never in production.`,
  detect: (app) => {
    const calls = callsOf(app, "validateRedirectOrigin").map((call) => ({
      call,
      option: optionOf(app, call.getArguments()[1], NAME),
    }));
    if (calls.length === 0) {
      return [];
    }
    const written = [
      ...propertiesCalled(app, NAME).filter(
        (it) => !Node.isPropertyAssignment(it) || !isFalse(it.getInitializer()),
      ),
      ...assignmentsTo(app, NAME)
        .filter(({ value }) => !isFalse(value))
        .map(({ node }) => node),
    ].map((it) =>
      app.at(
        it,
        calls.some(({ option }) => isSetBy(option, it))
          ? "`allowCodespaces` has no effect any more"
          : "`allowCodespaces`; the code doesn't show whether it goes to `validateRedirectOrigin`",
      ),
    );
    const outside = calls.filter(({ option }) => isOutside(app, option));
    return [...written, ...outside.map(({ call }) => app.at(call, unseen(NAME)))];
  },
};

/** With `false` a Codespace was refused before too. */
function isFalse(value: Node | undefined): boolean {
  return Node.isFalseLiteral(plain(value));
}
