// `requireSession(keys)` (finding F2.11 of the quickdraw-chat migration): an
// Express middleware for the app's own REST routes over the auth routes
// kit's sessions. It reads the request's credential the way the HTTP
// transport and `GET /auth/me` do (the session cookie under the shared
// naming rule, else an `Authorization: Bearer` token), verifies the JWT once
// and asks the session store whether the session it names is still live, so
// a signed-out session stops authenticating REST calls at once. 4.1's
// `createRequireAuth` stays for token-keyed sessions; over the kit's
// sessions it verified the JWT twice (its own check, then `liveSession`).
//
// It also builds the request's principal as `socketAuth` builds a socket's
// (`loadPrincipal`, default `{ userId, kind: "user" }`), and `sessionOf(req)`
// hands the route its user, session and principal, typed, without a cast of
// `req`, whose Express type has no `userId` (finding F5.4). The route then
// calls the services in process as that principal: `qd.caller(principal)`
// loads its service-wide grants as a socket's handshake does (F5.1).
//
// The session cookie is ambient, so a request that authenticates with it
// gets the Origin rule `/qd` calls get from `socketAuth` (finding F8.5 of the
// quickdraw-chat migration, and the final review of the release candidates:
// a cross-site form POST reached a route as the user): an `Origin` outside
// `allowedOrigins` is answered 403 `FORBIDDEN`, and a request without one
// (curl, a server forwarding the cookie) is accepted unless `Sec-Fetch-Site`
// names another site. The list defaults to the one the `createAuthRoutes`
// writing to the same session store object was given (the object, not its
// table: a second store over the same table is another object); without
// either, no page may use the cookie here, and the first cookie refused for
// want of a list logs an error naming both fixes, which a page in
// development is told too (finding F11.4 of the quickdraw-chat migration).
// A bearer token needs no Origin.
//
// `tokenPrecedence: "bearer-first"` lets an `Authorization: Bearer` header
// win over the cookie: a CLI's or a preview's token, sent by a browser that
// also holds a session cookie, signs the request in as the token's user, and
// a token that is bad, expired, revoked or empty is refused, never replaced
// by the cookie's user.
//
// `optionalSession(keys)` reads the request the same way but refuses
// nothing: a request without a live session (no credential, a bad or
// revoked one, a user `loadPrincipal` has no principal for, or the cookie
// from a page the origin list does not name) goes on anonymous, and
// `optionalSessionOf(req)` is `null` for it, so a route behind a capability
// URL decides what an anonymous caller may do. A failing store or
// `loadPrincipal` still goes to `next(error)`.

import type { ServerResponse } from "node:http";
import { guardLogger, type Logger } from "../../observability/guardLogger";
import { httpCredentialOf, transportCookieNaming, type HttpRequest } from "../../transports/body";
import type { Principal } from "../../types";
import { checkTokenPrecedence, type TokenPrecedence } from "../restMiddleware";
import { originAllowlist, routeOriginsOf, type AllowedOrigin } from "./origins";
import { refuse } from "./respond";
import { COOKIE_REFUSED, httpCookieOriginAllowed, type PrincipalLoader } from "./socketAuth";
import { checkSessionKeys, liveSession, type SessionKeys } from "./tokens";

/** Options of {@link requireSession} and {@link optionalSession}. */
export interface RequireSessionOptions<P extends Principal = Principal> {
  /**
   * The session cookie's name, when the app gave the routes one
   * (`createAuthRoutes({ cookie: { name } })`). Default: the name the routes
   * set on the same request, by the shared rule (`__Host-session` over
   * HTTPS, `session` over plain HTTP or with `COOKIE_DOMAIN`).
   */
  readonly cookieName?: string;
  /**
   * Builds the principal of the session's user, as `socketAuth`'s option of
   * the same name builds a socket's: give both the same function, so a REST
   * route calls the services as the user's sockets do. Its `userId` must be
   * the session's; `null` answers 401 (`optionalSession`: no session).
   * Default `{ userId, kind: "user" }`.
   */
  readonly loadPrincipal?: PrincipalLoader<P>;
  /**
   * The pages that may use the session cookie on these routes, as
   * `createAuthRoutes` and `socketAuth` take them: a request with the cookie
   * and an `Origin` outside the list is answered 403 `FORBIDDEN`
   * (`optionalSession`: no session). Default: the list of the
   * `createAuthRoutes` that writes to the same session store object
   * (`keys.sessions` must be the object the routes were given: a second
   * store over the same table is another object), else none, so only a
   * request without `Origin` (curl, a server forwarding the cookie) uses the
   * cookie, and the first one refused for want of a list is logged. A bearer
   * token needs no Origin.
   */
  readonly allowedOrigins?: readonly AllowedOrigin[];
  /**
   * Which credential wins when a request carries both the session cookie
   * and an `Authorization: Bearer` header. Default `"cookie-first"`: the
   * cookie, as `GET /auth/me` and the HTTP transport read it.
   * `"bearer-first"`: a header that names the Bearer scheme decides alone,
   * so a CLI's or a preview's token signs the request in as its own user
   * beside the browser's cookie, with no Origin check, and a token that is
   * bad, expired, revoked or empty answers 401 (`optionalSession`: no
   * session), never the cookie's user. A request without that header still
   * uses the cookie, under the Origin rule.
   */
  readonly tokenPrecedence?: TokenPrecedence;
  /**
   * Where a session cookie refused for want of any origin list (no
   * `allowedOrigins`, and no `createAuthRoutes` over the same session store
   * object) is logged, once, as an error naming both fixes. Default: the
   * console.
   */
  readonly logger?: Logger;
}

/** What {@link sessionOf} answers for a request `requireSession` or `optionalSession` let through with a session. */
export interface RequestSession<P extends Principal = Principal> {
  /** The signed-in user. */
  readonly userId: string;
  /** The session the credential named: `server.access.disconnectUser(userId, { sessionId })` ends its sockets. */
  readonly sessionId: string;
  /**
   * The user's principal, to call the services as: `qd.caller(principal)`,
   * which loads its service-wide grants as a socket's handshake does.
   */
  readonly principal: P;
}

/** A request `requireSession` let through: its user, its session and its principal. */
export type SessionRequest<P extends Principal = Principal> = HttpRequest & {
  /** The signed-in user. */
  userId?: string;
  /** The session the credential named. */
  sessionId?: string;
  /** The user's principal. */
  principal?: P;
};

/** What {@link requireSession} and {@link optionalSession} return: an Express (4 or 5) middleware. */
export type SessionMiddleware<P extends Principal = Principal> = (
  req: SessionRequest<P>,
  res: ServerResponse,
  next: (error?: unknown) => void,
) => void;

/** The sessions `requireSession` and `optionalSession` let requests through with, by request. */
const SESSIONS = new WeakMap<object, RequestSession>();

/** The requests `optionalSession` checked, with a session or without. */
const CHECKED = new WeakSet<object>();

/** No page may use the cookie: what applies without `allowedOrigins` and without the routes' list. */
const NO_ORIGINS = originAllowlist([], "requireSession", true);

/** The middleware a check is made for: the name its errors and its log give. */
type Owner = "requireSession" | "optionalSession";

/**
 * Why the cookie is refused when there is no list at all (finding F11.4):
 * logged once, and what a page in development is told.
 */
function noListMessage(owner: Owner): string {
  return `${owner} has no origin list, so no page may use the session cookie: pass it the sessions object createAuthRoutes was given (the same store object: a second store over the same table is another), or pass allowedOrigins`;
}

/** What a request's credential came to: its session, or the answer `requireSession` gives without one. */
type Checked =
  | { readonly session: RequestSession }
  | { readonly refused: "UNAUTHENTICATED" | "FORBIDDEN"; readonly message: string };

/**
 * Checks `keys` and `options` for `owner`, and returns the check each
 * request goes through: its credential (by `tokenPrecedence`), the cookie's
 * Origin, the session in the store, and the principal. A failing store or
 * `loadPrincipal`, or a principal of another user, rejects.
 */
function sessionCheck(
  keys: SessionKeys,
  options: RequireSessionOptions,
  owner: Owner,
): (req: SessionRequest) => Promise<Checked> {
  checkSessionKeys(keys, owner);
  const naming = transportCookieNaming(options.cookieName);
  const { loadPrincipal } = options;
  if (loadPrincipal !== undefined && typeof loadPrincipal !== "function") {
    throw new TypeError(`${owner}: loadPrincipal must be a function`);
  }
  const precedence = checkTokenPrecedence(options.tokenPrecedence, owner);
  const given =
    options.allowedOrigins === undefined
      ? undefined
      : originAllowlist(options.allowedOrigins, owner, true);
  const logger = guardLogger(options.logger);
  const noList = noListMessage(owner);
  let toldNoList = false;
  return async (req) => {
    const credential = httpCredentialOf(req, naming, precedence);
    if (credential?.from === "cookie") {
      // Read now: the routes may be made after this middleware.
      const routes = given === undefined ? routeOriginsOf(keys.sessions) : undefined;
      if (!httpCookieOriginAllowed(req.headers, given ?? routes ?? NO_ORIGINS)) {
        const listless = given === undefined && routes === undefined;
        if (listless && !toldNoList) {
          toldNoList = true;
          logger.error(noList, { category: "quickdraw.auth", origin: req.headers.origin });
        }
        const development = process.env.NODE_ENV !== "production";
        return { refused: "FORBIDDEN", message: listless && development ? noList : COOKIE_REFUSED };
      }
    }
    // A bearer header without a token (under "bearer-first") names no session.
    const token = credential === null || credential.token === "" ? null : credential.token;
    const session = token === null ? null : await liveSession(keys, token);
    if (session === null) {
      return { refused: "UNAUTHENTICATED", message: "Not signed in" };
    }
    const principal: Principal | null | undefined =
      loadPrincipal === undefined
        ? { userId: session.userId, kind: "user" }
        : await loadPrincipal(session.userId, session);
    if (principal === null || principal === undefined) {
      return { refused: "UNAUTHENTICATED", message: "The session's user has no principal" };
    }
    if (principal.userId !== session.userId) {
      throw new TypeError(
        `${owner}: loadPrincipal must return the principal of the session's user`,
      );
    }
    return {
      session: Object.freeze({ userId: session.userId, sessionId: session.id, principal }),
    };
  };
}

/** Keeps the session found for `req`, for `sessionOf` and `optionalSessionOf`, and sets it on `req`. */
function attach(req: SessionRequest, session: RequestSession): void {
  SESSIONS.set(req, session);
  req.userId = session.userId;
  req.sessionId = session.sessionId;
  req.principal = session.principal;
}

/**
 * A middleware that lets a request through only with a live session of the
 * auth routes kit, keeping its user, session and principal for
 * {@link sessionOf} (and setting `req.userId`, `req.sessionId` and
 * `req.principal`); anything else answers 401
 * `{ error: "UNAUTHENTICATED", message }`, the routes' own failure shape, and
 * the session cookie sent from a page `allowedOrigins` does not list answers
 * 403 `{ error: "FORBIDDEN", message }`. A failing session store or
 * `loadPrincipal` is passed to `next(error)`. With `tokenPrecedence:
 * "bearer-first"`, an `Authorization: Bearer` header decides alone, beside
 * any cookie. {@link optionalSession} is the same check, refusing nothing.
 *
 * @example
 * app.post("/api/push/resubscribe", express.json(), requireSession(keys), (req, res) => {
 *   const { principal } = sessionOf(req);
 *   // await qd.caller(principal).pushService.subscribePush(req.body), then answer
 * });
 */
export function requireSession<P extends Principal>(
  keys: SessionKeys,
  options: RequireSessionOptions<P> & { readonly loadPrincipal: PrincipalLoader<P> },
): SessionMiddleware<P>;
export function requireSession(
  keys: SessionKeys,
  options?: RequireSessionOptions,
): SessionMiddleware;
export function requireSession(
  keys: SessionKeys,
  options: RequireSessionOptions = {},
): SessionMiddleware {
  const check = sessionCheck(keys, options, "requireSession");
  return (req, res, next) => {
    const run = async (): Promise<void> => {
      const checked = await check(req);
      if ("refused" in checked) {
        refuse(res, checked.refused, checked.message);
        return;
      }
      attach(req, checked.session);
      next();
    };
    run().catch((error: unknown) => {
      next(error);
    });
  };
}

/**
 * A middleware that reads the request's session as {@link requireSession}
 * does, with the same options, but refuses nothing: a request with a live
 * session goes on with its user, session and principal (for
 * {@link optionalSessionOf}, `sessionOf`, and `req.userId`, `req.sessionId`
 * and `req.principal`), and any other goes on anonymous, with nothing set:
 * no credential; a token that is bad, expired, revoked or empty; a user
 * `loadPrincipal` has no principal for; or the session cookie from a page
 * `allowedOrigins` does not list, which never stands for its user there.
 * A failing session store or `loadPrincipal`, or a principal of another
 * user, is passed to `next(error)`. For a route anyone with its link may
 * use (a capability URL) that tells a signed-in user apart.
 *
 * @example
 * app.get("/api/shared/:token", optionalSession(keys), (req, res) => {
 *   const viewer = optionalSessionOf(req)?.userId ?? null;
 *   // answer what the link's token grants, and what viewer may see besides
 * });
 */
export function optionalSession<P extends Principal>(
  keys: SessionKeys,
  options: RequireSessionOptions<P> & { readonly loadPrincipal: PrincipalLoader<P> },
): SessionMiddleware<P>;
export function optionalSession(
  keys: SessionKeys,
  options?: RequireSessionOptions,
): SessionMiddleware;
export function optionalSession(
  keys: SessionKeys,
  options: RequireSessionOptions = {},
): SessionMiddleware {
  const check = sessionCheck(keys, options, "optionalSession");
  return (req, _res, next) => {
    const run = async (): Promise<void> => {
      const checked = await check(req);
      CHECKED.add(req);
      if ("session" in checked) {
        attach(req, checked.session);
      }
      next();
    };
    run().catch((error: unknown) => {
      next(error);
    });
  };
}

/**
 * The user, session and principal `requireSession` (or `optionalSession`)
 * let `req` through with, typed: `P` is the type its `loadPrincipal` returns
 * (`sessionOf<AppPrincipal>(req)`). Throws a `TypeError` for a request
 * neither let through with a session: a route mounted without
 * `requireSession`.
 *
 * @example
 * const { principal } = sessionOf(req);
 * res.json(await qd.caller(principal).taskService.get({ id: req.params.id }));
 */
export function sessionOf<P extends Principal = Principal>(req: object): RequestSession<P> {
  const session = SESSIONS.get(req);
  if (session === undefined) {
    throw new TypeError(
      "sessionOf: no requireSession let this request through; mount requireSession(keys) before the route",
    );
  }
  return session as RequestSession<P>;
}

/**
 * The user, session and principal `optionalSession` (or `requireSession`)
 * let `req` through with, typed as {@link sessionOf}'s; `null` for a request
 * `optionalSession` let through anonymous. Throws a `TypeError` for a
 * request neither checked: a route mounted without `optionalSession`, which
 * would otherwise take every caller for anonymous.
 *
 * @example
 * const session = optionalSessionOf<AppPrincipal>(req);
 * const caller = session === null ? null : qd.caller(session.principal);
 */
export function optionalSessionOf<P extends Principal = Principal>(
  req: object,
): RequestSession<P> | null {
  const session = SESSIONS.get(req);
  if (session === undefined && !CHECKED.has(req)) {
    throw new TypeError(
      "optionalSessionOf: no optionalSession checked this request; mount optionalSession(keys) before the route",
    );
  }
  return (session as RequestSession<P> | undefined) ?? null;
}
