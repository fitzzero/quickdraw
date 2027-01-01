import { expect, test } from "@fitzzero/quickdraw-core/testing/browser";

test("shows a task that somebody else adds", async ({ open, seeded, server }) => {
  const page = await open("ada", `/projects/${seeded.projectId}`);
  await server.as("bo").taskService.create({ projectId: seeded.projectId, title: "Ship it" });
  await expect(page.getByText("Ship it")).toBeVisible();
});
