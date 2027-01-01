// The browser tests' database, where `browserTests` looks for it by itself,
// and the rows that every test starts with.

import { testDatabase } from "../../src/testing/prisma";
import { PrismaClient } from "../prisma/generated/client";

export const database = testDatabase((options) => new PrismaClient(options), {
  migrations: new URL("../prisma/migrations", import.meta.url),
  name: "browser",
});

/** Ada has a project, and Bo may write in it. */
export async function seedDemo(prisma: PrismaClient) {
  const ada = await prisma.user.create({ data: { name: "Ada", email: "ada@example.com" } });
  const bo = await prisma.user.create({ data: { name: "Bo", email: "bo@example.com" } });
  const project = await prisma.project.create({
    data: {
      name: "Launch",
      ownerId: ada.id,
      members: { create: { userId: bo.id, role: "Moderate" } },
    },
  });
  return { ada, boId: bo.id, projectId: project.id };
}
