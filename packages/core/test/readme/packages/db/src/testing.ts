import { testDatabase } from "@fitzzero/quickdraw-core/testing/prisma";
import { PrismaClient } from "../prisma/generated/client";

// one database for each test worker: PostgreSQL with TEST_DATABASE_URL, else PGlite, in memory
export const {
  db: testDb,
  prisma: testPrisma,
  setup,
  eachTest,
  reset,
} = testDatabase((options) => new PrismaClient(options), {
  migrations: new URL("../prisma/migrations", import.meta.url),
  name: "acme",
});
