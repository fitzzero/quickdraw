// `defineApp`: one file says what a server is, namely its name, its database,
// its services and how one signs in. What every app wrote by hand for that
// comes with quickdraw: what to refuse at the start, which pages may ask, how
// many proxies stand in front, what goes into the log, and how to stop.
//
// `createServer` stays as it is: it never listens and never ends the process.
// This stands above it, for whoever wants no more than the usual server.

import { guardLogger } from "../observability/guardLogger";
import type { Quickdraw } from "../init";
import type { Service } from "../service";
import type { DbOf, QuickdrawTypes } from "../types";
import {
  remember,
  signInOver,
  type AnyDefined,
  type App,
  type AppDatabase,
  type BuildOptions,
  type DatabaseOf,
  NO_LIMITS,
} from "./app";
import { buildApp } from "./build";
import type { AppDefinition } from "./definition";
import { createServerLogger } from "./logger";
import { startApp } from "./start";

/**
 * Says what a server is. `start()` runs it, `startMcp` serves it to an agent,
 * and `testServer` (`./testing`) or `build` runs it in a test.
 *
 * Nothing happens here yet, and no setting is read, so any file may import the
 * app.
 *
 * @example
 * // app.ts
 * import * as database from "@project/db";
 *
 * export const app = defineApp(qd, {
 *   name: "acme-books",
 *   database,
 *   services,
 *   signIn,
 *   routes: (express) => express.post("/webhooks/payments", takePayment),
 * });
 *
 * // index.ts
 * await app.start();
 */
export function defineApp<
  T extends QuickdrawTypes,
  const S extends readonly Service<T>[],
  D extends AppDatabase<DbOf<T>>,
>(qd: Quickdraw<T>, definition: AppDefinition<T, S, D>): App<S, DatabaseOf<D>> {
  // From here on nobody asks for the app's types. The ones it gives back are its own
  const defined = { qd, definition } as unknown as AnyDefined;
  const app = Object.freeze({
    start: () => startApp(defined),
    build: ({
      database,
      logger,
      [NO_LIMITS]: hasNoLimits = false,
    }: BuildOptions<AppDatabase> & { readonly [NO_LIMITS]?: boolean }) =>
      buildApp(defined, {
        database,
        hasNoLimits,
        signIn: signInOver(defined.definition, database),
        logger: guardLogger(logger ?? definition.logger ?? createServerLogger()),
      }),
  });
  remember(app, defined);
  return app as unknown as App<S, DatabaseOf<D>>;
}
