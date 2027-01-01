import type { PrismaClient } from "@project/db";

/** Ada has a project, and Bo may write in it. */
export async function seed(prisma: PrismaClient) {
  const ada = await prisma.user.create({ data: { name: "Ada", email: "ada@example.com" } });
  const bo = await prisma.user.create({ data: { name: "Bo", email: "bo@example.com" } });
  const members = { create: { userId: bo.id, role: "Moderate" } };
  const project = await prisma.project.create({
    data: { name: "Launch", ownerId: ada.id, members },
  });
  return { ada, bo, projectId: project.id };
}
