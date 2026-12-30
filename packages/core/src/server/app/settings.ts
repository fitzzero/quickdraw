// The settings a server reads from its environment, and why it must not start
// with them: a sentence for each one that is wrong. All of it was in the
// quickdraw template's `apps/api/src/auth/config.ts`, whose words and names it
// keeps.
//
// Each function reads its settings when it's called and never as this module
// is loaded: `start` reads the files with settings only after that.

import { isAccessLevel, type AccessLevel } from "../../contract/access";
import { meetsLevel } from "../access/levels";
import { developmentSignInsAllowed } from "../auth/devSignIns";
import type { AllowedOrigin } from "../auth/routes/origins";
import { MIN_JWT_SECRET_LENGTH } from "../auth/routes/tokens";

type Env = NodeJS.ProcessEnv;

/** `name`'s value, or `undefined` when it's unset or empty. */
function setting(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === "" ? undefined : value;
}

/**
 * `NODE_ENV` is `development` or `test`: the only places with the fallbacks
 * and the sign-ins that make a developer's life easy. Every other value,
 * unset and `staging` included, gets production's checks.
 */
export function isDevelopmentEnv(env: Env = process.env): boolean {
  return developmentSignInsAllowed(env);
}

const REQUIRED = ["DATABASE_URL", "JWT_SECRET", "CLIENT_URL", "API_URL", "ENCRYPTION_KEY"];

/**
 * Which of production's settings are missing, outside development and tests.
 * Without `ENCRYPTION_KEY`, the tokens of the sign-in providers would be
 * stored as they are.
 */
export function missingProblem(env: Env = process.env): string | null {
  const missing = REQUIRED.filter((name) => setting(env, name) === undefined);
  return isDevelopmentEnv(env) || missing.length === 0
    ? null
    : `Missing required environment variables: ${missing.join(", ")}`;
}

const DEV_JWT_SECRET = "development-secret-DO-NOT-USE-IN-PRODUCTION";

/**
 * Signs the sessions: `JWT_SECRET`, 32 characters or more. In development and
 * tests a fixed secret stands in; anywhere else it throws without one.
 */
export function jwtSecretFromEnv(env: Env = process.env): string {
  const secret = env.JWT_SECRET;
  if (secret !== undefined && secret !== "") {
    return secret;
  }
  if (!isDevelopmentEnv(env)) {
    throw new Error("JWT_SECRET environment variable is required outside development and test");
  }
  return DEV_JWT_SECRET;
}

/** Whether a set `JWT_SECRET` is too short: whoever guesses it can sign in as anybody. */
export function jwtSecretProblem({ JWT_SECRET: secret = "" }: Env = process.env): string | null {
  return secret === "" || secret.length >= MIN_JWT_SECRET_LENGTH
    ? null
    : `JWT_SECRET must have at least ${MIN_JWT_SECRET_LENGTH} characters (openssl rand -hex 32)`;
}

/** The sign-ins for development: a socket that names its user, and the demo accounts. */
const DEV_AUTH_FLAGS = ["ENABLE_DEV_CREDENTIALS", "ENABLE_MOCK_OAUTH"];

/**
 * A sentence for each development sign-in that is on outside development and
 * tests. quickdraw wouldn't serve it there, so whoever set it made a mistake,
 * and hears of it sooner when the server doesn't start.
 */
export function devAuthFlagProblems(env: Env = process.env): string[] {
  return DEV_AUTH_FLAGS.filter((name) => env[name] === "true" && !isDevelopmentEnv(env)).map(
    (name) =>
      env.NODE_ENV === "production"
        ? `${name}=true is not allowed in production`
        : `${name}=true needs NODE_ENV=development (NODE_ENV is ${env.NODE_ENV ?? "unset"})`,
  );
}

/**
 * What everybody who signs in may do, from `SERVICE_DEFAULT_ACCESS`
 * (`"userService:Read,chatService:Read"`): an app's `grants` put somebody's
 * own over it. An entry without a level there is passes for none.
 */
export function defaultServiceAccess(env: Env = process.env): Record<string, AccessLevel> {
  const defaults: Record<string, AccessLevel> = {};
  for (const entry of (env.SERVICE_DEFAULT_ACCESS ?? "").split(",")) {
    const [service, level] = entry.trim().split(":");
    if (service !== undefined && service !== "" && isAccessLevel(level)) {
      defaults[service] = level;
    }
  }
  return defaults;
}

/**
 * Whether `SERVICE_DEFAULT_ACCESS` gives everybody more than Read, outside
 * development and tests. Whoever needs more gets it by name.
 */
export function defaultAccessProblem(env: Env = process.env): string | null {
  const tooHigh = Object.entries(defaultServiceAccess(env))
    .filter(([, level]) => meetsLevel(level, "Moderate"))
    .map((entry) => entry.join(":"));
  return isDevelopmentEnv(env) || tooHigh.length === 0
    ? null
    : `SERVICE_DEFAULT_ACCESS gives every signed-in user ${tooHigh.join(", ")}: outside ` +
        `development and test the highest default is Read`;
}

/**
 * Whether a set `ENCRYPTION_KEY` can't be one: 32 bytes as 64 hexadecimal
 * signs. With another one, every sign-in would fail at its first token.
 */
export function encryptionKeyProblem(key: string | undefined): string | null {
  return key === undefined || key === "" || /^[0-9a-f]{64}$/i.test(key)
    ? null
    : "ENCRYPTION_KEY must be 64 hex characters (32 bytes: openssl rand -hex 32)";
}

/** The web app's address: where sign-ins return to, and the first page that may ask. */
function clientUrl(env: Env): string {
  return setting(env, "CLIENT_URL") ?? "http://localhost:3000";
}

/** The web app's other addresses, with commas between them. */
function extraAllowedOrigins(env: Env): string[] {
  return (env.EXTRA_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin !== "");
}

/** `value` as the address of something on the web, or `null` when it's none. */
function webAddress(value: string): URL | null {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url !== null && /^https?:$/.test(url.protocol) ? url : null;
}

/** A sentence for each address among the settings that is none. */
export function addressProblems(env: Env = process.env): string[] {
  const api = setting(env, "API_URL");
  return [
    ["CLIENT_URL must be", clientUrl(env)],
    ...extraAllowedOrigins(env).map((origin) => ["EXTRA_ALLOWED_ORIGINS must list", origin]),
    ...(api === undefined ? [] : [["API_URL must be", api]]),
  ]
    .filter(([, value = ""]) => webAddress(value) === null)
    .map(
      ([what, value]) => `${what} a web address such as https://app.example.com, not "${value}"`,
    );
}

/** What runs here: `BUILD_VERSION`, which a deploy sets to its commit, else what the app says of itself. */
export function versionFromEnv(
  said: string | undefined,
  env: Env = process.env,
): string | undefined {
  return setting(env, "BUILD_VERSION") ?? said;
}

/** The port a server listens on: `BACKEND_PORT`, else `PORT`, else 4000. */
export function portFromEnv(env: Env = process.env): number {
  return Number(setting(env, "BACKEND_PORT") ?? setting(env, "PORT") ?? 4000);
}

/** Whether the port is no number that a port can have. */
export function portProblem(env: Env = process.env): string | null {
  const name = setting(env, "BACKEND_PORT") === undefined ? "PORT" : "BACKEND_PORT";
  const port = portFromEnv(env);
  return Number.isInteger(port) && port >= 0 && port <= 65_535
    ? null
    : `${name} must be a number from 0 to 65535, not "${setting(env, name)}"`;
}

/** Where the server is on this machine. */
export function localApiUrl(env: Env = process.env): string {
  return `http://localhost:${portFromEnv(env)}`;
}

/** This machine's names for itself: localhost, `*.localhost`, 127.x.x.x and [::1]. */
const LOOPBACK_HOST = /^(?:localhost|(?:[a-z0-9-]+\.)+localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;

/**
 * Whether `API_URL` is missing although a web app is on another machine:
 * `CLIENT_URL`, or an entry of `EXTRA_ALLOWED_ORIGINS`, isn't localhost. The
 * way back from Google and the others would then lead to
 * `http://localhost:<port>`, which no visitor's browser can reach. That's so
 * under every `NODE_ENV`.
 */
export function apiUrlProblem(env: Env = process.env): string | null {
  if (setting(env, "API_URL") !== undefined) {
    return null;
  }
  const remote = [
    { what: "CLIENT_URL is", url: webAddress(clientUrl(env)) },
    ...extraAllowedOrigins(env).map((origin) => ({
      what: "EXTRA_ALLOWED_ORIGINS lists",
      url: webAddress(origin),
    })),
  ].find(({ url }) => url !== null && !LOOPBACK_HOST.test(url.hostname));
  return remote === undefined
    ? null
    : `API_URL is required: ${remote.what} ${remote.url?.origin}, not this machine, so sign-in ` +
        `redirects would point at ${localApiUrl(env)}. Set API_URL to the API's public URL`;
}

/**
 * The server's public address: `API_URL`, else `http://localhost:<port>`.
 * Google and the others send people back to `{apiUrl}/auth/{provider}/callback`.
 * It throws, and doesn't fall back, for a web app on another machine
 * ({@link apiUrlProblem}).
 */
export function apiUrl(env: Env = process.env): string {
  const problem = apiUrlProblem(env);
  if (problem !== null) {
    throw new Error(problem);
  }
  return setting(env, "API_URL") ?? localApiUrl(env);
}

/** Any port of localhost, in development and tests. */
const LOCALHOST_ORIGIN = /^http:\/\/localhost:\d+$/;

/**
 * The pages that may ask: `CLIENT_URL` first, where a sign-in returns that
 * says nothing else, then `EXTRA_ALLOWED_ORIGINS`, and any port of localhost
 * in development and tests only. The same list says where a sign-in may
 * return, whose pages may use the session's cookie, and who gets an answer
 * from another address (CORS).
 */
export function allowedOriginsFromEnv(env: Env = process.env): AllowedOrigin[] {
  return [
    ...[clientUrl(env), ...extraAllowedOrigins(env)].map((origin) => new URL(origin).origin),
    ...(isDevelopmentEnv(env) ? [LOCALHOST_ORIGIN] : []),
  ];
}

/** Express's `trust proxy`: how many proxies in front to believe, or none. */
export type TrustProxy = number | false;

/** Where {@link trustProxyFromEnv} has it from. */
export type TrustProxySource = "TRUST_PROXY" | "production" | "API_URL" | "default";

/**
 * How many proxies stand in front, which decides whose address the limits
 * count (`X-Forwarded-For`) and whether a request came over https
 * (`X-Forwarded-Proto`):
 *
 * - `TRUST_PROXY`, a number, or `false` for none. Never `true`, which believes
 *   everybody: then anybody can name an address of their own and walk past
 *   every limit. A number above the proxies that are there does the same;
 * - else 1 in production;
 * - else 1 when `API_URL` is an https address, behind whatever ends its TLS;
 * - else none, as on a developer's machine, where nothing sets those headers.
 *
 * `problem` says what is wrong with any other `TRUST_PROXY`.
 */
export function trustProxyFromEnv(
  env: Env = process.env,
):
  | { readonly value: TrustProxy; readonly source: TrustProxySource }
  | { readonly problem: string } {
  const set = setting(env, "TRUST_PROXY");
  if (set !== undefined) {
    if (/^\d+$/.test(set)) {
      return { value: Number(set), source: "TRUST_PROXY" };
    }
    return set.toLowerCase() === "false"
      ? { value: false, source: "TRUST_PROXY" }
      : {
          problem: `TRUST_PROXY must be a number of proxy hops (1 behind one proxy, 0 or false for none), not "${set}"`,
        };
  }
  if (env.NODE_ENV === "production") {
    return { value: 1, source: "production" };
  }
  const api = setting(env, "API_URL");
  return api !== undefined && webAddress(api)?.protocol === "https:"
    ? { value: 1, source: "API_URL" }
    : { value: false, source: "default" };
}

/**
 * Everything that is wrong with the settings of a server and its sign-in, a
 * sentence for each. Those for traces, the database and the app's own come
 * on top.
 */
export function settingsProblems(env: Env = process.env): string[] {
  const trustProxy = trustProxyFromEnv(env);
  return [
    missingProblem(env),
    jwtSecretProblem(env),
    ...devAuthFlagProblems(env),
    defaultAccessProblem(env),
    encryptionKeyProblem(env.ENCRYPTION_KEY),
    ...addressProblems(env),
    // Elsewhere it's among the missing ones already
    isDevelopmentEnv(env) ? apiUrlProblem(env) : null,
    "problem" in trustProxy ? trustProxy.problem : null,
    portProblem(env),
  ].filter((problem) => problem !== null);
}
