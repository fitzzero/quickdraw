// Browser tests of an app that `defineApp` made:
// @fitzzero/quickdraw-core/testing/browser. Each of Playwright's workers has
// the app's server over a database of its own, and its pages come from the
// built web app. It's the only entry that loads Playwright.

import { defineConfig, expect, type PlaywrightTestConfig } from "playwright/test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { getCallSites } from "node:util";
import { buildConfig } from "./buildConfig";
import { fixtures } from "./fixtures";
import { runKept, type RunWatchedOptions } from "./runWatched";
import type { AnyBrowserApp, BrowserTest, BrowserTestsOptions, SeededOf } from "./types";

/**
 * Says once which app `test` is for, beside the config:
 *
 * @example
 * declare module "@fitzzero/quickdraw-core/testing/browser" {
 *   interface BrowserTestRegister {
 *     app: typeof app;
 *     seed: typeof seedDemo; // or `seeded: DemoRows`
 *   }
 * }
 */
// oxlint-disable-next-line typescript/no-empty-object-type -- an app fills it
export interface BrowserTestRegister {}

/** The app in {@link BrowserTestRegister}. */
export type RegisteredApp = BrowserTestRegister extends {
  readonly app: infer A extends AnyBrowserApp;
}
  ? A
  : AnyBrowserApp;

/** What the `seed` in {@link BrowserTestRegister} gives. */
export type RegisteredSeeded = BrowserTestRegister extends { readonly seeded: infer Seeded }
  ? Seeded
  : BrowserTestRegister extends { readonly seed: infer Seed }
    ? SeededOf<Seed>
    : undefined;

/** A module of ours, beside this one: in TypeScript, or as it is built. */
function beside(source: string, built: string): URL {
  return new URL(import.meta.url.endsWith(".ts") ? source : built, import.meta.url);
}

/** The folder of the file that called `browserTests`. */
function folderOf(script: string | undefined): string {
  if (script === undefined || script === "") {
    return process.cwd();
  }
  return dirname(script.startsWith("file:") ? fileURLToPath(script) : script);
}

/**
 * Playwright's config for the browser tests of an app: its server and a
 * database for each worker, its built web app once for all of them, and the
 * sizes of a desk and a phone. Whatever else Playwright's config takes goes
 * beside it.
 *
 * @example
 * export default browserTests({ app: "../api/src/app.ts", web: "quickdraw-ui start" });
 */
export function browserTests(options: BrowserTestsOptions): PlaywrightTestConfig {
  // This function, and whoever calls it
  const folder = options.rootDir ?? folderOf(getCallSites(2)[1]?.scriptName);
  return defineConfig(
    buildConfig(options, folder, {
      globalSetup: fileURLToPath(beside("./globalSetup.ts", "./browser-setup.js")),
      watchdog: beside("./watchdog.ts", "./watchdog.js").href,
    }),
  );
}

/**
 * Runs a command for a script that does more than start the tests, and
 * resolves with its exit code. However the script ends, also by a `SIGKILL`,
 * the command and all that it started end too: with a `SIGTERM`, and three
 * seconds later with a `SIGKILL`. So does what the command leaves behind when
 * it ends by itself. A `SIGINT`, `SIGTERM` or `SIGHUP` to the script goes to
 * the command. When that then ends with 0, the script gets 128 and the number
 * of the signal (130 after a Ctrl+C), so it doesn't go on. It finds what the
 * packages in `cwd` and above brought, as a package's own script does. On Linux
 * and macOS.
 *
 * @example
 * const built = await runWatched("turbo", ["run", "build"]);
 * process.exitCode = built === 0 ? await runWatched("playwright", ["test"]) : built;
 */
export function runWatched(
  command: string,
  args: readonly string[] = [],
  options: RunWatchedOptions = {},
): Promise<number> {
  return runKept(beside("./keeper.ts", "./keeper.js"), command, args, options);
}

/**
 * `test` for an app that isn't the one in {@link BrowserTestRegister}, in a
 * workspace with several, or to begin with for fixtures of one's own.
 *
 * @example
 * export const test = browserTest<typeof app, typeof seedDemo>().extend<{ board: string }>({ … });
 */
export function browserTest<
  A extends AnyBrowserApp = RegisteredApp,
  Seed = RegisteredSeeded,
>(): BrowserTest<A, SeededOf<Seed>> {
  return fixtures as unknown as BrowserTest<A, SeededOf<Seed>>;
}

/**
 * Playwright's `test`, in which every test has `server`, `seeded` and `open`.
 *
 * @example
 * test("shows a new task at once", async ({ open, server }) => {
 *   const page = await open("ada", "/tasks");
 *   await server.as("bo").taskService.create({ projectId, title: "Ship it" });
 *   await expect(page.getByText("Ship it")).toBeVisible();
 * });
 */
export const test: BrowserTest<RegisteredApp, RegisteredSeeded> = browserTest<
  RegisteredApp,
  RegisteredSeeded
>();

export { expect };
export { webUrl } from "./env";
export type { RunWatchedOptions } from "./runWatched";
export { BrowserServer } from "./server";
export type {
  AnyBrowserApp,
  BrowserDatabase,
  BrowserEnv,
  BrowserPerson,
  BrowserScreen,
  BrowserServerHooks,
  BrowserServerOptions,
  BrowserTest,
  BrowserTestFixtures,
  BrowserTestsOptions,
  BrowserWebOptions,
  BrowserWorkerFixtures,
  CallerOf,
  CallName,
  Comes,
  DatabaseOfApp,
  OpenPage,
  OpenPageOptions,
  Person,
  PersonNameOf,
  SeededOf,
  ServicesOf,
} from "./types";
