// An app as `defineApp` gives it back, and where its definition is kept.
// `testServer` (./testing) reads it from here, so this module loads neither
// Express nor anything else.

import type { Logger } from "../../contract/logger";
import type { AllowedOrigin } from "../auth/routes/origins";
import type { SessionKeys } from "../auth/routes/tokens";
import type { QuickdrawServer } from "../createServer";
import type { Quickdraw } from "../init";
import type { AnyService, Service } from "../service";
import type { DbOf, QuickdrawTypes } from "../types";
import type { AppDefinition } from "./definition";
import type { GivenSignIn, SignIn } from "./signIn";

/** An app's database, as far as its server has to know it: what `openDatabase` gives. */
export interface AppDatabase<Db = unknown> {
  /** What the services get. */
  readonly db: Db;
  /** Ends its connections. */
  close(): Promise<void>;
  /** Why a server must not start with these settings, as a sentence, or `null`. */
  problem?(env?: NodeJS.ProcessEnv): string | null;
}

/**
 * What a test has to hand in for `D`. With Prisma that's `db`, `prisma` and
 * `close`: an app writes `import * as database from "@project/db"`, and that
 * module has every name of the generated client too, which no test database
 * has. Any other database is wanted as it is.
 */
export type DatabaseOf<D extends AppDatabase> = D extends { readonly prisma: unknown }
  ? Pick<D, "db" | "prisma" | "close">
  : D;

/** A running app's parts, for what only this app has. */
export interface Running<S extends readonly AnyService[] = readonly AnyService[], D = unknown> {
  readonly server: QuickdrawServer<S>;
  /** Where sessions are, and their secret: for `requireSession` in a route of the app's own. */
  readonly keys: SessionKeys;
  /** The pages that may ask: those of the settings, then the app's own. */
  readonly allowedOrigins: readonly AllowedOrigin[];
  readonly database: D;
}

/** What `build` gives: the parts, and their end. */
export interface BuiltApp<
  S extends readonly AnyService[] = readonly AnyService[],
  D = unknown,
> extends Running<S, D> {
  /** Ends the server and its services. The database belongs to whoever handed it in. */
  close(): Promise<void>;
}

/** Options of an app's `build`. */
export interface BuildOptions<D> {
  readonly database: D;
  /** Default: the app's own. */
  readonly logger?: Logger;
}

/**
 * An option of `build` that only the browser tests' server sets, so it's in no
 * type: `true` leaves out every limit that quickdraw counts its callers by. All
 * of them come from one address there, and one server answers many tests.
 */
export const NO_LIMITS: unique symbol = Symbol("quickdraw.noLimits");

/** An app that `defineApp` made: `start` runs it, and `build` is for tests. */
export interface App<S extends readonly AnyService[] = readonly AnyService[], D = unknown> {
  /**
   * Starts it in this process, and resolves once its port is open. It ends the
   * process with 1 when a setting is wrong or a service can't start, and with
   * 0 when it's told to stop (`SIGTERM`, `SIGINT`).
   */
  start(): Promise<void>;
  /**
   * All of it but the process: it reads no file, takes no port, hears no
   * signal and ends nothing. For tests, which listen by themselves
   * (`server.httpServer.listen(0)`).
   *
   * It reads the settings of this process, as all of the sign-in below it does
   * (`CLIENT_URL`, `JWT_SECRET`, `COOKIE_DOMAIN`, `ENABLE_MOCK_OAUTH`).
   */
  build(options: BuildOptions<D>): Promise<BuiltApp<S, D>>;
}

/** What `defineApp` was given. */
export interface Defined<
  T extends QuickdrawTypes,
  S extends readonly Service<T>[],
  D extends AppDatabase<DbOf<T>>,
> {
  readonly qd: Quickdraw<T>;
  readonly definition: AppDefinition<T, S, D>;
}

/** The same of an app whose types nobody knows any more. */
export type AnyDefined = Defined<QuickdrawTypes, readonly AnyService[], AppDatabase>;

/** What an app says of its sign-in, over `database`. `resolveSignIn` has what it leaves out. */
export function signInOver(
  { signIn }: Pick<AnyDefined["definition"], "signIn">,
  database: AppDatabase,
): GivenSignIn {
  return typeof signIn === "function" ? signIn(database) : signIn;
}

/** Where an app's grants are stored: `createServer`'s `auth.serviceAccessSource`. */
export function grantsSourceOf({ grantsIn }: Pick<SignIn, "grantsIn">): {
  readonly model: string;
  readonly column: string;
} {
  return grantsIn ?? { model: "user", column: "serviceAccess" };
}

const DEFINED = new WeakMap<object, AnyDefined>();

/** Keeps what `app` was made of. */
export function remember(app: object, defined: object): void {
  DEFINED.set(app, defined as AnyDefined);
}

/** What `app` was made of. Throws a `TypeError` naming `owner` for anything that `defineApp` didn't make. */
export function definedBy(app: unknown, owner: string): AnyDefined {
  const defined = typeof app === "object" && app !== null ? DEFINED.get(app) : undefined;
  if (defined === undefined) {
    throw new TypeError(`${owner}: it takes an app that defineApp made`);
  }
  return defined;
}
