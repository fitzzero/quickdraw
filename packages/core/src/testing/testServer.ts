// `testServer`: an app that `defineApp` made, on the server that
// `createTestApp` starts. The app has said already what its services are, what
// somebody may do in them and what its server is like, so a test can't be
// about another one. It hands in its own database, and nothing here can reach
// the app's.

import { definedBy, grantsSourceOf, type App, type AppDatabase } from "../server/app/app";
import { resolveSignIn } from "../server/app/managedSignIn";
import type { AnyService } from "../server/service";
import { createTestApp, type TestApp, type TestAppOptions } from "./createTestApp";
import { quietLogger } from "./instrument";

/**
 * Options of {@link testServer}: the tests' database, and whatever of
 * `createTestApp`'s options a test wants otherwise than the app has it.
 */
export type TestServerOptions<S extends readonly AnyService[], D> = {
  /** What `testDatabase` gives (`./testing/prisma`): `db`, `prisma` and `close`. */
  readonly database: D;
} & Partial<Omit<TestAppOptions<S>, "services" | "db">>;

/**
 * Starts the server of an app for tests: `createTestApp` with the app's
 * services, with the grants its sign-in gives, with its `server` options, and
 * over `database`. A call that costs a development warning fails
 * (`strictWarnings`), unless a test says otherwise.
 *
 * It leaves out what a server has against its callers and its load: the
 * limits, the numbers in the log and the watch over a server that hangs. The
 * app's `routes` aren't there either: `app.build({ database })` has them, for
 * a test that asks over HTTP.
 *
 * @example
 * const server = await testServer(app, { database: testDatabase });
 * await server.as(ada).taskService.rename({ id, title });
 * await server.close();
 */
export async function testServer<S extends readonly AnyService[], D extends AppDatabase>(
  app: App<S, D>,
  { database, ...options }: TestServerOptions<S, D>,
): Promise<TestApp<S>> {
  const defined = definedBy(app, "testServer");
  const { definition } = defined;
  const signIn = resolveSignIn(defined, database, options.logger ?? quietLogger);
  const {
    http,
    rateLimit: _limit,
    callStats: _stats,
    stallWatchdog: _watchdog,
    ...server
  } = definition.server ?? {};
  return await createTestApp<S>({
    ...server,
    http: http !== false && { ...http, rateLimit: undefined },
    strictWarnings: true,
    ...options,
    auth: {
      loadServiceAccess: signIn.grants,
      serviceAccessSource: grantsSourceOf(signIn),
      ...options.auth,
    },
    services: definition.services,
    db: database.db,
    // The app's types are its own: nobody knows them any more in what it was made of
  } as unknown as TestAppOptions<S>);
}
