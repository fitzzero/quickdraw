// What the app's server reads from its environment in a worker of the browser
// tests. It has to be there before the first of the app's modules loads,
// since any of them may read a setting then.

import { randomInt } from "node:crypto";
import { createServer } from "node:net";
import type { BrowserEnv } from "./types";

/** The API's address in a web app that was built without another: `QuickdrawProvider`'s default. */
export const DEFAULT_API_URL = "http://localhost:4000";

/** The web app's address in this run. Its port is known once its server has started. */
export function webUrl(): string {
  return `http://localhost:${process.env.QD_WEB_PORT ?? "0"}`;
}

/** Workers of one run, each of which looks for a port among those of its own. */
const WORKERS = 100;

/** Which worker of this run that is. */
function slot(): number {
  const index = Number(process.env.TEST_PARALLEL_INDEX ?? Number.NaN);
  return Number.isInteger(index) ? index % WORKERS : randomInt(WORKERS);
}

/**
 * A free TCP port of this machine, which the server keeps when it starts
 * again. Whoever opens a connection, as the browsers do all the time, gets a
 * port from 32768 on, so it's none of those. And it's none that another worker
 * could find in the time until this one listens.
 */
export async function freePort(): Promise<number> {
  const port = 20_000 + randomInt(10_000 / WORKERS) * WORKERS + slot();
  const isFree = await new Promise<boolean>((resolve) => {
    const probe = createServer();
    probe.once("error", () => {
      resolve(false);
    });
    probe.listen(port, () => {
      probe.close(() => {
        resolve(true);
      });
    });
  });
  return isFree ? port : await freePort();
}

/** Which address the server has, for itself and for the browser. */
export interface Addresses {
  readonly port: number;
  readonly apiUrl: string;
}

/**
 * Sets the server's settings in this process. The browser follows `apiUrl`,
 * and the server asks itself at its port, as the sign-in for development does.
 * The returned function sets them back to what they were.
 */
export function applyEnv({ port, apiUrl }: Addresses, env: BrowserEnv = {}): () => void {
  leaveRealDatabase();
  const settings: BrowserEnv = {
    LOG_LEVEL: process.env.LOG_LEVEL ?? "error",
    JWT_SECRET: process.env.JWT_SECRET ?? "test-jwt-secret-of-at-least-32-characters",
    ENABLE_MOCK_OAUTH: process.env.ENABLE_MOCK_OAUTH ?? "true",
    ENABLE_DEV_CREDENTIALS: process.env.ENABLE_DEV_CREDENTIALS ?? "true",
    NODE_ENV: "test",
    BACKEND_PORT: String(port),
    API_URL: apiUrl,
    CLIENT_URL: webUrl(),
    ...env,
  };
  const before = Object.keys(settings).map((name) => [name, process.env[name]] as const);
  setEnv(Object.entries(settings));
  return () => {
    setEnv(before);
  };
}

function setEnv(settings: readonly (readonly [name: string, value: string | undefined])[]): void {
  for (const [name, value] of settings) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
}

/**
 * `testDatabase` has a PostgreSQL for each of vitest's workers, which it
 * counts itself. All of Playwright's would get the same one, so each of them
 * has its own in memory.
 */
export function leaveRealDatabase(): void {
  delete process.env.TEST_DATABASE_URL;
}
