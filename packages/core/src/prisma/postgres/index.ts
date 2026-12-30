// The line to an app's PostgreSQL: @fitzzero/quickdraw-core/prisma/postgres.
// The one entry that imports `pg` and Prisma's adapter; `./prisma` imports
// nothing of either, so an app with another database never needs them.

import type { Pool } from "pg";
import { lazyClient } from "../lazyClient";
import { trackPrisma, type PrismaClientLike } from "../trackPrisma";
import type { Tracked } from "../tracked";
import { connect, type Logs, type PostgresClientOptions } from "./pool";
import { readSettings, type DatabaseOptions } from "./settings";

export type { DatabaseOptions, PostgresClientOptions };

/** An app's database: what {@link openDatabase} gives. */
export interface Database<C> {
  /** The tracked client (`trackPrisma`): pages hear of each write through it. Services get it. */
  readonly db: Tracked<C>;
  /** The untracked one, for seeds, for sessions, and for a test that looks past the server. */
  readonly prisma: C;
  /**
   * Ends both clients and their connections. The next use opens them anew.
   * A script that doesn't call it never ends: some connections stay open.
   */
  close(): Promise<void>;
  /**
   * Why a server must not start with these settings, as a sentence, or
   * `null`. Ask before listening: otherwise the first query says it.
   */
  problem(env?: NodeJS.ProcessEnv): string | null;
}

/** Warnings under `NODE_ENV=development`, and each statement there only with `PRISMA_LOG_QUERIES=true`. */
function logsOf(env: NodeJS.ProcessEnv): Logs {
  if (env.NODE_ENV !== "development") {
    return [];
  }
  return env.PRISMA_LOG_QUERIES === "true" ? ["query", "warn"] : ["warn"];
}

interface Opened<C> {
  readonly client: C;
  readonly db: Tracked<C>;
  readonly pool: Pool;
}

/**
 * An app's PostgreSQL, tracked and not, over a line that never waits for ever
 * and never loses what it has called stored. A query that gets no answer
 * within the limit fails with `TIMEOUT` (`isUnknownOutcome`), its connection
 * is dropped, and the database stops the query and lets go of its locks.
 *
 * `make` makes the client from the options it gets, and hands all of them on.
 * It is a function, and not the class, so both clients have the very type of
 * the app's `PrismaClient`. Nothing opens before the first use, so importing
 * the module needs no `DATABASE_URL`.
 *
 * It needs PostgreSQL 12, `pg` 8.21, `@prisma/client` 7.8 and
 * `@prisma/adapter-pg` 7, or newer.
 * docs/deploying.md, "When the database goes silent", has all of it.
 *
 * @example
 * export const { db, prisma, close, problem } = openDatabase((options) => new PrismaClient(options));
 */
export function openDatabase<C extends PrismaClientLike>(
  make: (options: PostgresClientOptions) => C,
  options: DatabaseOptions = {},
): Database<C> {
  let opened: Opened<C> | undefined;
  let closing: Promise<void> | undefined;

  const open = (): Opened<C> => {
    const settings = readSettings(options, process.env);
    if (typeof settings === "string") {
      throw new Error(settings);
    }
    const url = options.url ?? process.env.DATABASE_URL ?? "";
    if (url === "") {
      throw new Error("DATABASE_URL environment variable is not set");
    }
    const { client, pool } = connect(url, { ...settings, logs: logsOf(process.env) }, make);
    return { client, pool, db: trackPrisma(client) };
  };
  const current = (): Opened<C> => (opened ??= open());

  const end = async ({ client, pool }: Opened<C>): Promise<void> => {
    try {
      await (client as { $disconnect?(): Promise<void> }).$disconnect?.();
      await pool.end();
    } finally {
      opened = undefined;
      closing = undefined;
    }
  };

  return {
    db: lazyClient(() => current().db),
    prisma: lazyClient(() => current().client),
    // Two that close at once wait for the same end: a pool can be ended only once
    close: async () => {
      if (opened !== undefined) {
        closing ??= end(opened);
      }
      await closing;
    },
    problem: (env = process.env) => {
      const settings = readSettings(options, env);
      return typeof settings === "string" ? settings : null;
    },
  };
}
