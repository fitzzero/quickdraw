// A small app for the tests of `start` and `startMcp`, which run it in a
// process of its own (`startChild.ts`, `mcpChild.ts`). Its settings say what
// goes wrong in it, and each thing that happens is a line of its log, so a
// test reads there what came after what.

import { z } from "zod";
import { defineContract, query } from "../../../index";
import { createMemorySessionStore } from "../../auth";
import { initQuickdraw } from "../../index";
import { tick } from "../../__tests__/fixtures";
import { createServerLogger, defineApp, type SignIn } from "../index";

const logger = createServerLogger();

const shelf = defineContract("shelfService", {
  methods: { count: query({ input: z.object({}), output: z.number() }) },
});

const qd = initQuickdraw<{ db: { readonly label: string } }>();

const shelfService = qd.defineService(shelf, {
  methods: { count: { access: "public", handler: () => 3 } },
  onStart: async () => {
    if (process.env.SHELF_START === "fails") {
      throw new Error("the shelf is broken");
    }
    const { SHELF_NAME: name, SHELF_COLOR: color, SHELF_SIZE: size } = process.env;
    logger.debug("its settings", { name, color, size });
    await tick(Number(process.env.SHELF_START ?? 0));
    logger.info("the shelf is up");
    return async () => {
      await tick(20);
      logger.info("the shelf is stored");
      if (process.env.SHELF_END === "fails") {
        throw new Error("the shelf fell down");
      }
    };
  },
});

const signIn = (): SignIn => {
  const sessions = createMemorySessionStore();
  // It drops the old ones at each new one, so the last one stays until it is swept
  for (const expiresAt of [new Date(Date.now() + 60_000), new Date(1)]) {
    sessions.create("ada", { provider: "test", expiresAt });
  }
  return {
    with: ["google", "demo"],
    sessions: {
      ...sessions,
      deleteExpired: (now) => {
        if (process.env.SESSIONS === "fail") {
          throw new Error("no such table");
        }
        return sessions.deleteExpired(now);
      },
    },
    onLogin: (profile) => profile.providerAccountId,
    grants: () => ({}),
    demoUsers: () => Promise.resolve([{ id: "ada", email: "ada@example.com", name: "Ada" }]),
  };
};

export const app = defineApp(qd, {
  name: "acme-shelf",
  database: {
    db: { label: "shelf" },
    close: async () => {
      await tick(20);
      logger.info("the database is closed");
      if (process.env.DATABASE_END === "fails") {
        throw new Error("the pool is stuck");
      }
    },
    problem: (env = process.env) =>
      env.DB_QUERY_TIMEOUT_MS === "20s" ? 'DB_QUERY_TIMEOUT_MS is no number: "20s"' : null,
  },
  services: [shelfService],
  signIn,
  envFiles: [
    new URL(process.env.FIRST_FILE ?? "file:///none"),
    new URL(process.env.SECOND_FILE ?? "file:///none"),
  ],
  problems: [(env) => (env.SHELVES === "many" ? "SHELVES must be a number" : null)],
  logger,
});
