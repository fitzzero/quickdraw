/**
 * Prisma test-database helpers (dual-mode: real PostgreSQL or PGlite).
 *
 * Exported as `@fitzzero/quickdraw-core/testing/prisma`.
 *
 * Real-PostgreSQL mode: a template database is migrated once per run, then
 * per-worker databases are cloned from it (`CREATE DATABASE … TEMPLATE …`) so
 * vitest workers never share state. PGlite mode (no TEST_DATABASE_URL):
 * migrations run once into an in-memory PGlite instance whose data dir is
 * dumped to a gzip cache keyed by a migrations fingerprint — later test
 * processes boot from the dump in milliseconds with no PostgreSQL at all
 * (`openPgliteFromTemplate`, one database per worker, which reads the dump
 * through Node's Blob so it works under jsdom too).
 *
 * `pg`, `@prisma/adapter-pg`, `@electric-sql/pglite` and
 * `pglite-prisma-adapter` are optional peers, loaded via dynamic import only
 * inside the mode that needs them. App-specific pieces (the generated
 * PrismaClient, seed helpers) stay in the app.
 *
 * `testDatabase` (`./testDatabase.ts`) is all of it in one call; the pieces
 * are for an app with a set-up of its own. `withSavepoints` wraps a driver
 * adapter so a nested transaction runs on PGlite as on PostgreSQL.
 */

export {
  buildPgliteTemplate,
  computeMigrationsFingerprint,
  createPrismaTestGlobalSetup,
  openPgliteFromTemplate,
  pgliteTemplatePaths,
  readMigrationSql,
  resetDatabase,
  setupPostgresWorkerDatabases,
  withSavepoints,
  workerDatabaseUrl,
  type PgliteTemplateOptions,
  type PgliteTemplatePaths,
  type PostgresWorkerOptions,
  type PrismaTestGlobalSetupOptions,
  type RawSqlClient,
  type SavepointAdapterFactory,
  type SavepointTransaction,
} from "./prismaDatabases";
export {
  testDatabase,
  type Hook,
  type TestDatabase,
  type TestDatabaseOptions,
} from "./testDatabase";
