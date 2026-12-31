// The test databases of an app in one call, out of the pieces in `./prismaDatabases`:
// its client on a database of each worker's own, migrated once for each run,
// and empty before each test.

import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lazyClient } from "../prisma/lazyClient";
import type { PostgresClientOptions } from "../prisma/postgres/pool";
import type { Tracked } from "../prisma/tracked";
import { trackPrisma, type PrismaClientLike } from "../prisma/trackPrisma";
import {
  createPrismaTestGlobalSetup,
  openPgliteFromTemplate,
  resetDatabase,
  withSavepoints,
  workerDatabaseUrl,
  type RawSqlClient,
} from "./prismaDatabases";

/** One of the test runner's hooks. Core imports no test runner, so an app hands them in. */
export type Hook = (fn: () => Promise<void>, timeoutMs?: number) => unknown;

/** Options of {@link testDatabase}. */
export interface TestDatabaseOptions {
  /** Prisma's migrations: `new URL("../prisma/migrations", import.meta.url)`, or an absolute path. */
  readonly migrations: URL | string;
  /** The app's name. Its databases on a PostgreSQL that several apps share begin with it. */
  readonly name: string;
  /** Where PGlite's migrated template stays between runs. Default: `node_modules/.cache` below the working directory. */
  readonly cacheDir?: string;
  /**
   * How many workers have a database on a real PostgreSQL. Default: one for
   * each that vitest starts by itself, and 8 at least. Say it when
   * `maxWorkers` is more than the computer has processors.
   */
  readonly workers?: number;
}

/** What {@link testDatabase} gives. */
export interface TestDatabase<C> {
  /** The tracked client, made as the server's own: `createTestApp` gets it. */
  readonly db: Tracked<C>;
  /** The untracked one, to seed and to look at rows: nobody is told about its writes. */
  readonly prisma: C;
  /** This worker's own database on a real PostgreSQL. `undefined` on PGlite, which has no line. */
  readonly url: string | undefined;
  /** Vitest's `globalSetup`: migrates once for each run. */
  readonly setup: () => Promise<void>;
  /** Opens this worker's database, empties it before each test, and closes it in the end. */
  eachTest(hooks: {
    readonly beforeAll: Hook;
    readonly beforeEach: Hook;
    readonly afterAll: Hook;
  }): void;
  /** Opens this worker's database, for tests that aren't vitest's. Also what leads back to it after `use`. */
  open(): Promise<void>;
  /**
   * Empties every table of the database that `open` or `use` gave it. Without
   * either it throws: it never looks for one, and never opens `DATABASE_URL`.
   */
  reset(): Promise<void>;
  /** Ends what `open` opened. A client given to `use` belongs to whoever made it. */
  close(): Promise<void>;
  /** Another client in its place, for a test about the line itself. `open()` leads back. */
  use(client: C): void;
}

interface Opened<C> {
  readonly client: C;
  end(): Promise<void>;
}

/** It takes a second to open, and on a busy computer more than the ten that a hook has. */
const OPEN_TIMEOUT_MS = 60_000;

const HOUR_MS = 3_600_000;

/** `name` as the beginning of a database's name, which PostgreSQL cuts off after 63 characters. */
function databaseNames(name: string): { readonly template: string; readonly worker: string } {
  const plain = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "_")
    .slice(0, 40);
  if (!/[a-z0-9]/.test(plain)) {
    throw new TypeError(`testDatabase: a name needs a letter or a digit, and "${name}" has none`);
  }
  return { template: `test_${plain}`, worker: `test_${plain}_worker_` };
}

/**
 * The folder that `migrations` names. By its text, since the `URL` of a test
 * under jsdom isn't Node's. And there Vite takes `new URL("../x",
 * import.meta.url)` for a file of a page, and writes the address its server
 * would have for it: `/@fs/` and the path, or the path from its root.
 */
export function folderOf(place: URL | string): string {
  const text = String(place);
  if (text.startsWith("file:")) {
    return fileURLToPath(text);
  }
  if (!/^https?:/.test(text)) {
    return text;
  }
  const path = decodeURIComponent(new URL(text).pathname);
  const [, outside] = path.split("/@fs/");
  if (outside === undefined) {
    return resolve(process.cwd(), `.${path}`);
  }
  return /^[a-z]:/i.test(outside) ? outside : `/${outside}`;
}

async function openPostgres<C extends PrismaClientLike>(
  url: string,
  make: (options: PostgresClientOptions) => C,
): Promise<Opened<C>> {
  const { connect } = await import("../prisma/postgres/pool");
  // The server's line, but with an hour to answer: pg's timers run by the clock that a test with
  // fake timers moves on, and the server's 20 seconds would give up a query that is under way.
  // PostgreSQL takes 100 connections, and several workers share them
  const settings = { limitMs: HOUR_MS, connectMs: HOUR_MS, max: 10, min: 0 };
  const { client, pool } = connect(url, settings, make);
  return {
    client,
    end: async () => {
      await disconnect(client);
      await pool.end();
    },
  };
}

async function openPglite<C extends PrismaClientLike>(
  template: Parameters<typeof openPgliteFromTemplate>[0],
  make: (options: PostgresClientOptions) => C,
): Promise<Opened<C>> {
  const { PrismaPGlite } = await import("pglite-prisma-adapter");
  const pglite = await openPgliteFromTemplate(template);
  const options = {
    adapter: withSavepoints(new PrismaPGlite(pglite)),
    queryPlanCacheMaxSize: 256,
    log: [],
  };
  // Prisma knows an adapter by what it can do, and both can do the same
  const client = make(options as unknown as PostgresClientOptions);
  return {
    client,
    end: async () => {
      await disconnect(client);
      await pglite.close();
    },
  };
}

async function disconnect(client: object): Promise<void> {
  await (client as { $disconnect?(): Promise<void> }).$disconnect?.();
}

/**
 * A database for an app's tests: one for each worker, migrated once for each
 * run. With `TEST_DATABASE_URL` it is a real PostgreSQL, on the same line as
 * the server's (`openDatabase`), but with an hour for an answer. Without it, it
 * is PGlite, in memory, and nothing has to be installed on the computer.
 *
 * `make` is the function that `openDatabase` takes. Nothing opens before
 * `open`, which `eachTest` calls, and the clients throw until then.
 *
 * @example
 * export const { db: testDb, prisma: testPrisma, setup, eachTest } = testDatabase(
 *   (options) => new PrismaClient(options),
 *   { migrations: new URL("../prisma/migrations", import.meta.url), name: "acme" },
 * );
 * eachTest({ beforeAll, beforeEach, afterAll }); // in the tests' set-up file
 */
export function testDatabase<C extends PrismaClientLike>(
  make: (options: PostgresClientOptions) => C,
  { migrations, name, cacheDir, workers }: TestDatabaseOptions,
): TestDatabase<C> {
  const names = databaseNames(name);
  const template = {
    migrationsDir: folderOf(migrations),
    cacheDir: cacheDir ?? resolve(process.cwd(), "node_modules/.cache"),
    templateName: `${names.template}-template`,
  };
  const urlOf = (): string | undefined => {
    const { TEST_DATABASE_URL: url = "", VITEST_POOL_ID: worker = "0" } = process.env;
    return url === "" ? undefined : workerDatabaseUrl(url, worker, names.worker);
  };

  let own: Promise<Opened<C>> | undefined;
  let current: { readonly client: C; db?: Tracked<C> } | undefined;
  const opened = (): NonNullable<typeof current> => {
    if (current === undefined) {
      throw new Error(
        "testDatabase: no database is open. Call eachTest(...) in the tests' set-up file, or open()",
      );
    }
    return current;
  };
  const prisma = lazyClient(() => opened().client);
  const db = lazyClient(() => {
    const now = opened();
    return (now.db ??= trackPrisma(now.client));
  });

  const open = async (): Promise<void> => {
    const url = urlOf();
    own ??= url === undefined ? openPglite(template, make) : openPostgres(url, make);
    const opening = own;
    try {
      const { client } = await opening;
      current = current?.client === client ? current : { client };
    } catch (error) {
      own = undefined;
      throw error;
    }
  };
  const reset = async (): Promise<void> => {
    await resetDatabase(opened().client as unknown as RawSqlClient);
  };
  const close = async (): Promise<void> => {
    const opening = own;
    own = undefined;
    current = undefined;
    await (await opening)?.end();
  };

  return {
    db,
    prisma,
    get url() {
      return urlOf();
    },
    setup: createPrismaTestGlobalSetup({
      ...template,
      templateDbName: names.template,
      workerPrefix: names.worker,
      // Vitest counts its workers from 1
      workerCount: (workers ?? Math.max(7, availableParallelism())) + 1,
    }),
    eachTest({ beforeAll, beforeEach, afterAll }) {
      beforeAll(open, OPEN_TIMEOUT_MS);
      beforeEach(reset);
      afterAll(close);
    },
    open,
    reset,
    close,
    use(client) {
      if (client === prisma || (client as unknown) === db) {
        throw new TypeError(
          "testDatabase: use() takes another client. open() leads back to its own",
        );
      }
      current = { client };
    },
  };
}
