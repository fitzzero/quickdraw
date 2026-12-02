/**
 * REST authentication middleware factory.
 *
 * Authenticates requests via session cookie or Bearer token, verifies the JWT,
 * then checks session revocation via an injected lookup (the app owns the
 * database). Uses structural request/response types so there is no runtime or
 * type dependency on Express.
 */

import type { IncomingHttpHeaders } from "node:http";
import { readVerifiedJWT } from "./jwt";
import { cookieDomainFromEnv, sessionCookieNamesFor } from "./sessionCookie";

export interface AuthRequest {
  cookies?: Record<string, string>;
  /** Its headers: `authorization`, and what says whether it came over HTTPS (`sessionCookieNamesFor`). */
  headers: IncomingHttpHeaders;
  /** Express's `req.secure`. */
  secure?: unknown;
  userId?: string;
}

export interface AuthResponse {
  status(code: number): { json(body: unknown): unknown };
}

/**
 * Which credential wins when a request carries both the session cookie and
 * an `Authorization: Bearer` header. `"cookie-first"` (the default): the
 * cookie. `"bearer-first"`: a header that names the Bearer scheme decides
 * the request alone, so a CLI's or a preview's token is used even where the
 * browser also sends a session cookie, and a token that is bad, expired,
 * revoked or empty is refused rather than replaced by the cookie.
 */
export type TokenPrecedence = "cookie-first" | "bearer-first";

/**
 * `precedence`, or `"cookie-first"` when it is `undefined`; a `TypeError`
 * naming `owner` for anything else.
 */
export function checkTokenPrecedence(precedence: unknown, owner: string): TokenPrecedence {
  if (precedence === undefined) {
    return "cookie-first";
  }
  if (precedence !== "cookie-first" && precedence !== "bearer-first") {
    throw new TypeError(`${owner}: tokenPrecedence must be "cookie-first" or "bearer-first"`);
  }
  return precedence;
}

/** An `Authorization` value of the Bearer scheme, in any case, with or without a token. */
const BEARER_SCHEME = /^bearer(?:\s|$)/i;

/**
 * Whether an `Authorization` header names the Bearer scheme:
 * `"Bearer <token>"`, or `"Bearer"` alone, which is what `"Bearer "` arrives
 * as once HTTP trims the value. Under `"bearer-first"` such a header decides
 * the request, whatever it holds.
 */
export function sendsBearer(authorization: string | undefined): boolean {
  return typeof authorization === "string" && BEARER_SCHEME.test(authorization);
}

/** The token of an `Authorization: Bearer <token>` header, else `null`. */
export function bearerTokenOf(authorization: string | undefined): string | null {
  return authorization?.startsWith("Bearer ") === true ? authorization.slice(7) : null;
}

export interface RequireAuthOptions {
  /**
   * Look up the session for a token. Return null when the session does not
   * exist; sessions past expiresAt are rejected. This mirrors the socket auth
   * path so a revoked/logged-out session can no longer authenticate REST
   * requests until the JWT naturally expires.
   */
  getSession: (token: string) => Promise<{ expiresAt: Date } | null>;
  /** JWT signing secret. Defaults to process.env.JWT_SECRET. */
  jwtSecret?: string;
  /**
   * Cookie to read the JWT from. Default: the names `setSessionCookie` and
   * the auth routes set on the same request (`sessionCookieNamesFor`):
   * `__Host-session` over HTTPS, `__Host-session` then `session` over plain
   * HTTP or when `COOKIE_DOMAIN` is set.
   */
  cookieName?: string;
  /**
   * Which credential wins when a request carries both the cookie and an
   * `Authorization: Bearer` header. Default `"cookie-first"`. With
   * `"bearer-first"` the header decides alone: a token that is bad,
   * expired, revoked or empty answers 401, never the cookie's user.
   */
  tokenPrecedence?: TokenPrecedence;
}

/**
 * Extract a JWT from the session cookie (`req.cookies`, from `cookie-parser`)
 * or Authorization header (by default, the cookie takes priority). Without a
 * `cookieName`, the cookie is read under the names `setSessionCookie` sets on
 * the same request. With `tokenPrecedence` `"bearer-first"`, a header that
 * names the Bearer scheme decides alone: its token, or `""` when it holds
 * none (or names the scheme in another case), which no session matches;
 * never the cookie.
 */
export function extractBearerOrCookieToken(
  req: AuthRequest,
  cookieName?: string,
  tokenPrecedence: TokenPrecedence = "cookie-first",
): string | null {
  const precedence = checkTokenPrecedence(tokenPrecedence, "extractBearerOrCookieToken");
  const authHeader = req.headers.authorization;
  if (precedence === "bearer-first" && sendsBearer(authHeader)) {
    return bearerTokenOf(authHeader) ?? "";
  }

  const { cookies } = req;
  const names = sessionCookieNamesFor(req, { cookieName, domain: cookieDomainFromEnv() });
  const name = names.find((candidate) => cookies?.[candidate] !== undefined);
  const cookieToken = name === undefined ? undefined : cookies?.[name];
  if (cookieToken) return cookieToken;

  return bearerTokenOf(authHeader);
}

/**
 * Create an Express-compatible middleware that attaches req.userId on success
 * and responds 401 on failure.
 */
export function createRequireAuth(
  options: RequireAuthOptions,
): (req: AuthRequest, res: AuthResponse, next: () => void) => Promise<void> {
  const precedence = checkTokenPrecedence(options.tokenPrecedence, "createRequireAuth");
  return async (req, res, next) => {
    const token = extractBearerOrCookieToken(req, options.cookieName, precedence);
    if (!token) {
      res.status(401).json({ error: "Missing or invalid authorization" });
      return;
    }

    const secret = options.jwtSecret ?? process.env.JWT_SECRET;
    if (!secret) {
      res.status(401).json({ error: "Authentication is not configured" });
      return;
    }

    const payload = await readVerifiedJWT(token, secret);
    if (!payload?.userId) {
      res.status(401).json({ error: "Invalid or expired token" });
      return;
    }

    const session = await options.getSession(token);
    if (!session || session.expiresAt < new Date()) {
      res.status(401).json({ error: "Session expired or revoked" });
      return;
    }

    req.userId = payload.userId;
    next();
  };
}
