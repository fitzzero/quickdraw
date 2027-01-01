// Playwright's `globalSetup` in a config of `browserTests`: it makes the
// migrated database of which every worker opens a copy, before there are any
// workers that could all make it at once.

import type { FullConfig } from "playwright/test";
import { leaveRealDatabase } from "./env";
import { databaseIn, load } from "./modules";
import type { BrowserWorkerConfig } from "./types";

export default async function globalSetup({
  projects,
}: Pick<FullConfig, "projects">): Promise<void> {
  leaveRealDatabase();
  const configs = projects.map(
    ({ use }) => (use as { readonly qdBrowserWorker?: BrowserWorkerConfig }).qdBrowserWorker,
  );
  for (const url of new Set(configs.map((config) => config?.databaseUrl))) {
    if (url !== undefined) {
      await databaseIn(await load(url), url).setup?.();
    }
  }
}
