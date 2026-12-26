import { type Tracked, trackPrisma } from "@fitzzero/quickdraw-core/prisma";
import { PrismaClient } from "@prisma/client";

export const db: Tracked<PrismaClient> = trackPrisma(new PrismaClient());
