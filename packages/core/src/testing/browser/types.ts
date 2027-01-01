// What the browser tests of an app are typed by: its services, its database
// and what its `seed` gives. Types only, so that whoever needs one of them
// loads no Playwright.

import type {
  Page,
  PlaywrightTestArgs,
  PlaywrightTestConfig,
  PlaywrightTestOptions,
  PlaywrightWorkerArgs,
  PlaywrightWorkerOptions,
  TestType,
} from "playwright/test";
import type { AnyContract } from "../../contract/defineContract";
import type { MethodName } from "../../contract/infer";
import type { App, Running } from "../../server/app/app";
import type { Caller } from "../../server/caller";
import type { ContractOfServices, PrincipalOfServices } from "../../server/dispatcher";
import type { AnyService } from "../../server/service";
import type { MaybePromise } from "../../server/types";
import type { BrowserServer } from "./server";

/** An app that `defineApp` made, whatever it is of. */
export interface AnyBrowserApp {
  start(): Promise<void>;
  build(options: never): Promise<unknown>;
}

/** The services of an app: `typeof app`. */
export type ServicesOf<A> =
  A extends App<infer S extends readonly AnyService[], infer _D> ? S : readonly AnyService[];

/** The database that an app's tests hand in: `db`, and with Prisma `prisma`. */
export type DatabaseOfApp<A> =
  A extends App<infer _S extends readonly AnyService[], infer D> ? D : unknown;

/** What a `seed` gives, or the type itself when it's no function. */
export type SeededOf<Seed> = Seed extends (...args: never[]) => infer R ? Awaited<R> : Seed;

/** A database as the browser tests use it. What `testDatabase` gives (`./testing/prisma`) is one. */
export interface BrowserDatabase {
  /** What the services get. */
  readonly db: unknown;
  /** The untracked client, where people are looked for and made. Without it a name is an id. */
  readonly prisma?: unknown;
  /** Once for each run, before its first worker. */
  readonly setup?: () => Promise<void>;
  /** Once for each worker. */
  open?(): Promise<void>;
  /** Before each test. */
  reset?(): Promise<void>;
  close(): Promise<void>;
}

type Row = string | { readonly id: string };

type NamesIn<T> = T extends object
  ? {
      [K in keyof T & string]: T[K] extends Row ? (K extends `${infer Name}Id` ? Name : K) : never;
    }[keyof T & string]
  : never;

/** Whom a `seed` has made, for an editor to offer. Any other name is somebody new. */
export type PersonNameOf<Seeded> =
  | NamesIn<Seeded>
  | (Seeded extends { readonly people: infer People } ? NamesIn<People> : never)
  | (string & Record<never, never>);

/** Somebody: a name, or an id. */
export type Person<Seeded = unknown> = PersonNameOf<Seeded> | { readonly id: string };

/** Who a call is from: somebody, or a principal as the app has them. */
export type BrowserPerson<S extends readonly AnyService[], Seeded = unknown> =
  | Person<Seeded>
  | PrincipalOfServices<S>;

/** The app's principals. */
export type PrincipalIn<S extends readonly AnyService[]> = PrincipalOfServices<S>;

/** The app's services, as somebody calls them without a page. */
export type CallerOf<S extends readonly AnyService[]> = Caller<ContractOfServices<S>>;

type CallNameIn<C extends AnyContract> = C extends AnyContract
  ? MethodName<C> | `${C["name"]}.${MethodName<C>}`
  : never;

/** A method by its name, `"rename"`, or by its service's too, `"taskService.rename"`. */
export type CallName<S extends readonly AnyService[]> = CallNameIn<ContractOfServices<S>>;

/** Whether a page gets what was refused by itself afterwards, or only once somebody asks for it. */
export type Comes = "by itself" | "when asked";

/** Settings of the server, over those that `browserTests` gives it. `undefined` takes one away. */
export type BrowserEnv = Readonly<Record<string, string | undefined>>;

/** What runs beside an app's server: a game's world, for example. */
export interface BrowserServerHooks<
  S extends readonly AnyService[] = readonly AnyService[],
  D = unknown,
> {
  /** Each time the server was built, before it listens. */
  onStart?(running: Running<S, D>): MaybePromise<unknown>;
  /** Each time before it goes away. */
  onStop?(running: Running<S, D>): MaybePromise<unknown>;
}

/** Options of `BrowserServer.open`. */
export interface BrowserServerOptions<
  S extends readonly AnyService[],
  D,
  Seeded,
> extends BrowserServerHooks<S, D> {
  /** What `defineApp` made. */
  readonly app: App<S, D>;
  /** What `testDatabase` made. The server opens it, empties it before each test, and closes it. */
  readonly database: D & BrowserDatabase;
  /** The rows that every test starts with. */
  seed?(prisma: unknown, database: unknown): MaybePromise<Seeded>;
  /** Default: a free one. */
  readonly port?: number;
  /** The address that pages have of it. Default: `http://localhost:4000`. */
  readonly apiUrl?: string;
  /** Settings over those of a test. */
  readonly env?: BrowserEnv;
}

/** What a page that `open` opens may do. */
export interface OpenPageOptions {
  /** Words of an error that the page has to log. Without it, every one fails the test. */
  readonly expectError?: string;
}

/**
 * Opens a page in a browser window of its own. Without a `path` the page is empty, and
 * signed in and heard already: a test prepares it, or its window (`page.context()`), and
 * then calls `page.goto`.
 */
export type OpenPage<Seeded = unknown> = (
  who: Person<Seeded> | null,
  path?: string,
  options?: string | OpenPageOptions,
) => Promise<Page>;

/** What every test gets from `test`. */
export interface BrowserTestFixtures<Seeded> {
  /** What `seed` gave. Every test starts with these rows alone. */
  seeded: Seeded;
  /**
   * Opens a page of the app in a browser window of its own, for somebody who
   * is signed in, or for a visitor (`null`). A page that logs an error fails
   * its test, and so does one that its own policy refuses something, unless
   * that has to happen: the third argument has words of it. Without a path
   * the page has loaded nothing yet, for a test that prepares it before its
   * own `page.goto`.
   */
  open: OpenPage<Seeded>;
}

/** What every worker has. */
export interface BrowserWorkerFixtures<A, Seeded> {
  /** The app's server, over a database of this worker's own, in the test's process. */
  server: BrowserServer<ServicesOf<A>, DatabaseOfApp<A>, Seeded>;
}

/** `test`, for the app `A` and what its `seed` gives. */
export type BrowserTest<A, Seeded> = TestType<
  PlaywrightTestArgs & PlaywrightTestOptions & BrowserTestFixtures<Seeded>,
  PlaywrightWorkerArgs & PlaywrightWorkerOptions & BrowserWorkerFixtures<A, Seeded>
>;

/** A size of window that every test runs in. */
export interface BrowserScreen {
  readonly name: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly isMobile?: boolean;
  readonly hasTouch?: boolean;
}

/** How the web app starts. */
export interface BrowserWebOptions {
  /** The command: `"quickdraw-ui start"`, `"next start"`. It finds what the web app has installed. */
  readonly command: string;
  /** Where it runs. Default: `../web` beside a folder that holds nothing but the tests, else the config's folder. */
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  /** A port of its own. Default: `PORT=0`, a free one, read from what the command prints. */
  readonly port?: number;
  /** Where the command prints its port, as the group `qd_web_port`. Default: behind `localhost:` or `127.0.0.1:`. */
  readonly stdout?: RegExp;
  /** Takes a server that is on `port` already. */
  readonly reuseExistingServer?: boolean;
  /** How long it may take to start, in milliseconds. Default: Playwright's, a minute. */
  readonly timeout?: number;
}

/** A `seed`. As a method, so that an app's may take its own client. */
interface Seeds {
  seed(prisma: unknown, database: unknown): unknown;
}

/** Options of {@link browserTests}: the app, its web server, and whatever of Playwright's a test run wants otherwise. */
export interface BrowserTestsOptions extends Omit<
  PlaywrightTestConfig<object, object>,
  "webServer"
> {
  /** The file that exports `app`, which `defineApp` made: `"../api/src/app.ts"`. */
  readonly app: string;
  /** The command that starts the built web app, or more about it. */
  readonly web: string | BrowserWebOptions;
  /**
   * The module that exports `database`, which `testDatabase` made: a file, or
   * a package's export. Default: `packages/db/src/testing.ts` of this
   * workspace, else `testing.ts` beside the config.
   */
  readonly database?: string;
  /**
   * The rows that every test starts with: a function, the name of one that
   * the `database` module exports, or a file that exports `seed`. What it
   * gives is the tests' `seeded`.
   */
  readonly seed?: string | Seeds["seed"];
  /** The API's address, as the web app was built with it. Default: `http://localhost:4000`. */
  readonly apiUrl?: string;
  /** Settings of the API's server. They are there before the app's modules load. */
  readonly env?: BrowserEnv;
  /** What else runs with the server. */
  readonly onStart?: BrowserServerHooks["onStart"];
  readonly onStop?: BrowserServerHooks["onStop"];
  /** Default: a desk (1280×800) and a phone (390×844). `projects` says it all instead. */
  readonly screens?: readonly BrowserScreen[];
  /** The config's folder, where paths begin. Default: that of the file that calls `browserTests`. */
  readonly rootDir?: string;
}

/** What a worker needs to start the app: the option that `browserTests` hands to the fixtures. */
export interface BrowserWorkerConfig {
  readonly appUrl: string;
  readonly databaseUrl: string;
  readonly seed?: BrowserTestsOptions["seed"] | URL;
  readonly apiUrl: string;
  readonly env: BrowserEnv;
  readonly onStart?: BrowserServerHooks["onStart"];
  readonly onStop?: BrowserServerHooks["onStop"];
}
