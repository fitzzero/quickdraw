// An app's server, all of it but the process: Express, the sign-in, the
// services and the app's own routes, in the order in which they have to
// stand. `start` puts a port, a log line and an end around it, and a test
// takes it as it is. So nothing here may touch the process: no listener, no
// file, no port, no end.

import { errorText, type Logger } from "../../contract/logger";
import { originAllowlist } from "../auth/routes/origins";
import { createCallLimiter } from "../express/rateLimit";
import type { ServerTracing } from "../observability/tracing";
import type { AnyDefined, AppDatabase, BuiltApp } from "./app";
import type { AppServerOptions } from "./definition";
import { createExpress, errorHandler, type IsAllowed } from "./express";
import { Refusal } from "./problems";
import {
  addressProblems,
  allowedOriginsFromEnv,
  trustProxyFromEnv,
  versionFromEnv,
} from "./settings";
import { openSignIn, signInProblems, type SignIn } from "./signIn";

/** What a server is built of, beside its definition. */
export interface AppParts {
  readonly database: AppDatabase;
  /** How one signs in to it, over that database. */
  readonly signIn: SignIn;
  readonly logger: Logger;
  readonly tracing?: ServerTracing | undefined;
}

/** One budget for a person on all their pages, and none for an agent. */
function rateLimitOf(given: AppServerOptions["rateLimit"]): AppServerOptions["rateLimit"] {
  return (
    given !== false && {
      ...given,
      keyBy: given?.keyBy ?? (given?.keyGenerator === undefined ? "principal" : undefined),
      exemptKinds: given?.exemptKinds ?? ["agent"],
    }
  );
}

/**
 * `createServer`'s options: what the app says, and for whatever it leaves out
 * what suits most.
 */
function serverOptionsOf(given: AppServerOptions = {}): AppServerOptions {
  const { http, callStats } = given;
  const stats = typeof callStats === "object" ? callStats : {};
  return {
    ...given,
    rateLimit: rateLimitOf(given.rateLimit),
    // The sockets' limit doesn't see a call over HTTP
    http: http !== false && { ...http, rateLimit: http?.rateLimit ?? createCallLimiter() },
    // For `quickdraw-stats`. A method beyond `top` has no line of its own
    callStats: callStats !== false && { ...stats, top: stats.top ?? 200 },
    stallWatchdog: given.stallWatchdog ?? true,
  };
}

/** How many proxies to believe. Throws with everything that is wrong with the settings a server is built by. */
function trustProxyOf(signIn: SignIn, logger: Logger): number | false {
  const trustProxy = trustProxyFromEnv();
  const wrong = [
    ...addressProblems(),
    ...signInProblems(signIn),
    ...("problem" in trustProxy ? [trustProxy.problem] : []),
  ];
  if ("problem" in trustProxy || wrong.length > 0) {
    throw new Refusal(wrong);
  }
  if (trustProxy.source === "API_URL") {
    logger.info(
      "TRUST_PROXY is not set: trusting 1 proxy, since API_URL is https (set TRUST_PROXY to change it)",
    );
  }
  return trustProxy.value;
}

/** Builds an app's server over `parts`, and resolves once its services have started. */
export async function buildApp(
  { qd, definition }: AnyDefined,
  { database, signIn, logger, tracing }: AppParts,
): Promise<BuiltApp> {
  const trustProxy = trustProxyOf(signIn, logger);
  const allowedOrigins = Object.freeze([
    ...allowedOriginsFromEnv(),
    ...(definition.allowedOrigins?.(process.env) ?? []),
  ]);
  const origins = originAllowlist(allowedOrigins, "defineApp");
  const isAllowed: IsAllowed = (origin) => origin === undefined || origins.allowed(origin) !== null;
  const auth = openSignIn(signIn, {
    allowedOrigins,
    logger,
    // Whoever signs out has pages open still. Nobody does before the server is there
    onRevoke: (userId, sessionId) =>
      server.access.disconnectUser(userId, sessionId === null ? {} : { sessionId }),
  });
  const options = serverOptionsOf(definition.server);

  const express = createExpress({
    trustProxy,
    isAllowed,
    version: versionFromEnv(definition.version) ?? "0.0.0",
    // Express reads the body of a call over HTTP before the server does
    maxBodyBytes: options.http === false ? undefined : options.http?.maxBodyBytes,
  });
  express.use(auth.routes);
  const server = qd.createServer({
    ...options,
    app: express,
    services: definition.services,
    db: database.db,
    logger,
    auth: auth.server,
    cors: {
      origin: (origin, answer) => {
        answer(null, isAllowed(origin));
      },
      credentials: true,
    },
    ...(tracing !== undefined && { tracing }),
  });
  const running = { server, keys: auth.keys, allowedOrigins, database };
  try {
    await definition.routes?.(express, running);
    express.use(errorHandler(logger));
    await server.ready.catch((error: unknown) => {
      // It names the service, and the log has its stack already
      throw new Refusal([errorText(error)], { cause: error });
    });
  } catch (error) {
    // What went wrong is the answer, whatever the end of a server says that never listened
    await server.close().catch(() => undefined);
    throw error;
  }
  return Object.freeze({ ...running, close: () => server.close() });
}
