// The Playwright config of an app's browser tests, out of what only the app
// knows: where it is, and how its web server starts.

import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import type { PlaywrightTestConfig } from "playwright/test";
import { DEFAULT_API_URL } from "./env";
import { findDatabase, isSeedModule, moduleUrl } from "./modules";
import type {
  BrowserScreen,
  BrowserTestsOptions,
  BrowserWebOptions,
  BrowserWorkerConfig,
} from "./types";

/** The modules of ours that Playwright and the web server load by their address. */
export interface OwnModules {
  readonly globalSetup: string;
  readonly watchdog: string;
}

const SCREENS: readonly BrowserScreen[] = [
  { name: "desk", viewport: { width: 1280, height: 800 } },
  { name: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
];

/**
 * Where a web server prints its address. Playwright has it print in colours,
 * and some begin one right before the port.
 */
export const PRINTS_PORT = new RegExp(
  String.raw`(?:localhost|127\.0\.0\.1):(?:\u001B\[\d+m)*(?<qd_web_port>\d+)`,
);

/** A folder that holds the tests alone has the web app beside it. */
function webFolder(folder: string): string {
  const beside = resolve(folder, "../web");
  return !existsSync(join(folder, "src")) && existsSync(join(beside, "package.json"))
    ? beside
    : folder;
}

/** `PATH` with the commands that the packages in `folder` and above it brought, as a package's own script has it. */
export function pathFrom(folder: string): string {
  const bins: string[] = [];
  for (let at = folder; ; at = dirname(at)) {
    bins.push(join(at, "node_modules/.bin"));
    if (dirname(at) === at) {
      break;
    }
  }
  return [...bins.filter((bin) => existsSync(bin)), process.env.PATH ?? ""].join(delimiter);
}

type WebServer = Exclude<PlaywrightTestConfig["webServer"], readonly unknown[] | undefined>;

function webServerOf(
  given: BrowserTestsOptions["web"],
  folder: string,
  watchdog: string,
): WebServer {
  const web: BrowserWebOptions = typeof given === "string" ? { command: given } : given;
  const { command, port, stdout = PRINTS_PORT, reuseExistingServer = false, timeout } = web;
  const cwd = web.cwd === undefined ? webFolder(folder) : resolve(folder, web.cwd);
  const nodeOptions = web.env?.NODE_OPTIONS ?? process.env.NODE_OPTIONS ?? "";
  return {
    command,
    cwd,
    env: {
      PATH: pathFrom(cwd),
      ...web.env,
      PORT: String(port ?? 0),
      NODE_OPTIONS: `${nodeOptions} --import=${watchdog}`.trim(),
      QD_BROWSER_PARENT_PID: String(process.pid),
    },
    ...(timeout !== undefined && { timeout }),
    ...(port === undefined
      ? { wait: { stdout } }
      : { url: `http://localhost:${String(port)}`, reuseExistingServer }),
  };
}

function apiUrlOf(apiUrl: string): string {
  if (!URL.canParse(apiUrl) || new URL(apiUrl).protocol !== "http:") {
    throw new TypeError(
      `browserTests: \`apiUrl\` is an http address such as ${DEFAULT_API_URL}, not "${apiUrl}"`,
    );
  }
  return apiUrl;
}

function workerConfigOf(options: BrowserTestsOptions, folder: string): BrowserWorkerConfig {
  const { app, database, seed, apiUrl = DEFAULT_API_URL, env = {}, onStart, onStop } = options;
  return {
    appUrl: moduleUrl(app, folder, "app"),
    databaseUrl:
      database === undefined ? findDatabase(folder) : moduleUrl(database, folder, "database"),
    seed:
      typeof seed === "string" && isSeedModule(seed)
        ? new URL(moduleUrl(seed, folder, "seed"))
        : seed,
    apiUrl: apiUrlOf(apiUrl),
    env,
    onStart,
    onStop,
  };
}

/** Playwright's config for `options`, whose paths begin in `folder`. */
export function buildConfig(
  options: BrowserTestsOptions,
  folder: string,
  own: OwnModules,
): PlaywrightTestConfig<object, { qdBrowserWorker: BrowserWorkerConfig }> {
  const {
    app: _app,
    web,
    database: _database,
    seed: _seed,
    apiUrl: _apiUrl,
    env: _env,
    onStart: _onStart,
    onStop: _onStop,
    rootDir: _rootDir,
    screens = SCREENS,
    globalSetup = [],
    use,
    ...playwright
  } = options;
  const webServer = webServerOf(web, folder, own.watchdog);
  if (typeof web === "object" && web.port !== undefined) {
    process.env.QD_WEB_PORT = String(web.port);
  }
  return {
    testDir: "./tests",
    fullyParallel: true,
    forbidOnly: process.env.CI !== undefined,
    // Playwright counts all cores of a machine, and a container gets only some of them. Each
    // worker has a browser and a server of its own, so too many of them run out of memory
    workers: Math.max(1, Math.floor(availableParallelism() / 2)),
    // Only there to end what hangs: a test waits for what the page shows, and a busy computer
    // takes several times as long for it as a quick one
    timeout: 90_000,
    expect: { timeout: 20_000 },
    projects: screens.map(({ name, ...screen }) => ({ name, use: screen })),
    ...playwright,
    globalSetup: [own.globalSetup, ...[globalSetup].flat()],
    use: {
      locale: "en-US",
      timezoneId: "UTC",
      trace: "retain-on-failure",
      ...use,
      qdBrowserWorker: workerConfigOf(options, folder),
    },
    webServer,
  };
}
