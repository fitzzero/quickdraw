// An app's server, all of it but the process: Express, the sign-in, the
// services and the app's own routes, in the order in which they have to
// stand. `start` puts a port, a log line and an end around it, and a test
// takes it as it is. So nothing here may touch the process: no listener, no
// file, no port, no end.

import { errorText, type Logger } from "../../contract/logger";
import { originAllowlist } from "../auth/routes/origins";
import type { AnyDefined, AppDatabase, BuiltApp } from "./app";
import { createExpress, errorHandler, type IsAllowed } from "./express";
import { resolveSignIn } from "./managedSignIn";
import { Refusal } from "./problems";
import { mountPush, pushProblems } from "./push";
import { serverOptionsOf, type ServerTracing } from "./serverOptions";
import {
  addressProblems,
  allowedOriginsFromEnv,
  trustProxyFromEnv,
  versionFromEnv,
} from "./settings";
import { openSignIn, signInProblems, type GivenSignIn } from "./signIn";

/** What a server is built of, beside its definition. */
export interface AppParts {
  readonly database: AppDatabase;
  /** What the app says of its sign-in, over that database. */
  readonly signIn: GivenSignIn;
  readonly logger: Logger;
  readonly tracing?: ServerTracing | undefined;
  /** Nobody is counted: see `NO_LIMITS`. */
  readonly hasNoLimits?: boolean;
}

/** How many proxies to believe. Throws with everything that is wrong with the settings a server is built by. */
function trustProxyOf(
  { services }: AnyDefined["definition"],
  signIn: GivenSignIn,
  logger: Logger,
): number | false {
  const trustProxy = trustProxyFromEnv();
  const wrong = [
    ...addressProblems(),
    ...signInProblems(signIn),
    ...pushProblems(services),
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
  defined: AnyDefined,
  { database, signIn: given, logger, tracing, hasNoLimits = false }: AppParts,
): Promise<BuiltApp> {
  const { qd, definition } = defined;
  const trustProxy = trustProxyOf(definition, given, logger);
  const signIn = resolveSignIn(defined, database, logger, given);
  const allowedOrigins = Object.freeze([
    ...allowedOriginsFromEnv(),
    ...(definition.allowedOrigins?.(process.env) ?? []),
  ]);
  const origins = originAllowlist(allowedOrigins, "defineApp");
  const isAllowed: IsAllowed = (origin) => origin === undefined || origins.allowed(origin) !== null;
  const auth = openSignIn(signIn, {
    allowedOrigins,
    logger,
    ...(hasNoLimits && { rateLimit: false }),
    // Whoever signs out has pages open still. Nobody does before the server is there
    onRevoke: async (userId, sessionId) => {
      try {
        await server.access.disconnectUser(userId, sessionId === null ? {} : { sessionId });
      } finally {
        await signIn.onRevoke?.(userId, sessionId);
      }
    },
  });
  const options = serverOptionsOf(definition.server, hasNoLimits);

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
  const { keys } = auth;
  const { loadPrincipal } = signIn;
  const running = { server, keys, allowedOrigins, database };
  const worker = { server, keys, loadPrincipal, allowedOrigins, logger };
  try {
    mountPush(express, definition.services, {
      ...worker,
      ...(hasNoLimits && { rateLimit: false }),
    });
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
