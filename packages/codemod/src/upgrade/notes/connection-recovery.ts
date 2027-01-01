// `connectionStateRecovery` in `createServer`'s `socket`: the server doesn't start
// with it, because a socket that came back this way skipped the sign-in.

import {
  type CallExpression,
  type Identifier,
  Node,
  type PropertyAssignment,
  type ShorthandPropertyAssignment,
  type SourceFile,
  SyntaxKind,
  type VariableDeclaration,
} from "ts-morph";
import type { UpgradeApp } from "../app";
import { usesOf } from "../code/changes";
import { declarationOf, exportedFrom, importedBy, isCore, moduleOf } from "../code/names";
import {
  filesWith,
  isOutside,
  isQuickdraws,
  packageOf,
  serverCalls,
  unseen,
  unseenAt,
} from "../code/quickdraw";
import { assignmentsTo, isSetBy, propertiesCalled } from "../code/settings";
import { isAnyFunction, isFunction, mentionsOf, wholeOf } from "../code/syntax";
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

/** Those that the code shows to be quickdraw's. Any other one can be a server of the app's own. */
function ownOf(app: UpgradeApp, servers: readonly Server[]): Server[] {
  return servers.filter(({ call }) => isQuickdraws(app, call));
}

/** Whether the object goes right into something of another package: Socket.IO's own `new Server(...)`. */
function isOthers(app: UpgradeApp, property: Property): boolean {
  const user = property.getParent().getParent();
  const isGiven = Node.isCallExpression(user) || Node.isNewExpression(user);
  return isGiven && packageOf(app, user.getExpression()) !== undefined;
}

/**
 * Whether some file has all that the file of `holder` exports, and may take `holder` by a
 * name that doesn't stand there: `config["options"]`, `Object.values(config)`, `import("./config")`.
 */
function isTakenWhole(app: UpgradeApp, holder: VariableDeclaration): boolean {
  const isHolder = (from: SourceFile, module: string | undefined): boolean =>
    module !== undefined && exportedFrom(app, from, module, holder.getName()) === holder;
  return filesWith(app, "* as ", "import(", "require(").some((file) => {
    const spaces = file.getImportDeclarations().flatMap((it) => {
      const name = it.getNamespaceImport();
      return name !== undefined && isHolder(file, moduleOf(it)) ? [name] : [];
    });
    const isWhole = (mention: Identifier): boolean => {
      const parent = mention.getParent();
      return !Node.isNamespaceImport(parent) && !Node.isPropertyAccessExpression(parent);
    };
    const loaded = file
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .filter((it) => /^(?:import|require)$/u.test(it.getExpression().getText()))
      .flatMap((it) => it.getArguments()[0] ?? []);
    // export * as config from "./config"
    const isHandedOn = file
      .getExportDeclarations()
      .some((it) => it.getNamespaceExport() !== undefined && isHolder(file, moduleOf(it)));
    return (
      isHandedOn ||
      spaces.some((name) => mentionsOf(file, name.getText()).some(isWhole)) ||
      loaded.some((it) => Node.isStringLiteral(it) && isHolder(file, it.getLiteralValue()))
    );
  });
}

/**
 * Whether the app may take what `holder` exports where `usesOf` doesn't hear it: under
 * another name, out of the whole module, or in a JavaScript file.
 */
function isTakenUnheard(app: UpgradeApp, holder: VariableDeclaration): boolean {
  const name = holder.getName();
  const isUnheard = (mention: Identifier): boolean => {
    const parent = mention.getParent();
    if (Node.isImportSpecifier(parent) || Node.isExportSpecifier(parent)) {
      return parent.getAliasNode() !== undefined && parent.getNameNode() === mention;
    }
    return Node.isBindingElement(parent)
      ? parent.getPropertyNameNode() === mention
      : Node.isPropertyAccessExpression(parent) && parent.getNameNode() === mention;
  };
  return (
    app.files.some((it) => /\.[cm]?jsx?$/u.test(it) && app.read(it)?.includes(name) === true) ||
    filesWith(app, name).some((file) => mentionsOf(file, name).some(isUnheard)) ||
    isTakenWhole(app, holder)
  );
}

/** Helpers of TypeScript's that demand no more than the type they get. */
const LENIENT = ["const", "Omit", "Partial", "Pick", "Readonly"];

/** Whether an object without the option surely has `type` too, as Socket.IO's and quickdraw's own types let it. */
function isUndemanding(app: UpgradeApp, type: Node | undefined): boolean {
  const parts = type === undefined ? [] : [type, ...type.getDescendants()];
  const names = parts.filter((it) => Node.isTypeReference(it)).map((it) => it.getTypeName());
  const isOpen = names.every((name) => {
    const from = Node.isIdentifier(name) ? importedBy(declarationOf(app, name))?.module : undefined;
    return LENIENT.includes(name.getText()) || from === "socket.io" || isCore(from ?? "");
  });
  const isNamed = names.length > 0 || parts.every((it) => it.getText() === "any");
  return isNamed && isOpen && !parts.some((it) => Node.isTypeLiteral(it));
}

/** The object or the call that `node` goes right into, through nothing but literals, spreads, conditions and members. */
function targetOf(app: UpgradeApp, node: Node): Node | undefined {
  let current = node;
  for (let parent = current.getParent(); parent !== undefined; parent = current.getParent()) {
    const isStored =
      Node.isBinaryExpression(parent) &&
      !/^(?:&&|\|\||\?\?)$/u.test(parent.getOperatorToken().getText());
    const isAsserted =
      Node.isAsExpression(parent) ||
      Node.isSatisfiesExpression(parent) ||
      Node.isTypeAssertion(parent)
        ? !isUndemanding(app, parent.getTypeNode())
        : false;
    if (isStored || isAsserted) {
      return undefined;
    }
    const isMember = Node.isPropertyAccessExpression(parent) && parent.getExpression() === current;
    if (!isMember && wholeOf(current) === current) {
      return parent;
    }
    current = parent;
  }
  return undefined;
}

/** Whether `node` goes right into one of `calls`, and into no function or server on its way. */
function isGivenTo(app: UpgradeApp, calls: readonly Node[], node: Node): boolean {
  const target = targetOf(app, node);
  return target !== undefined && calls.includes(target);
}

/** The variable that has the object of `property`, or the function that makes it: `const make = () => ({ ... })`. */
function holderOf(
  app: UpgradeApp,
  property: Property,
): { readonly holder: VariableDeclaration; readonly isMade: boolean } | undefined {
  const target = targetOf(app, property.getParent());
  const made = Node.isReturnStatement(target) ? target.getFirstAncestor(isAnyFunction) : target;
  const fn = isFunction(made) ? made : undefined;
  const holder = fn === undefined ? target : fn.getParent();
  if (!Node.isVariableDeclaration(holder) || !Node.isIdentifier(holder.getNameNode())) {
    return undefined;
  }
  return [holder.getTypeNode(), fn?.getReturnTypeNode()].every((it) => isUndemanding(app, it))
    ? { holder, isMade: fn !== undefined }
    : undefined;
}

/**
 * Whether the code shows that nothing but `calls` gets what `property` sets: it stands
 * right in one, or in a `const` or a function's answer that goes only there. What passes
 * through another function may be kept by it, for a server of the app's own.
 */
function isOnlyFor(app: UpgradeApp, calls: readonly Node[], property: Property): boolean {
  if (isGivenTo(app, calls, property.getParent())) {
    return true;
  }
  const held = holderOf(app, property);
  if (held === undefined) {
    return false;
  }
  const uses = usesOf(app, held.holder).map((use) => {
    const call = use.getParent();
    const isCall = Node.isCallExpression(call) && call.getExpression() === use;
    return held.isMade ? (isCall ? call : undefined) : use;
  });
  const isExported = held.holder.getVariableStatement()?.hasExportKeyword() === true;
  return (
    uses.length > 0 &&
    uses.every((it) => it !== undefined && isGivenTo(app, calls, it)) &&
    !(isExported && isTakenUnheard(app, held.holder))
  );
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
      ...assignmentsTo(app, NAME).map(({ node }) => node),
    ].map((it) =>
      app.at(it, isSure(it) ? undefined : "the code doesn't show which server gets this"),
    );
    const outside = servers.filter(({ option }) => isOutside(app, option));
    return [...written, ...outside.map(({ call }) => unseenAt(app, call, unseen(NAME)))];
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
