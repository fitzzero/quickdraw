// A small app for the tests of `start` and `startMcp`, which run it in a
// process of its own (`startChild.ts`, `mcpChild.ts`). Its settings say what
// goes wrong in it, and each thing that happens is a line of its log, so a
// test reads there what came after what.

import { z } from "zod";
import { defineContract, mutation, query } from "../../../index";
import { createMemorySessionStore } from "../../auth";
import { initQuickdraw } from "../../index";
import { tick } from "../../__tests__/fixtures";
import { createServerLogger, defineApp, type SignIn } from "../index";

const logger = createServerLogger();

// oxlint-disable-next-line no-console -- an app's modules may write what they like as they load
console.log("the shelf's module loads");
process.stdout.write("and writes by hand\n");

const nothing = z.object({});

const shelf = defineContract("shelfService", {
  methods: {
    count: query({ input: nothing, output: z.number() }),
    reader: query({ input: nothing, output: z.unknown() }),
    burn: mutation({ input: nothing, output: z.literal(true) }),
    lend: mutation({ input: nothing, output: z.literal(true) }),
  },
});
const till = defineContract("tillService", {
  methods: { open: mutation({ input: nothing, output: z.literal(true) }) },
});

const qd = initQuickdraw<{ db: { readonly label: string } }>();

const tillService = qd.defineService(till, {
  methods: { open: { access: "authenticated", handler: () => true } },
});

const shelfService = qd.defineService(shelf, {
  methods: {
    count: { access: "public", handler: () => 3 },
    reader: { access: "authenticated", handler: ({ ctx }) => ctx.principal },
    burn: { access: "authenticated", handler: () => true },
    // Only a person does
    lend: { access: "authenticated", kinds: ["user"], handler: () => true },
  },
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
    grants: (userId) => ({ [userId === "ada" ? "shelfService" : "tillService"]: "Read" }),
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
  services: [shelfService, tillService],
  signIn,
  envFiles: [
    new URL(process.env.FIRST_FILE ?? "file:///none"),
    new URL(process.env.SECOND_FILE ?? "file:///none"),
  ],
  problems: [(env) => (env.SHELVES === "many" ? "SHELVES must be a number" : null)],
  mcp: {
    without: ["tillService"],
    exclude: ["shelfService.burn"],
    tools: ({ dispatcher, database, ends, keys, tool }) => [
      tool({
        name: "wait_for_book",
        description: "Waits until somebody brings a book back.",
        access: "public",
        inputSchema: z.object({ title: z.string() }),
        handler: async ({ arguments: { title } }) => {
          logger.warn(`waiting for ${title}`);
          await new Promise((resolve) => {
            ends.addEventListener("abort", resolve);
          });
          const count = await dispatcher.caller(null).shelfService.count({});
          return `nobody waits for ${title} any more, on ${count} of ${database.db.label}`;
        },
      }),
      {
        name: "sign_out",
        description: "Ends every session.",
        inputSchema: z.object({}),
        handler: async ({ principal }) => {
          await keys.sessions.revokeAll(principal?.userId ?? "");
          return keys.jwtSecret.length;
        },
      },
    ],
    ...(process.env.AGENTS === "robots" && {
      loadPrincipal: (userId: string) => (userId === "ada" ? { userId, kind: "robot" } : null),
    }),
  },
  logger,
});
