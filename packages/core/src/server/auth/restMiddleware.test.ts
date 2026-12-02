// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createJWT } from "./jwt";
import {
  createRequireAuth,
  extractBearerOrCookieToken,
  type AuthRequest,
  type AuthResponse,
  type RequireAuthOptions,
} from "./restMiddleware";

const SECRET = "test-secret";

function createFakeResponse(): {
  res: AuthResponse;
  state: { status?: number; body?: unknown };
} {
  const state: { status?: number; body?: unknown } = {};
  const res: AuthResponse = {
    status(code) {
      state.status = code;
      return {
        json(body) {
          state.body = body;
          return body;
        },
      };
    },
  };
  return { res, state };
}

async function run(
  req: AuthRequest,
  getSession: (token: string) => Promise<{ expiresAt: Date } | null>,
  options: Partial<RequireAuthOptions> = {},
): Promise<{ status?: number; body?: unknown; nextCalled: boolean; userId?: string }> {
  const middleware = createRequireAuth({ getSession, jwtSecret: SECRET, ...options });
  const { res, state } = createFakeResponse();
  let nextCalled = false;
  await middleware(req, res, () => {
    nextCalled = true;
  });
  return { status: state.status, body: state.body, nextCalled, userId: req.userId };
}

const futureSession = async (): Promise<{ expiresAt: Date }> => ({
  expiresAt: new Date(Date.now() + 60_000),
});

describe("extractBearerOrCookieToken", () => {
  it("prefers the session cookie over the Authorization header", () => {
    const req: AuthRequest = {
      cookies: { session: "cookie-token" },
      headers: { authorization: "Bearer header-token" },
    };
    expect(extractBearerOrCookieToken(req)).toBe("cookie-token");
  });

  it("falls back to Bearer token, then null", () => {
    expect(extractBearerOrCookieToken({ headers: { authorization: "Bearer header-token" } })).toBe(
      "header-token",
    );
    expect(extractBearerOrCookieToken({ headers: {} })).toBeNull();
  });

  it("reads the cookie under the name setSessionCookie sets on the same request, or the one given", () => {
    const both = { session: "plain-token", "__Host-session": "host-token" };
    // Over plain HTTP `__Host-session`, then `session`; over HTTPS only `__Host-session`.
    expect(extractBearerOrCookieToken({ cookies: both, headers: {} })).toBe("host-token");
    expect(
      extractBearerOrCookieToken({ cookies: { "__Host-session": "host-token" }, headers: {} }),
    ).toBe("host-token");
    expect(extractBearerOrCookieToken({ cookies: both, headers: {}, secure: true })).toBe(
      "host-token",
    );
    expect(
      extractBearerOrCookieToken({
        cookies: { session: "planted" },
        headers: { "x-forwarded-proto": "https" },
      }),
    ).toBeNull();
    expect(
      extractBearerOrCookieToken({ cookies: both, headers: {}, secure: true }, "session"),
    ).toBe("plain-token");
  });

  it('lets a Bearer header decide alone under "bearer-first", even when it holds no token', () => {
    const cookies = { session: "cookie-token" };
    const both: AuthRequest = { cookies, headers: { authorization: "Bearer header-token" } };
    expect(extractBearerOrCookieToken(both, undefined, "bearer-first")).toBe("header-token");
    expect(extractBearerOrCookieToken(both, undefined, "cookie-first")).toBe("cookie-token");
    // A Bearer header without a token (HTTP trims "Bearer " to "Bearer"), or with the
    // scheme in another case, is never replaced by the cookie: "" names no session.
    for (const authorization of ["Bearer", "Bearer ", "bearer header-token", "BEARER"]) {
      expect(
        extractBearerOrCookieToken(
          { cookies, headers: { authorization } },
          undefined,
          "bearer-first",
        ),
      ).toBe("");
    }
    // Without a Bearer header, the cookie, then nothing.
    expect(
      extractBearerOrCookieToken(
        { cookies, headers: { authorization: "Basic dXNlcjpwYXNz" } },
        undefined,
        "bearer-first",
      ),
    ).toBe("cookie-token");
    expect(extractBearerOrCookieToken({ cookies, headers: {} }, undefined, "bearer-first")).toBe(
      "cookie-token",
    );
    expect(extractBearerOrCookieToken({ headers: {} }, undefined, "bearer-first")).toBeNull();
    expect(() =>
      extractBearerOrCookieToken({ headers: {} }, undefined, "header-first" as never),
    ).toThrow(
      'extractBearerOrCookieToken: tokenPrecedence must be "cookie-first" or "bearer-first"',
    );
  });
});

describe("createRequireAuth", () => {
  it("rejects requests without a token", async () => {
    const result = await run({ headers: {} }, futureSession);
    expect(result.status).toBe(401);
    expect(result.nextCalled).toBe(false);
  });

  it("rejects invalid JWTs", async () => {
    const result = await run({ headers: { authorization: "Bearer not-a-jwt" } }, futureSession);
    expect(result.status).toBe(401);
  });

  it("rejects valid JWTs whose session is missing or expired", async () => {
    const jwt = await createJWT({ userId: "user-1" }, SECRET);

    const missing = await run({ headers: { authorization: `Bearer ${jwt}` } }, async () => null);
    expect(missing.status).toBe(401);

    const expired = await run({ headers: { authorization: `Bearer ${jwt}` } }, async () => ({
      expiresAt: new Date(Date.now() - 1000),
    }));
    expect(expired.status).toBe(401);
  });

  it("attaches userId and calls next on success", async () => {
    const jwt = await createJWT({ userId: "user-1" }, SECRET);
    const result = await run({ headers: { authorization: `Bearer ${jwt}` } }, futureSession);
    expect(result.nextCalled).toBe(true);
    expect(result.userId).toBe("user-1");
  });

  it("authenticates via the session cookie", async () => {
    const jwt = await createJWT({ userId: "user-2" }, SECRET);
    const result = await run({ cookies: { session: jwt }, headers: {} }, futureSession);
    expect(result.nextCalled).toBe(true);
    expect(result.userId).toBe("user-2");
  });

  it("authenticates as the bearer token's user beside another user's cookie under \"bearer-first\"", async () => {
    const ada = await createJWT({ userId: "ada" }, SECRET);
    const bob = await createJWT({ userId: "bob" }, SECRET);
    const bearerFirst = { tokenPrecedence: "bearer-first" } as const;
    const both = (authorization: string): AuthRequest => ({
      cookies: { session: ada },
      headers: { authorization },
    });
    const asBob = await run(both(`Bearer ${bob}`), futureSession, bearerFirst);
    expect(asBob).toMatchObject({ nextCalled: true, userId: "bob" });
    // The default stays the cookie's user.
    expect(await run(both(`Bearer ${bob}`), futureSession)).toMatchObject({ userId: "ada" });
    // Only the cookie: the cookie's user.
    expect(
      await run({ cookies: { session: ada }, headers: {} }, futureSession, bearerFirst),
    ).toMatchObject({ nextCalled: true, userId: "ada" });
  });

  it('refuses a bad, revoked or empty bearer token under "bearer-first", never taking the cookie for it', async () => {
    const ada = await createJWT({ userId: "ada" }, SECRET);
    const bob = await createJWT({ userId: "bob" }, SECRET);
    const forged = await createJWT({ userId: "bob" }, "another-secret");
    // Bob's session was revoked; Ada's is live.
    const sessions = async (token: string) => (token === bob ? null : futureSession());
    const both = (authorization: string): AuthRequest => ({
      cookies: { session: ada },
      headers: { authorization },
    });
    const bearerFirst = { tokenPrecedence: "bearer-first" } as const;
    const cases: [string, string][] = [
      ["Bearer not-a-jwt", "Invalid or expired token"],
      [`Bearer ${forged}`, "Invalid or expired token"],
      [`Bearer ${bob}`, "Session expired or revoked"],
      ["Bearer", "Missing or invalid authorization"],
      ["Bearer ", "Missing or invalid authorization"],
    ];
    for (const [authorization, error] of cases) {
      const result = await run(both(authorization), sessions, bearerFirst);
      expect(result).toMatchObject({ status: 401, body: { error }, nextCalled: false });
      expect(result.userId).toBeUndefined();
    }
  });

  it("refuses an unknown tokenPrecedence when it is made", () => {
    expect(() =>
      createRequireAuth({ getSession: futureSession, tokenPrecedence: "bearer" as never }),
    ).toThrow('createRequireAuth: tokenPrecedence must be "cookie-first" or "bearer-first"');
  });
});
