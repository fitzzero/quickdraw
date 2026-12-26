// A server behind a cluster adapter: when a user's grants are reloaded, each node with a
// socket of theirs reads them itself, with its own `auth.loadServiceAccess`. No code shows
// whether what a loader reads can lag, so this names each one, and each server without one.

import { posix } from "node:path";
import { type CallExpression, Node, SyntaxKind } from "ts-morph";
import { isTestFile } from "../../project";
import type { UpgradeApp } from "../app";
import { callsOf, filesWith, serverCalls, unseen } from "../code/quickdraw";
import { type Option, optionOf, plain, resultOf } from "../code/values";
import type { UpgradeNote } from "../notes";

const LOADER = "loadServiceAccess";

const DOUBT = "the code doesn't show whether this server has a cluster adapter";

/** One of Socket.IO's adapters, by the name of its package. */
const PACKAGE = String.raw`(?:@socket\.io/[\w-]+-adapter|socket\.io-redis)`;

/** The servers that the app runs: a dispatcher has no sockets, and a test is no node. */
function serversOf(app: UpgradeApp): CallExpression[] {
  return serverCalls(app).filter(
    (call) =>
      !/(?:createDispatcher|createTestApp)$/u.test(call.getExpression().getText()) &&
      !isTestFile(app.at(call).file),
  );
}

/** The `io` of each adapter that the app sets once it has the server. */
function adaptedLater(app: UpgradeApp): Node[] {
  const own = filesWith(app, ".adapter(")
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.CallExpression))
    .flatMap((call) => {
      const callee = plain(call.getExpression());
      const isAdapter = Node.isPropertyAccessExpression(callee) && callee.getName() === "adapter";
      // `io.adapter()` only asks which one it is.
      return isAdapter && call.getArguments().length > 0 ? [callee.getExpression()] : [];
    });
  const redis = callsOf(app, "setupRedisAdapter").map((call) => call.getArguments()[0] ?? call);
  return [...own, ...redis].filter((io) => !isTestFile(app.at(io).file));
}

/** The call that made the server of `io`, when the code shows it: `server.io`. */
function madeBy(app: UpgradeApp, io: Node): Node | undefined {
  const target = plain(io);
  const server = Node.isPropertyAccessExpression(target)
    ? resultOf(app, target.getExpression())
    : undefined;
  return Node.isAwaitExpression(server) ? resultOf(app, server.getExpression()) : server;
}

/** Whether a package of the app depends on one of Socket.IO's adapters. */
function hasAdapterPackage(app: UpgradeApp): boolean {
  return app.files
    .filter((file) => posix.basename(file) === "package.json")
    .some((file) => new RegExp(`"${PACKAGE}"`, "u").test(app.read(file) ?? ""));
}

/** Where the code sets an adapter or loads the package of one, for an app whose servers it doesn't show. */
function adapterPlaces(app: UpgradeApp): Node[] {
  const isPackage = new RegExp(`^${PACKAGE}$`, "u");
  const loaded = filesWith(app, "@socket.io/", "socket.io-redis")
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.StringLiteral))
    .filter((it) => isPackage.test(it.getLiteralValue()) && !isTestFile(app.at(it).file));
  return [...adaptedLater(app), ...loaded];
}

/**
 * Whether a server has a cluster adapter. `adapted` are the servers that get one later,
 * with `undefined` for an adapter that can be any server's.
 */
function adapterOf(
  app: UpgradeApp,
  call: CallExpression,
  adapted: readonly (CallExpression | undefined)[],
): Option["state"] {
  const [options] = call.getArguments();
  const socket = optionOf(app, options, "socket");
  const { state } = socket.state === "there" ? optionOf(app, socket.value, "adapter") : socket;
  if (state === "there" || adapted.includes(call)) {
    return "there";
  }
  // `cluster` does nothing without an adapter, so there may be one out of sight.
  const isCluster = optionOf(app, options, "cluster").state === "there";
  return isCluster || adapted.includes(undefined) ? "hidden" : state;
}

/** Where a server gets its loader, or doesn't, and what to do there. */
function loaderOf(
  app: UpgradeApp,
  call: CallExpression,
): { readonly node: Node; readonly detail: string } | undefined {
  const auth = optionOf(app, call.getArguments()[0], "auth");
  if (auth.state !== "there") {
    // Without `auth` nobody signs in, so nobody has grants.
    return auth.state === "missing" ? undefined : { node: call, detail: unseen(`auth.${LOADER}`) };
  }
  const loader = optionOf(app, resultOf(app, auth.value) ?? auth.value, LOADER);
  if (loader.state === "there") {
    return { node: loader.node, detail: `\`${LOADER}\`: look at what it reads` };
  }
  return {
    node: auth.node,
    detail:
      loader.state === "hidden"
        ? unseen(`auth.${LOADER}`)
        : `no \`${LOADER}\`, so a grant that another node reloads never reaches the sockets here`,
  };
}

export const loaderReadsPrimary: UpgradeNote = {
  id: "loader-reads-primary",
  title: "Each node of a cluster loads a user's grants itself",
  todo: `If the app runs on several nodes, pass \`auth.${LOADER}\` on each of them, and let it read the database that takes the writes: no replica that can lag, no cache, and no answer shared with a query that was already on its way. A node that reads an older copy gives back a grant that was just taken away. On one node, only a loader that answers from a cache has to change: there, too, it can give such a grant back.`,
  detect: (app) => {
    const servers = serversOf(app);
    if (servers.length === 0) {
      // `qd` can come from where no name is followed to: an alias of the app's own.
      const detail = `a cluster adapter, and the code doesn't show its server: look at its \`auth.${LOADER}\``;
      return adapterPlaces(app).map((node) => app.at(node, detail));
    }
    const adapted = adaptedLater(app).map((io) => {
      const server = madeBy(app, io);
      return servers.find((call) => call === server);
    });
    const states = servers.map((call) => adapterOf(app, call, adapted));
    // One that is installed, and that no source shows: a script or another package can set it.
    const isElsewhere = states.every((state) => state === "missing") && hasAdapterPackage(app);
    // Two servers can share a loader. What is sure about one of them counts.
    const found = new Map<Node, string>();
    for (const [index, call] of servers.entries()) {
      const isSure = states[index] === "there";
      const loader = states[index] === "missing" && !isElsewhere ? undefined : loaderOf(app, call);
      if (loader !== undefined && (isSure || !found.has(loader.node))) {
        found.set(loader.node, isSure ? loader.detail : `${loader.detail}; ${DOUBT}`);
      }
    }
    return [...found].map(([node, detail]) => app.at(node, detail));
  },
};
