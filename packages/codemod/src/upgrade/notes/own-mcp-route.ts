// The app's own handler of the path that `createMcpHttpRouter` serves by itself now.

import { type CallExpression, Node, SyntaxKind } from "ts-morph";
import type { UpgradeApp } from "../app";
import { callsOf, filesWith } from "../code/quickdraw";
import { isFunction, optionOf, plain, textOf, valueOf } from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

/** The methods of Express that give a path to a handler. */
const ROUTES = new Set(["post", "get", "delete", "all", "use"]);

/** `/mcp` for `mcp/`, as the router reads its own path. */
function normal(...paths: readonly string[]): string {
  const parts = paths.flatMap((path) => path.split("/")).filter((part) => part !== "");
  return `/${parts.join("/")}`;
}

/** The method and the path of `app.post("/mcp", ...)`, with the call. */
interface Route {
  readonly call: CallExpression;
  readonly method: string;
  readonly path: string;
}

function routeOf(app: UpgradeApp, call: CallExpression): Route | undefined {
  const callee = plain(call.getExpression());
  if (!Node.isPropertyAccessExpression(callee) || !ROUTES.has(callee.getName())) {
    return undefined;
  }
  const path = textOf(app, call.getArguments()[0]);
  return path === undefined ? undefined : { call, method: callee.getName(), path: normal(path) };
}

/** Where a router of quickdraw's answers. `path` is `undefined` when the code doesn't show it. */
interface Router {
  readonly call: CallExpression;
  readonly path: string | undefined;
}

function routersOf(app: UpgradeApp): Router[] {
  return callsOf(app, "createMcpHttpRouter").map((call) => {
    const own = optionOf(app, call.getArguments()[0], "path");
    const path = own.state === "there" ? textOf(app, own.value) : "/mcp";
    // app.use("/api", createMcpHttpRouter({ ... }))
    const user = call.getParentIfKind(SyntaxKind.CallExpression);
    const mounted = user === undefined ? undefined : routeOf(app, user);
    return { call, path: path === undefined ? undefined : normal(mounted?.path ?? "", path) };
  });
}

/**
 * Whether `route` answers. A rate limiter or a sign-in check, which `use` takes for
 * the same path, passes on to the next one: only a function written with fewer than
 * three parameters can't.
 */
function answers(app: UpgradeApp, { call, method }: Route): boolean {
  if (method !== "use") {
    return true;
  }
  const handler = valueOf(app, call.getArguments().at(-1));
  return isFunction(handler) && handler.getParameters().length < 3;
}

/** Whether `route` can have the router's path. */
function isSamePath(route: Route, { path }: Router): boolean {
  return path === undefined ? /mcp/iu.test(route.path) : path === route.path;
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
    return filesWith(app, "mcp", ...routers.flatMap(({ path }) => path ?? []))
      .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.CallExpression))
      .flatMap((call): Finding[] => {
        const route = routeOf(app, call);
        if (route === undefined || !answers(app, route)) {
          return [];
        }
        const router = routers.find((it) => isSamePath(route, it) && !comesFirst(route, it));
        if (router === undefined) {
          return [];
        }
        const isSameFile = router.call.getSourceFile() === call.getSourceFile();
        const detail = [
          `\`${route.method}("${route.path}")\``,
          ...(router.path === undefined
            ? ["if the router has this `path`, which isn't shown"]
            : []),
          ...(isSameFile ? [] : ["unless it's mounted before the router: that is in another file"]),
        ];
        return [app.at(call, detail.join(", "))];
      });
  },
};
