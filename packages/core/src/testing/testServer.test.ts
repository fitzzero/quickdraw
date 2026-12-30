// `testServer`: an app's own services, grants and options, over the database
// that a test hands in.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bob,
  granted,
  qd,
  task,
  taskDefaults,
  taskRow,
  type AppPrincipal,
  type FakeDb,
} from "../server/__tests__/fixtures";
import {
  defineApp,
  type AppDatabase,
  type AppServerOptions,
  type SignIn,
} from "../server/app/index";
import { createMemorySessionStore } from "../server/auth";
import type { CallRecord } from "../server/index";
import { testServer, type TestApp } from "./index";

type Types = { db: FakeDb; principal: AppPrincipal };

const database: AppDatabase<FakeDb> = {
  db: { label: "fake-db" },
  close: () => Promise.resolve(),
};

/** An app whose own database nobody may touch, and what its parts were given. */
function defined(server: AppServerOptions<Types> = {}) {
  const seen: unknown[] = [];
  const own: AppDatabase<FakeDb> = {
    get db(): FakeDb {
      throw new Error("a test reached for the app's own database");
    },
    close: () => Promise.reject(new Error("a test closed the app's own database")),
  };
  const signIn = (given: AppDatabase<FakeDb>): SignIn<Types> => ({
    with: ["google"],
    sessions: createMemorySessionStore(),
    onLogin: () => null,
    grants: (userId) => {
      seen.push([given, userId]);
      return { taskService: "Read" };
    },
  });
  const taskService = qd.defineService(task, {
    methods: {
      ...taskDefaults,
      count: {
        access: { service: "Read" },
        handler: ({ ctx, db }) => {
          seen.push([db, ctx.principal]);
          return 3;
        },
      },
      rename: { access: { service: "Moderate" }, rowless: true, handler: () => taskRow() },
    },
  });
  const app = defineApp(qd, {
    name: "acme",
    database: own,
    services: [taskService],
    signIn,
    server,
  });
  return { app, seen };
}

const running: Pick<TestApp, "close">[] = [];

afterEach(async () => {
  for (const app of running.splice(0)) {
    await app.close();
  }
});

/** Keeps `app` for its end. */
function closing<A extends Pick<TestApp, "close">>(app: A): A {
  running.push(app);
  return app;
}

const PROJECT = { projectId: "p1" };

describe("testServer", () => {
  it("runs the app's services with the app's grants, over the tests' database", async () => {
    const { app, seen } = defined();
    const server = closing(await testServer(app, { database }));
    expect(await server.as(bob).taskService.count(PROJECT)).toBe(3);
    const { call } = await server.connect(bob);
    expect(await call.taskService.count(PROJECT)).toBe(3);
    const asked = [database, "bob"];
    const answered = [database.db, granted(bob, { taskService: "Read" })];
    expect(seen).toEqual([asked, answered, asked, answered]);
    await expect(call.taskService.rename({ id: "t1", title: "x" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("has the app's `server` options, but not its limits", async () => {
    const limiter = vi.fn();
    const records: CallRecord[] = [];
    const { app } = defined({
      peers: true,
      http: { path: "/calls", rateLimit: limiter },
      rateLimit: { maxRequests: 1 },
      onCall: (record) => records.push(record),
    });
    const server = closing(await testServer(app, { database }));
    const { call, hello } = await server.connect(bob);
    expect(hello.features).toContain("peer");
    await call.taskService.count(PROJECT);
    await call.taskService.count(PROJECT);
    expect(records.map(({ method }) => method)).toEqual(["count", "count"]);
    const reply = await fetch(`${server.url}/calls/taskService/count`, { method: "POST" });
    expect(reply.headers.get("content-type")).toContain("application/json");
    expect(limiter).not.toHaveBeenCalled();
  });

  it("does as a test says before it does as the app says", async () => {
    const { app } = defined({ peers: true, http: false });
    const grants = vi.fn(() => ({ taskService: "Admin" as const }));
    const server = closing(
      await testServer(app, { database, peers: false, auth: { loadServiceAccess: grants } }),
    );
    const { call, hello } = await server.connect(bob);
    expect(hello.features).not.toContain("peer");
    expect((await call.taskService.rename({ id: "t1", title: "x" })).id).toBe("t1");
    expect(grants).toHaveBeenCalledWith("bob");
  });

  it("is strict about development warnings, unless a test says otherwise", async () => {
    // A reply that is larger than a reply should be raises one
    const { app } = defined({ maxResponseBytes: 0 });
    const strict = closing(await testServer(app, { database }));
    await expect(strict.as(bob).taskService.count(PROJECT)).rejects.toThrow("oversized-response");
    const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() };
    const easy = closing(
      await testServer(app, {
        database,
        strictWarnings: false,
        logger: { ...logger, child: () => ({ ...logger, child: vi.fn() }) },
      }),
    );
    expect(await easy.as(bob).taskService.count(PROJECT)).toBe(3);
  });

  it("refuses what defineApp didn't make", async () => {
    await expect(testServer({} as never, { database })).rejects.toThrow(
      "testServer: it takes an app that defineApp made",
    );
  });
});
