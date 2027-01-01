// An app that leaves its sign-in to quickdraw, for the tests of `start` and
// `startMcp`, which run it in a process of its own (`APP=people`). With
// `DATABASE=here` its database is in this very process, and Ada is in it.
// Without, it is the one of `DATABASE_URL`, where nobody ever answers.
// `LACKS` is a model that its Prisma schema doesn't have, `WITHOUT` a service
// that no agent gets, and `DATABASE_END` how long the database's end takes. With
// `PUSH` it has a push service.
// Whatever happens to the database is a line of the log.

import { z } from "zod";
import { PrismaClient } from "../../../../test/prisma/generated/client";
import { createTestDatabase } from "../../../../test/prisma/setup";
import { defineContract, push as pushContractHalf, query } from "../../../index";
import { trackPrisma, type Tracked } from "../../../prisma";
import { withoutModel, withSchemaText } from "../../../prisma/__tests__/withSchemaText";
import { openDatabase } from "../../../prisma/postgres";
import { initQuickdraw, push } from "../../index";
import { tick } from "../../__tests__/fixtures";
import { createServerLogger, defineApp } from "../index";

const logger = createServerLogger();

const about = defineContract("aboutService", {
  methods: { me: query({ input: z.object({}), output: z.unknown() }) },
});

const qd = initQuickdraw<{ db: Tracked<PrismaClient> }>();

const aboutService = qd.defineService(about, {
  methods: { me: { access: "authenticated", handler: ({ ctx }) => ctx.principal } },
});

const pushContract = defineContract("pushService", {
  methods: { ...pushContractHalf.contract() },
});
const pushService = qd.defineService(pushContract, push.service(pushContract));

/** A database with Ada, who may moderate, and a session of hers that is long over. */
async function openHere() {
  const { prisma, close } = await createTestDatabase();
  await prisma.user.create({
    data: {
      id: "ada",
      email: "ada@example.com",
      serviceAccess: { aboutService: "Moderate" },
      sessions: { create: { provider: "google", expiresAt: new Date(1) } },
    },
  });
  return { db: trackPrisma(prisma), prisma, close };
}

const own =
  process.env.DATABASE === "here"
    ? await openHere()
    : openDatabase((options) => {
        logger.info("a client opens");
        return new PrismaClient(options);
      });

const schema = (text: string): string => withoutModel(text, process.env.LACKS ?? "nothing");

export const app = defineApp(qd, {
  name: "acme-people",
  database: {
    db: withSchemaText(own.db, schema),
    prisma: withSchemaText(own.prisma, schema),
    close: async () => {
      logger.info("the database closes");
      await tick(Number(process.env.DATABASE_END ?? 0));
      await own.close();
      logger.info("the database is closed");
    },
  },
  services: process.env.PUSH === undefined ? [aboutService] : [aboutService, pushService],
  signIn: { with: ["google", "demo"] },
  // A name that is none is refused as the tools are made, and here it may be one
  ...(process.env.WITHOUT !== undefined && {
    mcp: { without: [process.env.WITHOUT as "aboutService"] },
  }),
  logger,
});
