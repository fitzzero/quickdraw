import { trackPrisma } from "@fitzzero/quickdraw-core/prisma";
import { PrismaClient } from "@prisma/client";

export const db: PrismaClient = trackPrisma(new PrismaClient());
