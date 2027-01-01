// What a test has without a page, so these run where there is no browser.

import { webUrl } from "../../../src/testing/browser/index";
import { expect, test } from "../fixtures";

test("the app's modules load with the settings of its worker", async ({ server }) => {
  // Only now: a module that a test file imports by itself loads before its worker is ready
  const { loadedWith } = await import("../app");
  expect(loadedWith).toEqual({
    port: String(server.port),
    nodeEnv: "test",
    own: "from the config",
    realDatabase: undefined,
  });
  expect(await (await fetch(`${server.url}/own`)).json()).toBe("the app's");
});

test("the web app runs, on a port of its own", async () => {
  expect(webUrl()).toMatch(/^http:\/\/localhost:\d{4,5}$/);
  expect(await (await fetch(webUrl())).text()).toContain("<title>Tasks</title>");
});

for (const time of ["first", "second"]) {
  test(`every test starts with the seed's rows alone: the ${time}`, async ({ seeded, server }) => {
    const { prisma } = server.database;
    expect(await prisma.task.count()).toBe(0);
    const task = await server
      .as("bo")
      .taskService.add({ projectId: seeded.projectId, title: "Ship it" });
    expect(await prisma.task.findMany()).toMatchObject([{ id: task.id, title: "Ship it" }]);
    expect(await server.person("ada")).toEqual({ id: seeded.ada.id });
    await server.stop();
  });
}
