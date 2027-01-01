// Each of these fails, and `index.test.ts` checks with which words.

import { expect, test } from "../fixtures";

test.skip(process.env.QD_TEST_FAILS === undefined, "they fail");

for (const does of ["throw", "log", "refused"]) {
  test(`a page that does it: ${does}`, async ({ open, seeded }) => {
    const page = await open("ada", `/tasks/${seeded.projectId}?does=${does}`);
    await expect(page.getByText(`connected ${seeded.ada.id}`)).toBeVisible();
  });
}

test("a page that doesn't log what it has to", async ({ open }) => {
  await open(null, "/tasks/none", "what nobody says");
});

test("a page that logs an error after its set-up", async ({ open, seeded }) => {
  const page = await open("ada");
  await page.addInitScript(() => {
    console.error("The set-up complained");
  });
  await page.goto(`/tasks/${seeded.projectId}`);
  await expect(page.getByText(`connected ${seeded.ada.id}`)).toBeVisible();
});
