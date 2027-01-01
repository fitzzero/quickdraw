// The fixtures of `test`. Only this file and `index.ts` load Playwright:
// vitest's `expect` and Playwright's can't be in one process.

import { expect, test as base } from "playwright/test";
import type { App } from "../../server/app/app";
import type { AnyService } from "../../server/service";
import { applyEnv, freePort, webUrl } from "./env";
import { appIn, databaseIn, load, seedFrom } from "./modules";
import { createPageOpener, launchOptionsFor } from "./open";
import { BrowserServer } from "./server";
import type { BrowserTestFixtures, BrowserWorkerConfig } from "./types";

/** What `seed` gave, as long as nobody has said which one. */
type Seeded = object | undefined;

interface WorkerFixtures {
  qdBrowserWorker: BrowserWorkerConfig | undefined;
  server: BrowserServer;
}

function configured(config: BrowserWorkerConfig | undefined): BrowserWorkerConfig {
  if (config === undefined) {
    throw new Error(
      "`test` needs a config that browserTests made: export default browserTests({ … })",
    );
  }
  return config;
}

async function openServer(config: BrowserWorkerConfig): Promise<BrowserServer> {
  const { appUrl, databaseUrl, apiUrl, env, onStart, onStop } = config;
  const port = await freePort();
  // Before the app's modules load: any of them may read a setting then
  applyEnv({ port, apiUrl }, env);
  const databaseModule = await load(databaseUrl);
  const database = databaseIn(databaseModule, databaseUrl);
  const seed = await seedFrom(config.seed, databaseModule);
  const app = appIn(await load(appUrl), appUrl) as unknown as App<readonly AnyService[]>;
  return await BrowserServer.open<readonly AnyService[], unknown, unknown>({
    app,
    database,
    port,
    apiUrl,
    env,
    ...(seed !== undefined && { seed }),
    ...(onStart !== undefined && { onStart }),
    ...(onStop !== undefined && { onStop }),
  });
}

/** `test`, before anybody has said which app it is for. */
export const fixtures = base.extend<BrowserTestFixtures<Seeded>, WorkerFixtures>({
  qdBrowserWorker: [undefined, { option: true, scope: "worker" }],

  server: [
    async ({ qdBrowserWorker }, provide) => {
      const server = await openServer(configured(qdBrowserWorker));
      await provide(server);
      await server.close();
    },
    // Its own time, or the first test would have less of it: a busy computer takes half a
    // minute to load the server and to open the database
    { scope: "worker", timeout: 180_000 },
  ],

  launchOptions: [
    async ({ browserName, launchOptions, qdBrowserWorker, server }, provide) => {
      const { apiUrl } = configured(qdBrowserWorker);
      await provide(launchOptionsFor(browserName, launchOptions, { apiUrl, port: server.port }));
    },
    { scope: "worker" },
  ],

  seeded: [
    async ({ server }, provide) => {
      await provide((await server.reset()) as Seeded);
    },
    { auto: true },
  ],

  // For `page.goto("/tasks")` and `toHaveURL("/tasks")`, as `open` takes a path
  baseURL: async ({ baseURL }, provide) => {
    await provide(baseURL ?? webUrl());
  },

  // `seeded` first: nobody is there before it
  open: async ({ baseURL, browser, qdBrowserWorker, seeded: _seeded, server }, provide) => {
    const { open, finish } = createPageOpener({
      browser,
      server,
      webUrl: baseURL ?? webUrl(),
      apiUrl: configured(qdBrowserWorker).apiUrl,
      check: (errors, missing) => {
        expect(errors, "what the pages logged as errors").toEqual([]);
        expect(missing, "what they had to log, and didn't").toEqual([]);
      },
    });
    await provide(open);
    await finish();
  },
});
