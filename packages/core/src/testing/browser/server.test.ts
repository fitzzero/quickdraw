// The server of a browser test's worker, over the app of `test/browser`, a
// real database and a real socket: everything that it does without a page.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../server/app/app";
import type { AnyService } from "../../server/service";
import { defineApp, type AppDatabase } from "../../server/app/index";
import { createMemorySessionStore } from "../../server/auth";
import { bob, qd, task, taskDefaults, type FakeDb } from "../../server/__tests__/fixtures";
import { callMethod, createQuickdrawConnection, type QuickdrawConnection } from "../../client/core";
import { app } from "../../../test/browser/app";
import { taskContract } from "../../../test/browser/contracts";
import { database, seedDemo } from "../../../test/browser/testing";
import { BrowserServer } from "./server";
import type { DatabaseOfApp, ServicesOf } from "./types";

type Demo = Awaited<ReturnType<typeof seedDemo>>;
const { prisma } = database;

const onStart = vi.fn();
const onStop = vi.fn();
let server: BrowserServer<ServicesOf<typeof app>, DatabaseOfApp<typeof app>, Demo>;
let demo: Demo;

beforeAll(async () => {
  await database.setup();
  server = await BrowserServer.open({
    app,
    database,
    seed: () => seedDemo(prisma),
    onStart,
    onStop,
  });
}, 60_000);
beforeEach(async () => {
  demo = await server.reset();
});
afterAll(async () => {
  await server.close();
});

const open: QuickdrawConnection[] = [];
afterEach(() => {
  for (const connection of open.splice(0)) {
    connection.close();
  }
});

/** A page's connection, with the cookie that a browser would send. */
async function connect(cookie?: string): Promise<QuickdrawConnection> {
  const connection = createQuickdrawConnection({
    url: server.url,
    transports: ["websocket"],
    socketOptions: {
      extraHeaders: {
        // A cookie counts from the app's own pages alone
        origin: "http://localhost:3000",
        ...(cookie !== undefined && { cookie: `session=${cookie}` }),
      },
    },
  });
  open.push(connection);
  connection.open();
  await vi.waitFor(() => {
    expect(connection.getState().status).toBe("connected");
  }, 5000);
  return connection;
}

const userOf = (connection: QuickdrawConnection): unknown => connection.getState().hello?.userId;

describe("whom a name means", () => {
  it("is whoever `seed` has made by it: a row, an id, or the id itself", async () => {
    const people = await prisma.user.count();
    expect(await server.person("ada")).toEqual({ id: demo.ada.id });
    expect(await server.person("bo")).toEqual({ id: demo.boId });
    expect(await server.person(demo.boId)).toEqual({ id: demo.boId });
    expect(await server.person({ id: "anybody" })).toEqual({ id: "anybody" });
    expect(await prisma.user.count()).toBe(people);
  });

  it("is somebody new otherwise, and the same for everybody who asks at once", async () => {
    const [first, second, other] = await Promise.all([
      server.person("cy twombly"),
      server.person("cy twombly"),
      server.person("cy.twombly"),
    ]);
    expect(first).toEqual(second);
    expect(await prisma.user.findUnique({ where: first })).toMatchObject({
      name: "Cy Twombly",
      email: "cy.twombly@test.local",
      emailVerified: true,
      image: null,
    });
    expect(await prisma.user.findUnique({ where: other })).toMatchObject({
      email: "cy.twombly.2@test.local",
    });
  });

  it("is nobody from an earlier test", async () => {
    const before = await server.person("cy");
    await server.reset();
    expect(await server.person("cy")).not.toEqual(before);
    expect(await prisma.user.count()).toBe(3);
  });

  it("is never empty, and never a member that every object has", async () => {
    await expect(server.person("")).rejects.toThrow(TypeError);
    await expect(server.person({ id: "" })).rejects.toThrow(TypeError);
    const { id } = await server.person("constructor");
    expect(await prisma.user.findUnique({ where: { id } })).toMatchObject({ name: "Constructor" });
  });

  it("says what to do when a name alone makes no row", async () => {
    await prisma.user.create({ data: { name: "Other", email: "cy@test.local" } });
    await expect(server.person("cy")).rejects.toThrow('takes no row for "cy" alone');
  });
});

describe("as", () => {
  it("calls with what somebody may do, without waiting for who they are", async () => {
    const { projectId } = demo;
    const input = { projectId, title: "Ship it" };
    expect(await server.as("bo").taskService.add(input)).toMatchObject(input);
    expect(await server.as({ id: demo.ada.id }).taskService.add(input)).toMatchObject(input);
    const ada = { userId: demo.ada.id, kind: "user" } as const;
    expect(await server.as(ada).taskService.add(input)).toMatchObject(input);
    await expect(server.as("cy").taskService.add(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(server.as(null).taskService.add(input)).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });
  });
});

describe("sessionFor", () => {
  it("signs somebody in, as their browser would be", async () => {
    expect(userOf(await connect(await server.sessionFor("ada")))).toBe(demo.ada.id);
    expect(userOf(await connect())).toBeNull();
  });
});

describe("what it refuses", () => {
  const add = (connection: QuickdrawConnection, title: string): Promise<unknown> =>
    callMethod(connection, {
      contract: taskContract,
      method: "add",
      input: { projectId: demo.projectId, title },
    });
  const ask = async (connection: QuickdrawConnection, event: string): Promise<unknown> =>
    await (
      connection.socket as unknown as {
        emitWithAck(event: string, frame: unknown): Promise<unknown>;
      }
    ).emitWithAck(event, {});

  it("is the next call of a method, once", async () => {
    const page = await connect(await server.sessionFor("ada"));
    server.refuseNext("taskService.add", "CONFLICT");
    server.refuseNext("add");
    await expect(add(page, "One")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(add(page, "Two")).rejects.toMatchObject({ code: "INTERNAL" });
    expect(await add(page, "Three")).toMatchObject({ title: "Three" });
    expect(await prisma.task.count()).toBe(1);
  });

  it("is every row or every list, until somebody says otherwise", async () => {
    const page = await connect(await server.sessionFor("ada"));
    const refused = { ok: false, e: { code: "INTERNAL", message: "Refused by the test" } };
    const answerRows = server.failRows("when asked");
    const answerLists = server.failLists();
    expect(await ask(page, "qd:sub")).toEqual({
      ...refused,
      e: { ...refused.e, data: { retryAfterMs: 300_000 } },
    });
    expect(await ask(page, "qd:col:sub")).toEqual(refused);
    answerRows();
    expect(await ask(page, "qd:sub")).not.toMatchObject({ e: { message: refused.e.message } });
    expect(await ask(page, "qd:col:sub")).toEqual(refused);
    answerLists();
    expect(await ask(page, "qd:col:sub")).not.toMatchObject({ e: { message: refused.e.message } });
  });

  it("is nothing any more in the next test", async () => {
    server.refuseNext("add");
    server.failLists();
    demo = await server.reset();
    const page = await connect(await server.sessionFor("ada"));
    expect(await add(page, "One")).toMatchObject({ title: "One" });
    expect(await ask(page, "qd:col:sub")).not.toMatchObject({
      e: { message: "Refused by the test" },
    });
  });
});

describe("quickdraw's limits", () => {
  /** How often each answer came, for `count` requests in five tests. */
  const answers = async (path: string, count: number, init?: RequestInit): Promise<unknown> => {
    const statuses = new Set<number>();
    const ask = async (): Promise<void> => {
      const { status } = await fetch(`${server.url}${path}`, { redirect: "manual", ...init });
      statuses.add(status);
    };
    for (let test = 0; test < 5; test += 1) {
      await server.reset();
      await Promise.all(Array.from({ length: count / 5 }, ask));
    }
    return [...statuses];
  };

  it("count nobody: many tests come from one address", async () => {
    expect(await answers("/auth/mock/start", 65)).toEqual([302]);
    expect(await answers("/auth/providers", 65)).toEqual([200]);
    expect(await answers("/auth/me", 125)).toEqual([401]);
    const call = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: "p", title: "t" }),
    };
    expect(await answers("/qd/taskService/add", 305, call)).toEqual([401]);
  });
});

describe("a deploy", () => {
  it("takes the server away and brings it back on its port, with its rows", async () => {
    onStart.mockClear();
    onStop.mockClear();
    const before = server.running;
    const session = await server.sessionFor("ada");
    await server.stop();
    await server.stop();
    expect(onStop.mock.calls).toEqual([[before]]);
    await expect(fetch(server.url)).rejects.toThrow();
    expect(() => server.running).toThrow("The server is stopped");
    await server.start();
    await server.start();
    expect(onStart.mock.calls).toEqual([[server.running]]);
    expect(server.running).not.toBe(before);
    expect(await (await fetch(`${server.url}/own`)).json()).toBe("the app's");
    expect(userOf(await connect(session))).toBe(demo.ada.id);
    await server.restart();
    expect(onStart).toHaveBeenCalledTimes(2);
  });

  it("is over when the next test begins", async () => {
    await server.stop();
    demo = await server.reset();
    expect(userOf(await connect(await server.sessionFor("ada")))).toBe(demo.ada.id);
  });
});

describe("an app with principals of its own, and no table of people", () => {
  const close = vi.fn(() => Promise.resolve());
  const memory: AppDatabase<FakeDb> = { db: { label: "fake-db" }, close };
  const seen: unknown[] = [];
  const grants = (): { taskService: "Read" } => ({ taskService: "Read" });
  const taskService = qd.defineService(task, {
    methods: {
      ...taskDefaults,
      count: {
        access: { service: "Read" },
        handler: ({ ctx }) => {
          seen.push(ctx.principal);
          return 3;
        },
      },
    },
  });
  const other = defineApp(qd, {
    name: "other",
    database: memory,
    services: [taskService],
    signIn: {
      with: ["demo"],
      demoUsers: () => Promise.resolve([]),
      sessions: createMemorySessionStore(),
      onLogin: () => null,
      grants,
      loadPrincipal: (userId) => (userId === "nobody" ? null : { ...bob, userId }),
    },
  });

  it("has them, takes a name for an id, and closes the database in the end", async () => {
    const opened = await BrowserServer.open({ app: other, database: memory });
    expect(await opened.reset()).toBeUndefined();
    expect(await opened.as("cy").taskService.count({ projectId: "p1" })).toBe(3);
    expect(seen).toEqual([{ ...bob, userId: "cy", serviceAccess: grants() }]);
    await expect(opened.as("nobody").taskService.count({ projectId: "p1" })).rejects.toThrow(
      'The app lets nobody in as "nobody"',
    );
    await opened.close();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("closes the database when the server can't start", async () => {
    close.mockClear();
    const breaks = (): never => {
      throw new Error("no world");
    };
    await expect(
      BrowserServer.open({ app: other, database: memory, onStart: breaks }),
    ).rejects.toThrow("no world");
    expect(close).toHaveBeenCalledTimes(1);
  });
});

it("takes an app that defineApp made, and nothing else", async () => {
  await expect(
    BrowserServer.open({ app: {} as App<readonly AnyService[], typeof database>, database }),
  ).rejects.toThrow("BrowserServer: it takes an app that defineApp made");
});
