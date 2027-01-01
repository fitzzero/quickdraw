import { expect, test } from "../fixtures";

test("a page hears what somebody else does", async ({ open, seeded, server }) => {
  const page = await open("ada", `/tasks/${seeded.projectId}`);
  await expect(page.getByText(`connected ${seeded.ada.id}`)).toBeVisible();
  await server.as("bo").taskService.add({ projectId: seeded.projectId, title: "Ship it" });
  await expect(page.getByText("Ship it")).toBeVisible();
});

test("two people have a page each", async ({ open, seeded }) => {
  const path = `/tasks/${seeded.projectId}`;
  const [ada, bo] = await Promise.all([open("ada", path), open("bo", path)]);
  await ada.getByRole("button", { name: "Add" }).click();
  await expect(bo.getByText("From the page")).toBeVisible();
});

test("a visitor is nobody", async ({ open }) => {
  const page = await open(null, "/tasks/none");
  await expect(page.getByText("connected nobody")).toBeVisible();
});

test("a call is refused once", async ({ open, seeded, server }) => {
  const page = await open("ada", `/tasks/${seeded.projectId}`);
  await expect(page.getByText(`connected ${seeded.ada.id}`)).toBeVisible();
  server.refuseNext("taskService.add", "CONFLICT");
  await page.getByRole("button", { name: "Add" }).click();
  await page.getByRole("button", { name: /^Not added: .*Refused by the test/ }).click();
  await expect(page.getByText("From the page")).toBeVisible();
});

test("the lists come back once the server answers again", async ({ open, seeded, server }) => {
  const { projectId } = seeded;
  await server.as("bo").taskService.add({ projectId, title: "Ship it" });
  const answerAgain = server.failLists();
  const page = await open("ada", `/tasks/${projectId}`);
  await expect(page.getByText(`connected ${seeded.ada.id}`)).toBeVisible();
  await expect(page.getByText("Ship it")).toBeHidden();
  answerAgain();
  await expect(page.getByText("Ship it")).toBeVisible();
});

test("a page finds the server again after a deploy", async ({ open, seeded, server }) => {
  const { projectId } = seeded;
  const page = await open("ada", `/tasks/${projectId}`);
  await expect(page.getByText(`connected ${seeded.ada.id}`)).toBeVisible();
  await server.stop();
  await expect(page.getByText(`connected ${seeded.ada.id}`)).toBeHidden();
  await server.start();
  await server.as("bo").taskService.add({ projectId, title: "After it" });
  await expect(page.getByText("After it")).toBeVisible();
});

test("a page may log the error that it has to", async ({ open, seeded }) => {
  const path = `/tasks/${seeded.projectId}?does=`;
  await open("ada", `${path}throw`, "The page broke");
  await open("ada", `${path}log`, { expectError: "complained" });
  await open("ada", `${path}refused`, "Refused by its script-src");
});

test("a page goes on by paths, as `open` does", async ({ open, seeded }) => {
  const page = await open("ada", "/tasks/none");
  await page.goto(`/tasks/${seeded.projectId}`);
  await expect(page).toHaveURL(`/tasks/${seeded.projectId}`);
  await expect(page.getByText(`connected ${seeded.ada.id}`)).toBeVisible();
});

test("a page is prepared before its first load", async ({ open, seeded }) => {
  const page = await open("ada");
  expect(page.url()).toBe("about:blank");
  const path = `/tasks/${seeded.projectId}`;
  const loads: string[] = [];
  await page.route(`**${path}`, async (route) => {
    loads.push(route.request().url());
    await route.continue();
  });
  await page.goto(path);
  await expect(page.getByText(`connected ${seeded.ada.id}`)).toBeVisible();
  expect(loads).toHaveLength(1);
});
