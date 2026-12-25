// `connectionStateRecovery` in `createServer`'s `socket`: the server doesn't start
// with it, because a socket that came back this way skipped the sign-in.

import {
  type CallExpression,
  Node,
  type PropertyAssignment,
  type ShorthandPropertyAssignment,
} from "ts-morph";
import type { UpgradeApp } from "../app";
import { isOutside, packageOf, propertiesCalled, serverCalls, unseen } from "../code/quickdraw";
import { type Option, optionOf, within } from "../code/values";
import type { UpgradeNote } from "../notes";

const NAME = "connectionStateRecovery";

/** The option in the `socket` of each server. */
function inServers(app: UpgradeApp): { call: CallExpression; option: Option }[] {
  return serverCalls(app).map((call) => {
    const socket = optionOf(app, call.getArguments()[0], "socket");
    return { call, option: within(app, socket, NAME) };
  });
}

/** The places where the code shows that a server gets it. */
function sureIn(servers: readonly { option: Option }[]): Set<Node> {
  return new Set(servers.flatMap(({ option }) => (option.state === "there" ? [option.node] : [])));
}

/** Whether the object goes right into something of another package: Socket.IO's own `new Server(...)`. */
function isOthers(
  app: UpgradeApp,
  property: PropertyAssignment | ShorthandPropertyAssignment,
): boolean {
  const user = property.getParent().getParent();
  const isGiven = Node.isCallExpression(user) || Node.isNewExpression(user);
  return isGiven && packageOf(app, user.getExpression()) !== undefined;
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
    const servers = inServers(app);
    const sure = sureIn(servers);
    const written = propertiesCalled(app, NAME)
      .filter((it) => sure.has(it) || !isOthers(app, it))
      .map((it) =>
        app.at(it, sure.has(it) ? undefined : "the code doesn't show which server gets this"),
      );
    const outside = servers.filter(({ option }) => isOutside(app, option));
    return [...written, ...outside.map(({ call }) => app.at(call, unseen(NAME)))];
  },
  fix: (app) => {
    const sure = sureIn(inServers(app));
    propertiesCalled(app, NAME)
      .filter((it) => sure.has(it))
      .forEach(takeOut);
  },
};
