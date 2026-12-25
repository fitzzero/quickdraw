// `connectionStateRecovery` in `createServer`'s `socket`: the server doesn't start
// with it, because a socket that came back this way skipped the sign-in.

import { Node, type PropertyAssignment, type ShorthandPropertyAssignment } from "ts-morph";
import type { UpgradeApp } from "../app";
import { propertiesCalled, serverCalls } from "../code/quickdraw";
import { optionOf } from "../code/values";
import type { UpgradeNote } from "../notes";

const NAME = "connectionStateRecovery";

/** The places in a server's `socket`, which the code shows to be there. */
function inServers(app: UpgradeApp): Set<Node> {
  const nodes = serverCalls(app).flatMap((call) => {
    const socket = optionOf(app, call.getArguments()[0], "socket");
    const found = socket.state === "there" ? optionOf(app, socket.value, NAME) : socket;
    return found.state === "there" ? [found.node] : [];
  });
  return new Set(nodes);
}

/** Whether the object goes right into something else: the app's own `new Server(...)`. */
function isOthers(property: PropertyAssignment | ShorthandPropertyAssignment): boolean {
  const user = property.getParent().getParent();
  return Node.isCallExpression(user) || Node.isNewExpression(user);
}

/** Takes the option out, and `socket` with it when that has nothing else. */
function takeOut(property: PropertyAssignment | ShorthandPropertyAssignment): void {
  const socket = property.getParent().getParent();
  const isAlone = property.getParent().getProperties().length === 1;
  if (isAlone && Node.isPropertyAssignment(socket) && socket.getName() === "socket") {
    socket.remove();
  } else {
    property.remove();
  }
}

export const connectionRecovery: UpgradeNote = {
  id: "connection-recovery",
  title: "`createServer` refuses Socket.IO's connection state recovery",
  todo: `Take \`${NAME}\` out: the server doesn't start with it. quickdraw's clients resume what they missed by themselves.`,
  detect: (app) => {
    const sure = inServers(app);
    return propertiesCalled(app, NAME)
      .filter((it) => sure.has(it) || !isOthers(it))
      .map((it) =>
        app.at(it, sure.has(it) ? undefined : "the code doesn't show which server gets this"),
      );
  },
  fix: (app) => {
    const sure = inServers(app);
    propertiesCalled(app, NAME)
      .filter((it) => sure.has(it))
      .forEach(takeOut);
  },
};
