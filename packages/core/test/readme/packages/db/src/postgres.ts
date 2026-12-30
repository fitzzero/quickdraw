import { openDatabase } from "@fitzzero/quickdraw-core/prisma/postgres";
import { PrismaClient } from "../prisma/generated/client";

export * from "../prisma/generated/client";
/** Pages hear of each write through `db`, and of none through `prisma`. The line opens with the first use. */
export const { db, prisma, close, problem } = openDatabase((options) => new PrismaClient(options));
