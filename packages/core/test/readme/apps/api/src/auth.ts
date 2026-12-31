// What a server that is put together by hand needs of its sign-in, for the
// README's examples of `createServer` and of the MCP registry.

import { bearerAuth, prismaSessions } from "@fitzzero/quickdraw-core/server/auth";
import { prisma } from "@project/db";
import type { AppPrincipal } from "./quickdraw";

/** Signs the session JWTs: one secret for the auth routes and `socketAuth`, 32 characters or more. */
export const jwtSecret = process.env.JWT_SECRET ?? "";

/** The sessions the auth routes issue, in the table `Session`. */
export const sessions = prismaSessions(prisma);

/**
 * The agent a bearer token signs in, or `null` for no token: checked against
 * the session store on every call, so a signed-out or revoked session stops
 * at once. An agent, so methods with `kinds: ["user"]` refuse it. Never
 * `verifyJWT` alone, which checks no session.
 */
export const verifySession = bearerAuth({
  sessions,
  jwtSecret,
  loadPrincipal: (userId): AppPrincipal => ({ userId, kind: "agent" }),
});
