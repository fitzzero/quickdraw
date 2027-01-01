// The types of `test`, from `typeof app` and from what its `seed` gives.

import type { Page } from "playwright/test";
import { describe, expectTypeOf, it } from "vitest";
import type { app } from "../../../test/browser/app";
import type { database, seedDemo } from "../../../test/browser/testing";
import { browserTest, browserTests, test as plain, type PersonNameOf } from "./index";

type Demo = Awaited<ReturnType<typeof seedDemo>>;
const test = browserTest<typeof app, typeof seedDemo>();

describe("test", () => {
  it("calls the app's services as its contracts have them", () => {
    test("", async ({ server }) => {
      const input = { projectId: "p", title: "t" };
      const task = await server.as("bo").taskService.add(input);
      expectTypeOf(task).toEqualTypeOf<{ id: string; projectId: string; title: string }>();
      server.as(null);
      server.as({ id: "u" });
      server.as({ userId: "u", kind: "user" });
      // @ts-expect-error -- not one of the app's principals
      server.as({ userId: "u", kind: "agent" });
      // @ts-expect-error -- no service of the app's
      void server.as("bo").noteService;
      // @ts-expect-error -- no method of it
      void server.as("bo").taskService.drop;
      // @ts-expect-error -- the title is missing
      await server.as("bo").taskService.add({ projectId: "p" });
    });
  });

  it("refuses the app's methods, by their names", () => {
    test("", ({ server }) => {
      server.refuseNext("add");
      server.refuseNext("taskService.add", "CONFLICT");
      // @ts-expect-error -- no method of the app's
      server.refuseNext("drop");
    });
  });

  it("has the app's database, and what its seed gave", () => {
    test("", ({ server, seeded }) => {
      expectTypeOf(server.database.prisma).toEqualTypeOf<(typeof database)["prisma"]>();
      expectTypeOf(seeded).toEqualTypeOf<Demo>();
      expectTypeOf(server.reset()).resolves.toEqualTypeOf<Demo>();
    });
    browserTest<typeof app, { roomId: string }>()("", ({ seeded }) => {
      expectTypeOf(seeded).toEqualTypeOf<{ roomId: string }>();
    });
    browserTest<typeof app>()("", ({ seeded }) => {
      expectTypeOf(seeded).toEqualTypeOf<undefined>();
    });
  });

  it("opens a page for anybody", () => {
    test("", async ({ open }) => {
      expectTypeOf(await open("ada", "/")).toEqualTypeOf<Page>();
      expectTypeOf(await open("ada")).toEqualTypeOf<Page>();
      expectTypeOf(await open(null, undefined, "broke")).toEqualTypeOf<Page>();
      await open({ id: "u" }, "/", "broke");
      await open(null, "/", { expectError: "broke" });
      // @ts-expect-error -- nobody is a number
      await open(1, "/");
    });
  });

  it("knows whom the seed has made", () => {
    expectTypeOf<"ada" | "bo">().toExtend<PersonNameOf<Demo>>();
    expectTypeOf<"cy">().toExtend<PersonNameOf<{ people: { cy: string } }>>();
    expectTypeOf<string>().toExtend<PersonNameOf<undefined>>();
  });

  it("goes on with an app's own fixtures", () => {
    test.extend<{ board: string }>({
      board: async ({ server, seeded }, provide) => {
        await server.person("ada");
        await provide(seeded.projectId);
      },
    })("", ({ board, open }) => {
      expectTypeOf(board).toEqualTypeOf<string>();
      expectTypeOf(open).toBeFunction();
    });
  });

  it("works for an app that nobody has registered", () => {
    plain("", async ({ server, seeded }) => {
      expectTypeOf(seeded).toEqualTypeOf<undefined>();
      await server.as("ada").anyService?.anyMethod?.({});
      server.refuseNext("anything");
    });
  });
});

describe("browserTests", () => {
  it("takes what the app is, and Playwright's own options", () => {
    const config = { app: "./app.ts", web: "start" };
    browserTests({ ...config, retries: 1, use: { locale: "de-DE" }, workers: 2 });
    browserTests({ ...config, web: { command: "start", port: 3000 }, seed: "seedDemo" });
    browserTests({
      ...config,
      seed: (prisma: (typeof database)["prisma"]) => prisma.user.count(),
      onStart: ({ server }) => server.io.emit("qd:hello"),
    });
    // @ts-expect-error -- how the web app starts is missing
    browserTests({ app: "./app.ts" });
    // @ts-expect-error -- it makes that one itself
    browserTests({ ...config, webServer: { command: "start" } });
  });
});
