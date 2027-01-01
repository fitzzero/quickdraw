// Playwright's `globalSetup` in a config of `browserTests`: it makes the
// migrated database of which every worker opens a copy, before there are any
// workers that could all make it at once. The database's module loads with the
// settings that it has in a worker, and they go again afterwards: the workers
// inherit this process's, and each of them sets its own.

import type { FullConfig } from "playwright/test";
import { applyEnv } from "./env";
import { databaseIn, load } from "./modules";
import type { BrowserWorkerConfig } from "./types";

/** No server listens in this process. */
const NO_PORT = 0;

export default async function globalSetup({
  projects,
}: Pick<FullConfig, "projects">): Promise<void> {
  const done = new Set<string>();
  for (const { use } of projects) {
    const { qdBrowserWorker } = use as { readonly qdBrowserWorker?: BrowserWorkerConfig };
    if (qdBrowserWorker === undefined || done.has(qdBrowserWorker.databaseUrl)) {
      continue;
    }
    const { databaseUrl, apiUrl, env } = qdBrowserWorker;
    done.add(databaseUrl);
    const undo = applyEnv({ port: NO_PORT, apiUrl }, env);
    try {
      await databaseIn(await load(databaseUrl), databaseUrl).setup?.();
    } finally {
      undo();
    }
  }
}
