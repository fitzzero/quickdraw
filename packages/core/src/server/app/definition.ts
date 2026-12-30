// What an app says of its server: `defineApp`'s argument. These are types
// alone, so nothing is loaded by it.

import type { Express } from "express";
import type { Logger } from "../../contract/logger";
import type { AllowedOrigin } from "../auth/routes/origins";
import type { ServerOnlyOptions } from "../createServer";
import type { PipelineOptions } from "../pipeline/settings";
import type { Service } from "../service";
import type { DbOf, PrincipalOf, QuickdrawTypes } from "../types";
import type { AppDatabase, DatabaseOf, Running } from "./app";
import type { SignIn } from "./signIn";

/** What an app may say of `createServer`'s options: all that `defineApp` doesn't fill in by itself. */
export type AppServerOptions<T extends QuickdrawTypes = QuickdrawTypes> = Omit<
  PipelineOptions & ServerOnlyOptions<PrincipalOf<T>>,
  "app" | "httpServer" | "auth" | "cors" | "logger" | "tracing" | "handleSignals"
>;

/**
 * A function of the database. It takes one that is written for more than a
 * test hands in, `({ prisma }: typeof database) => …`, as a method would.
 */
type OfDatabase<D, R> = { of(database: D): R }["of"];

/** What a server is. The rest comes with quickdraw. */
export interface AppDefinition<
  T extends QuickdrawTypes,
  S extends readonly Service<T>[],
  D extends AppDatabase<DbOf<T>>,
> {
  /** What this app is called: in its traces, and for agents. */
  readonly name: string;
  /** What `/api`, the traces and agents say that runs here. `BUILD_VERSION` counts before it. */
  readonly version?: string;
  /** What `openDatabase` gives. A test hands in another one. */
  readonly database: D;
  readonly services: S;
  /** How one signs in. A function of the database, so that a test signs people in with its own. */
  readonly signIn: SignIn<T> | OfDatabase<DatabaseOf<D>, SignIn<T>>;
  /**
   * Files with settings for a developer's own machine, the first one first.
   * What is set already stays, and a file that isn't there is no mistake.
   * When `DOTENV_CONFIG_PATH` is set, that's the only one.
   */
  readonly envFiles?: readonly URL[];
  /**
   * The app's own settings that can be wrong: a sentence for each, or `null`.
   * The server doesn't start with one.
   *
   * @example
   * problems: [(env) => (env.MAIL_FROM === undefined ? "MAIL_FROM is missing" : null)],
   */
  readonly problems?: readonly ((env: NodeJS.ProcessEnv) => string | null)[];
  /**
   * More web addresses that may ask, beside those of the settings
   * (`CLIENT_URL`, `EXTRA_ALLOWED_ORIGINS`): exact ones, or patterns from `^`
   * to `$`, such as those of a host's previews.
   */
  readonly allowedOrigins?: (env: NodeJS.ProcessEnv) => readonly AllowedOrigin[];
  /**
   * The app's own addresses, behind the sign-in's and before the answer for
   * errors. What it returns is waited for.
   *
   * @example
   * routes: (express, { keys }) => {
   *   express.post("/webhooks/payments", takePayment);
   *   express.use("/files", requireSession(keys), files);
   * },
   */
  readonly routes?: (express: Express, running: Running<S, DatabaseOf<D>>) => unknown;
  /**
   * Whatever else `createServer` takes, such as `peers: true`. Without a word
   * here, calls are counted by person and agents aren't counted
   * (`rateLimit`), calls over HTTP have a limit (`http.rateLimit`), the
   * methods' numbers are in the log once a minute (`callStats`), and so is a
   * server that hangs (`stallWatchdog`). Whatever one of these leaves out
   * stays as it is.
   */
  readonly server?: AppServerOptions<T>;
  /** Default: `createServerLogger()`. */
  readonly logger?: Logger;
}
