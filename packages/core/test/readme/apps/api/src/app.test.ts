// The README's example of a test of the whole app. It runs (packages/core's
// `readme` vitest project), over this worker's test database.

// #region server
import { testServer } from "@fitzzero/quickdraw-core/testing";
import { database, testPrisma as prisma } from "@project/db/testing";
import { expect, it } from "vitest";
import { app } from "./app";

it("keeps a project from whoever isn't in it", async () => {
  await prisma.user.create({ data: { id: "ada", name: "Ada", email: "ada@example.com" } });
  const project = await prisma.project.create({ data: { name: "Launch", ownerId: "ada" } });
  const count = { projectId: project.id };

  // the app's own services, grants and options, over the tests' database
  const server = await testServer(app, { database });
  const ada = server.as({ userId: "ada", kind: "user" });
  const ed = server.as({ userId: "ed", kind: "user" });
  expect(await ada.taskService.countOnBoard(count)).toBe(0);
  await expect(ed.taskService.countOnBoard(count)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await server.close();
});
// #endregion
