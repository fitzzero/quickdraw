// `allowCodespaces`, which `validateRedirectOrigin` ignores: it refuses a Codespace.

import { Node } from "ts-morph";
import type { UpgradeApp } from "../app";
import { callsOf, propertiesCalled } from "../code/quickdraw";
import { optionOf, plain } from "../code/values";
import type { UpgradeNote } from "../notes";

const NAME = "allowCodespaces";

/** The places where the app hands the option to `validateRedirectOrigin`. */
function handedOver(app: UpgradeApp): Set<Node> {
  const options = callsOf(app, "validateRedirectOrigin").map((call) =>
    optionOf(app, call.getArguments()[1], NAME),
  );
  return new Set(options.flatMap((it) => (it.state === "there" ? [it.node] : [])));
}

export const codespacesOrigin: UpgradeNote = {
  id: "codespaces-origin",
  title: "The origin of a GitHub Codespace is refused",
  todo: `Take \`${NAME}\` out: \`validateRedirectOrigin\` ignores it, because anybody can open a Codespace. If development needs one, list a pattern for it in \`allowedPatterns\`, and never in production.`,
  detect: (app) => {
    if (callsOf(app, "validateRedirectOrigin").length === 0) {
      return [];
    }
    const sure = handedOver(app);
    return propertiesCalled(app, NAME)
      .filter((it) => !Node.isPropertyAssignment(it) || !isFalse(it.getInitializer()))
      .map((it) =>
        app.at(
          it,
          sure.has(it)
            ? "`allowCodespaces` has no effect any more"
            : "`allowCodespaces`; the code doesn't show whether it goes to `validateRedirectOrigin`",
        ),
      );
  },
};

/** With `false` a Codespace was refused before too. */
function isFalse(value: Node | undefined): boolean {
  return Node.isFalseLiteral(plain(value));
}
