// Auth utilities for @fitzzero/quickdraw-core/server/auth

export { createJWT, verifyJWT, type JWTPayload } from "./jwt";
export {
  createOAuthURL,
  exchangeOAuthCode,
  type OAuthProvider,
  type OAuthConfig,
  type OAuthTokenResponse,
} from "./oauth";
export { discordProvider, getDiscordAvatarUrl, type DiscordUser } from "./discord";
export { fetchGitHubEmails, githubProvider, type GitHubEmail, type GitHubUser } from "./github";
export { googleProvider, type GoogleUser } from "./google";
export {
  createMockOAuthProvider,
  registerMockOAuthProvider,
  isMockOAuthEnabled,
  DEFAULT_MOCK_PATH_PREFIX,
  type MockOAuthUser,
  type MockOAuthProviderOptions,
  type MockOAuthRouter,
  type RegisterMockOAuthOptions,
} from "./mock";
export {
  validateRedirectOrigin,
  OAUTH_RETURN_ORIGIN_COOKIE,
  type ValidateOriginOptions,
} from "./validateOrigin";
export {
  setSessionCookie,
  clearSessionCookie,
  HOST_SESSION_COOKIE,
  SESSION_COOKIE,
  type CookieResponse,
  type CookieSettings,
  type SessionCookieOptions,
} from "./sessionCookie";
export {
  createRequireAuth,
  extractBearerOrCookieToken,
  type AuthRequest,
  type AuthResponse,
  type RequireAuthOptions,
  type TokenPrecedence,
} from "./restMiddleware";

// The auth routes kit (RFC 0003 section 12.6): sign-in routes for Google,
// Discord, GitHub, the development mock and guests, sessions in the app's
// store, and the `authenticate` that checks them on every handshake and HTTP
// call
export { createAuthRoutes } from "./routes/createAuthRoutes";
export type {
  AuthCookieOptions,
  AuthProvider,
  AuthProviderInfo,
  AuthRoutes,
  AuthRoutesOptions,
} from "./routes/types";
export { bearerAuth, type BearerAuthenticate, type BearerAuthOptions } from "./routes/bearerAuth";
export {
  cookieOriginAllowed,
  socketAuth,
  type CookieOriginRequest,
  type DevCredentials,
  type PrincipalLoader,
  type SessionAuthenticate,
  type SocketAuthOptions,
} from "./routes/socketAuth";
export {
  optionalSession,
  optionalSessionOf,
  requireSession,
  sessionOf,
  type RequestSession,
  type RequireSessionOptions,
  type SessionMiddleware,
  type SessionRequest,
} from "./routes/requireSession";
export {
  createMemorySessionStore,
  type AuthSession,
  type MemorySessionStore,
  type SessionMeta,
  type SessionStore,
} from "./routes/sessions";
export {
  discord,
  github,
  google,
  mock,
  type AuthProfile,
  type MockSignInOptions,
  type MockSignInProvider,
  type OAuthClientOptions,
  type OAuthSignInProvider,
  type OptionalClientOptions,
} from "./routes/providers";
export {
  guest,
  GUEST_MAX_BODY_BYTES,
  type GuestOptions,
  type GuestProvider,
  type GuestUser,
} from "./routes/guest";
export {
  DEFAULT_SESSION_TTL_MS,
  issueSession,
  liveSession,
  MIN_JWT_SECRET_LENGTH,
  type IssuedSession,
  type SessionKeys,
} from "./routes/tokens";
export { HOST_OAUTH_STATE_COOKIE, OAUTH_STATE_COOKIE, OAUTH_STATE_TTL_MS } from "./routes/state";

// People, their sessions and what they may do, in the tables of an app with
// Prisma: what `defineApp` does by itself, for a server that is put together
// by hand and for a sign-in of an app's own
export { deleteExpiredSessions, prismaSessions } from "./prismaSessions";
export { upsertOAuthUser, type UpsertOAuthUserOptions } from "./users";
export { withFreeName } from "./freeName";
export { createGrantsLoader, type GrantsLoaderOptions } from "./grants";
export { listDemoUsers, prismaDevCredentials } from "./devUsers";
export type { AccountTable, SessionTable, SignInDatabase, UserTable } from "./tables";
export { safeImageUrl } from "../../utils/safeImageUrl";
export type { AllowedOrigin } from "./routes/origins";
export type { AuthMiddleware, AuthRateLimits } from "./routes/limits";
export type { AuthRouteRequest, AuthRouteResponse } from "./routes/respond";
