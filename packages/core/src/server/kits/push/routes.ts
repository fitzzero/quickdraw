// The two addresses of the push kit, as one middleware for Express (4 or 5), in
// Node's own terms like the auth routes (`../../auth/routes/createAuthRoutes.ts`).
// `defineApp` mounts it by itself.
//
// - `GET /api/push/sw.js` is the service worker's text (`worker.ts`), which the
//   app's own `public/sw.js` loads, from the address of the pages. An app's
//   server tells browsers that all its answers are for its own address alone
//   (`../../app/express.ts`), and a browser would keep this one from the worker.
//   So this one says `cross-origin`. It has no limiter: every page that is
//   opened asks for it, a whole office may have one address, and the text is a
//   constant.
// - `POST /api/push/resubscribe` takes a browser's new address (`renewal.ts`).

import type { ServerResponse } from "node:http";
import type { RequireSessionOptions } from "../../auth/routes/requireSession";
import { pathOf, type AuthRouteRequest } from "../../auth/routes/respond";
import type { SessionKeys } from "../../auth/routes/tokens";
import type { Dispatcher } from "../../dispatcher";
import { guardLogger } from "../../observability/guardLogger";
import type { Principal } from "../../types";
import { renewalRoute, type Limiter } from "./renewal";
import { pushFactsOf, pushServiceIn } from "./served";
import { pushWorkerScript } from "./worker";

/** Options of `push.routes`. */
export interface PushRoutesOptions<P extends Principal = Principal> extends Pick<
  RequireSessionOptions<P>,
  "loadPrincipal" | "allowedOrigins" | "cookieName" | "logger"
> {
  /** The server from `createServer`, which has the push service among its services. */
  readonly server: { readonly dispatcher: object };
  /** The sessions and the secret of the app's auth routes, as `requireSession` takes them. */
  readonly keys: SessionKeys;
  /** Where both addresses are. Default `"/api/push"`: the line in the app's `public/sw.js` has it too. */
  readonly basePath?: string;
  /**
   * The limiter of `POST /api/push/resubscribe`. Default:
   * `createAuthLimiter()`, 20 requests per 15 minutes per IP, which needs the
   * optional peer `express-rate-limit`. `false` for none.
   */
  readonly rateLimit?: Limiter | false;
}

/** What `push.routes` returns: it answers its two addresses, and lets every other request through. */
export type PushRoutes = (
  req: AuthRouteRequest,
  res: ServerResponse,
  next: (error?: unknown) => void,
) => void;

/**
 * The routes of the push kit, as one Express middleware: the service worker that
 * the app's `public/sw.js` loads, and the address where it renews a
 * subscription. Mount it behind the app's CORS middleware, which has to let the
 * web app's origin in with credentials. An app that `defineApp` makes has both
 * already.
 *
 * @example
 * const server = qd.createServer({ app, services: [pushService, taskService], db, auth });
 * app.use(push.routes({ server, keys: { sessions, jwtSecret } }));
 */
export function pushRoutes<P extends Principal = Principal>({
  server,
  basePath = "/api/push",
  rateLimit,
  logger,
  ...session
}: PushRoutesOptions<P>): PushRoutes {
  const { registry, caller } = server.dispatcher as Dispatcher;
  const service = pushServiceIn(registry.services.values());
  if (service === undefined) {
    throw new TypeError(
      "push.routes: the server has no push service. Add yours to its services: qd.defineService(contract, push.service(contract))",
    );
  }
  const { icon, badge } = pushFactsOf(service) ?? {};
  const resubscribePath = `${basePath}/resubscribe`;
  const script = pushWorkerScript({
    resubscribePath,
    ...(icon === undefined ? {} : { icon }),
    ...(badge === undefined ? {} : { badge }),
  });
  const renewal = renewalRoute({
    ...(session as Omit<PushRoutesOptions, "server">),
    rateLimit,
    logger: guardLogger(logger),
    renew: async (principal, subscription) =>
      await caller(principal)[service.name]?.subscribePush?.(subscription as never),
  });
  return (req, res, next) => {
    switch (`${req.method ?? ""} ${pathOf(req)}`) {
      case `GET ${basePath}/sw.js`:
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/javascript; charset=utf-8");
        res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
        // A browser asks each time, and has a new version at once
        res.setHeader("Cache-Control", "no-cache");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.end(script);
        return;
      case `POST ${resubscribePath}`:
        renewal(req, res);
        return;
      default:
        next();
    }
  };
}
