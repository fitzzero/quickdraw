// The app's own handler of the path that `createMcpHttpRouter` serves by itself now.

import { type CallExpression, Node, SyntaxKind } from "ts-morph";
import type { UpgradeApp } from "../app";
import { usesOf } from "../code/changes";
import { callsOf, filesWith } from "../code/quickdraw";
import {
  isFunction,
  onEveryPath,
  optionOf,
  plain,
  resultOf,
  textOf,
  valueOf,
  withOneValue,
} from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

/** The methods of Express that give a path to a handler. */
const ROUTES = new Set(["post", "get", "delete", "all", "use"]);

/** A path of the app, or of quickdraw's router. */
interface Path {
  /** `/mcp`, or what stands for it where the code doesn't show more: `env.MCP_PATH`. */
  readonly text: string;
  readonly isShown: boolean;
}

/** `/mcp` for `mcp/`, as the router reads its own path. */
function normal(...paths: readonly string[]): string {
  const parts = paths.flatMap((path) => path.split("/")).filter((part) => part !== "");
  return `/${parts.join("/")}`;
}

function pathOf(app: UpgradeApp, node: Node): Path {
  const text = textOf(app, node);
  return text === undefined
    ? { text: node.getText(), isShown: false }
    : { text: normal(text), isShown: true };
}

/** The method and the path of `app.post("/mcp", ...)`, with the call. */
interface Route {
  readonly call: CallExpression;
  readonly method: string;
  readonly path: Path;
}

/** Whether `use` gets a path first, and not a handler: `limiter`, `cors()`. */
function isPath(app: UpgradeApp, first: Node): boolean {
  const value = valueOf(app, first) ?? plain(first);
  return (
    textOf(app, first) !== undefined ||
    Node.isPropertyAccessExpression(value) ||
    Node.isBinaryExpression(value) ||
    Node.isTemplateExpression(value)
  );
}

function routeOf(app: UpgradeApp, call: CallExpression): Route | undefined {
  const callee = plain(call.getExpression());
  const [first, ...handlers] = call.getArguments();
  if (!Node.isPropertyAccessExpression(callee) || first === undefined || handlers.length === 0) {
    return undefined;
  }
  const method = callee.getName();
  return ROUTES.has(method) && (method !== "use" || isPath(app, first))
    ? { call, method, path: pathOf(app, first) }
    : undefined;
}

/** A router of quickdraw's, and where it answers. */
interface Router {
  /** The call that mounts it, or that makes it when the code doesn't show the other one. */
  readonly call: CallExpression;
  readonly path: Path;
}

/** The calls that get the router which `call` makes, itself or through the `const` that holds it. */
function usersOf(app: UpgradeApp, call: CallExpression): CallExpression[] {
  const holder = call.getParentIfKind(SyntaxKind.VariableDeclaration);
  const places = holder === undefined ? [call] : usesOf(app, holder);
  return places.flatMap((it) => it.getParentIfKind(SyntaxKind.CallExpression) ?? []);
}

function routersOf(app: UpgradeApp): Router[] {
  return callsOf(app, "createMcpHttpRouter").flatMap((call) => {
    const option = withOneValue(onEveryPath(optionOf(app, call.getArguments()[0], "path")));
    const own =
      option.state === "missing"
        ? { text: "/mcp", isShown: true }
        : option.state === "there" && option.value !== undefined
          ? pathOf(app, option.value)
          : { text: "", isShown: false };
    // app.use("/api", createMcpHttpRouter({ ... }))
    const mounted = usersOf(app, call).map((user) => {
      const mount = routeOf(app, user)?.path;
      const path =
        mount === undefined
          ? own
          : { text: normal(mount.text, own.text), isShown: mount.isShown && own.isShown };
      return { call: user, path };
    });
    return mounted.length > 0 ? mounted : [{ call, path: own }];
  });
}

/**
 * Whether `route` answers. A rate limiter or a sign-in check, which `use` takes for the
 * same path, passes on to the next one. A router of the app's doesn't, nor does a function
 * that is written with fewer than three parameters.
 */
function answers(app: UpgradeApp, { call, method }: Route): boolean {
  if (method !== "use") {
    return true;
  }
  const handler = resultOf(app, call.getArguments().at(-1));
  return Node.isCallExpression(handler)
    ? /(?:^|\.)Router$/u.test(handler.getExpression().getText())
    : isFunction(handler) && handler.getParameters().length < 3;
}

/** Whether the two paths can be the same. They surely are with the same text, or the same name for one. */
function canBeSame(route: Path, router: Path): boolean {
  const isShown = route.isShown && router.isShown;
  return route.text === router.text || (!isShown && /mcp/iu.test(route.text));
}

/** A route before the router in the same file still gets its requests. */
function comesFirst(route: Route, router: Router): boolean {
  return (
    route.call.getSourceFile() === router.call.getSourceFile() &&
    route.call.getStart() < router.call.getStart()
  );
}

export const ownMcpRoute: UpgradeNote = {
  id: "own-mcp-route",
  title: "`createMcpHttpRouter` answers `POST /mcp` itself",
  todo: "Take the app's own handler of that path out, or give the router another `path`. The router speaks MCP's Streamable HTTP transport there and answers GET and DELETE with 405, so a handler that comes after it gets no request.",
  detect: (app) => {
    const routers = routersOf(app);
    if (routers.length === 0) {
      return [];
    }
    const paths = routers.map(({ path }) => path.text).filter((path) => path !== "");
    return filesWith(app, "mcp", "Mcp", "MCP", ...paths)
      .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.CallExpression))
      .flatMap((call): Finding[] => {
        const route = routeOf(app, call);
        if (route === undefined || !answers(app, route)) {
          return [];
        }
        const router = routers.find(
          (it) => canBeSame(route.path, it.path) && !comesFirst(route, it),
        );
        if (router === undefined) {
          return [];
        }
        const isSameFile = router.call.getSourceFile() === call.getSourceFile();
        const path = route.path.isShown ? `"${route.path.text}"` : route.path.text;
        const detail = [
          `\`${route.method}(${path})\``,
          ...(route.path.text === router.path.text
            ? []
            : ["if the router has this `path`, which isn't shown"]),
          ...(isSameFile ? [] : ["unless it's mounted before the router: that is in another file"]),
        ];
        return [app.at(call, detail.join(", "))];
      });
  },
};
