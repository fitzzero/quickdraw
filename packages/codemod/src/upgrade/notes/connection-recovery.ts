// `connectionStateRecovery` in `createServer`'s `socket`: the server doesn't start
// with it, because a socket that came back this way skipped the sign-in.

import {
  type CallExpression,
  Node,
  type PropertyAssignment,
  type ShorthandPropertyAssignment,
  SyntaxKind,
} from "ts-morph";
import type { UpgradeApp } from "../app";
import { usesOf } from "../code/changes";
import {
  assignmentsTo,
  isFromOutside,
  isOutside,
  isSetBy,
  packageOf,
  propertiesCalled,
  serverCalls,
  unseen,
} from "../code/quickdraw";
import { type Option, optionOf, within } from "../code/values";
import type { UpgradeNote } from "../notes";

const NAME = "connectionStateRecovery";

type Property = PropertyAssignment | ShorthandPropertyAssignment;

/** A server, and the option in its `socket`. */
interface Server {
  readonly call: CallExpression;
  readonly option: Option;
}

function serversOf(app: UpgradeApp): Server[] {
  return serverCalls(app).map((call) => {
    const socket = optionOf(app, call.getArguments()[0], "socket");
    return { call, option: within(app, socket, NAME) };
  });
}

/** Those that are quickdraw's as far as the code shows. What another package makes can be any server. */
function ownOf(app: UpgradeApp, servers: readonly Server[]): Server[] {
  return servers.filter(({ call }) => !isFromOutside(app, call));
}

/** Whether the object goes right into something of another package: Socket.IO's own `new Server(...)`. */
function isOthers(app: UpgradeApp, property: Property): boolean {
  const user = property.getParent().getParent();
  const isGiven = Node.isCallExpression(user) || Node.isNewExpression(user);
  return isGiven && packageOf(app, user.getExpression()) !== undefined;
}

/** Whether nothing but `calls` gets what `property` sets: it stands in one, or in a `const` that only they name. */
function isOnlyFor(app: UpgradeApp, calls: readonly Node[], property: Property): boolean {
  const isIn = (node: Node): boolean => node.getAncestors().some((it) => calls.includes(it));
  const holder = property.getFirstAncestorByKind(SyntaxKind.VariableDeclaration);
  const uses = holder === undefined ? [] : usesOf(app, holder);
  return isIn(property) || (uses.length > 0 && uses.every(isIn));
}

/** Takes the option out, and `socket` with it when that has nothing else. */
function takeOut(property: Property): void {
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
    const servers = serversOf(app);
    const own = ownOf(app, servers);
    const isSure = (setter: Node): boolean => own.some(({ option }) => isSetBy(option, setter));
    const written = [
      ...propertiesCalled(app, NAME).filter((it) => isSure(it) || !isOthers(app, it)),
      ...assignmentsTo(app, NAME),
    ].map((it) =>
      app.at(it, isSure(it) ? undefined : "the code doesn't show which server gets this"),
    );
    const outside = servers.filter(({ option }) => isOutside(app, option));
    return [...written, ...outside.map(({ call }) => app.at(call, unseen(NAME)))];
  },
  fix: (app) => {
    const servers = ownOf(app, serversOf(app));
    const calls = servers.map(({ call }) => call);
    propertiesCalled(app, NAME)
      .filter((it) => servers.some(({ option }) => isSetBy(option, it)))
      // The app's own Socket.IO server can have the same object, and keeps it.
      .filter((it) => isOnlyFor(app, calls, it))
      .forEach(takeOut);
  },
};
