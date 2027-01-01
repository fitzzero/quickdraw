// `retries` in the client's `socketOptions`: Socket.IO would send a call again before
// the new connection says whose it is, so the client throws.

import { Node, SyntaxKind } from "ts-morph";
import type { UpgradeApp } from "../app";
import { callsOf, coreName, filesWith, isOutside, unseen } from "../code/quickdraw";
import { assignmentsTo, propertiesCalled } from "../code/settings";
import { optionOf, placeOf, valueOf, withOneValue, writtenValue } from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

const NAME = "socketOptions";

/** Everything the app hands over as `socketOptions`: to the connection, or to the provider in JSX. */
function handedOver(app: UpgradeApp): { place: Node; options: Node | undefined }[] {
  const attributes = filesWith(app, NAME)
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.JsxAttribute))
    .filter((attribute) => attribute.getNameNode().getText() === NAME)
    .map((attribute) => {
      const value = attribute.getInitializer();
      return {
        place: attribute,
        options: Node.isJsxExpression(value) ? value.getExpression() : undefined,
      };
    });
  return [
    ...propertiesCalled(app, NAME).map((it) => ({ place: it, options: writtenValue(it) })),
    ...assignmentsTo(app, NAME).map(({ node, value }) => ({ place: node, options: value })),
    ...attributes,
  ];
}

/** What is spread into the provider, where nothing after it sets the option: `<QuickdrawProvider {...preset} />`. */
function spreadIn(app: UpgradeApp): { place: Node; options: Node }[] {
  return filesWith(app, "{...")
    .flatMap((file) => [
      ...file.getDescendantsOfKind(SyntaxKind.JsxOpeningElement),
      ...file.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
    ])
    .filter((it) => it.getAttributes().some((attribute) => Node.isJsxSpreadAttribute(attribute)))
    .filter((it) => coreName(app, it.getTagNameNode()) === "QuickdrawProvider")
    .flatMap((element) => {
      const attributes = element.getAttributes();
      const own = attributes.findLastIndex(
        (it) => Node.isJsxAttribute(it) && it.getNameNode().getText() === NAME,
      );
      return attributes
        .slice(own + 1)
        .flatMap((it) =>
          Node.isJsxSpreadAttribute(it) ? [{ place: it, options: it.getExpression() }] : [],
        );
    });
}

/** Whether `retries` leaves Socket.IO's own ones off, as `0` does. */
function isOff(app: UpgradeApp, retries: Node | undefined): boolean {
  const value = valueOf(app, retries);
  return (
    Node.isFalseLiteral(value) ||
    Node.isNullLiteral(value) ||
    ["0", "undefined"].includes(value?.getText() ?? "")
  );
}

export const socketRetries: UpgradeNote = {
  id: "socket-retries",
  title: "The client refuses Socket.IO's `retries`",
  todo: "Take `retries` out of `socketOptions`: a connection with it is a `TypeError`. quickdraw sends a call again by itself where that is safe.",
  detect: (app) => {
    const found = handedOver(app).flatMap(({ place, options }): Finding[] => {
      if (options === undefined) {
        return [app.at(place, "built somewhere else: look for `retries` in it")];
      }
      const option = optionOf(app, options, "retries");
      const isOn = option.state === "there" && !isOff(app, option.value);
      // What the call itself has on one side is refused there, whatever the other one is.
      const isSure = isOn && option.isIndirect !== true && option.isReplaced !== true;
      const retries = isSure ? option : withOneValue(option);
      if (retries.state === "hidden") {
        const why = option.state === "there" ? "may have another value" : "built somewhere else";
        return [app.at(place, `${why}: look for \`retries\` in it`)];
      }
      return retries.state === "there" && !isOff(app, retries.value)
        ? [app.at(placeOf(retries))]
        : [];
    });
    const spread = spreadIn(app);
    const connections = callsOf(app, "createQuickdrawConnection").map((call) => ({
      place: call,
      options: call.getArguments()[0],
    }));
    const outside = [...connections, ...spread].filter(({ options }) =>
      isOutside(app, optionOf(app, options, NAME)),
    );
    return [...found, ...outside.map(({ place }) => app.at(place, unseen(`${NAME}.retries`)))];
  },
};
