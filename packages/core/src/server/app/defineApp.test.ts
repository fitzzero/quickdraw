// `defineApp` and its `build`, in this process: the whole server of an app
// that says no more than its name, its data, its services and its sign-in.
// What `start` does to a process of its own is in `start.test.ts`.

import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectV5, type ClientSocket } from "../../testing/socket";
import {
  captureLogger,
  db,
  granted,
  project,
  qd,
  task,
  taskDefaults,
  type AppPrincipal,
  type CapturingLogger,
  type FakeDb,
} from "../__tests__/fixtures";
import { createMemorySessionStore, issueSession } from "../auth";
import type { Principal, ServerOptions, Service } from "../index";
import { NO_LIMITS } from "./app";
import { defineApp, type AppDefinition, type BuiltApp, type SignIn } from "./index";

type Types = { db: FakeDb; principal: AppPrincipal };
type Services = readonly Service<Types>[];

const WEB = "https://app.example.com";
const PREVIEW = "https://pr-7.preview.example.com";
const EVIL = "https://evil.example.com";

/** What this process may have set, unless a test sets it. */
const SETTINGS = [
  "API_URL",
  "BACKEND_PORT",
  "BUILD_VERSION",
  "CLIENT_URL",
  "COOKIE_DOMAIN",
  "ENABLE_DEV_CREDENTIALS",
  "ENABLE_MOCK_OAUTH",
  "EXTRA_ALLOWED_ORIGINS",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "JWT_SECRET",
  "PORT",
  "TRUST_PROXY",
];

const ends: (() => unknown)[] = [];
let logger: CapturingLogger;

beforeEach(() => {
  for (const name of SETTINGS) {
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv("CLIENT_URL", WEB);
  vi.stubEnv("API_URL", "https://api.example.com");
  logger = captureLogger();
});

afterEach(async () => {
  for (const end of ends.splice(0).reverse()) {
    await end();
  }
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const signIn = (more: Partial<SignIn<Types>> = {}): SignIn<Types> => ({
  with: ["demo"],
  sessions: createMemorySessionStore(),
  onLogin: (profile) => profile.providerAccountId,
  grants: () => ({ taskService: "Read" }),
  demoUsers: () => Promise.resolve([{ id: "ada", email: "ada@example.com", name: "Ada" }]),
  ...more,
});

const database = { db, close: () => Promise.resolve() };

type Definition = AppDefinition<Types, Services, typeof database>;

/** An app of the task service whose callers are written down. */
function defined(more: Partial<Definition> = {}) {
  const callers: (Principal | null)[] = [];
  const taskService = qd.defineService(task, {
    methods: {
      ...taskDefaults,
      count: {
        access: "public",
        handler: ({ ctx }) => {
          callers.push(ctx.principal);
          return 3;
        },
      },
    },
  });
  const app = defineApp(qd, {
    name: "acme",
    database,
    services: [taskService],
    signIn: signIn(),
    ...more,
  } as Definition);
  return { app, callers };
}

/** Listens with a built app on a free port; gives its address. */
async function listening(app: BuiltApp): Promise<string> {
  ends.push(() => app.close());
  await new Promise<void>((resolve) => {
    app.server.httpServer.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${(app.server.httpServer.address() as AddressInfo).port}`;
}

/** Builds an app of the task service and listens with it. */
async function served(more: Partial<Definition> = {}) {
  const { app, callers } = defined(more);
  const running = await app.build({ database, logger });
  return { ...running, callers, url: await listening(running as unknown as BuiltApp) };
}

async function connect(url: string, auth: Record<string, unknown>): Promise<ClientSocket> {
  const { socket } = await connectV5(url, auth, 5000);
  ends.push(() => socket.disconnect());
  return socket;
}

const JSON_BODY = { "content-type": "application/json" };

function count(url: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${url}/qd/taskService/count`, {
    method: "POST",
    headers: { ...JSON_BODY, ...headers },
    body: JSON.stringify({ projectId: "p1" }),
  });
}

describe("build", () => {
  it("serves its services, its sign-in, and says that it's there", async () => {
    vi.stubEnv("ENABLE_MOCK_OAUTH", "true");
    const { url } = await served({ version: "1.2.3" });
    expect(await (await fetch(`${url}/health`)).json()).toMatchObject({ status: "ok" });
    expect(await (await fetch(`${url}/api`)).json()).toMatchObject({ version: "1.2.3" });
    expect(await (await fetch(`${url}/auth/providers`)).json()).toEqual({
      providers: [{ id: "mock", name: "Mock", kind: "mock" }],
    });
    expect(await (await count(url)).json()).toEqual({ ok: true, d: 3 });
    // A route, protected by the headers of all
    expect((await fetch(`${url}/health`)).headers.get("x-frame-options")).toBe("SAMEORIGIN");
  });

  it("says which build it is by BUILD_VERSION first", async () => {
    vi.stubEnv("BUILD_VERSION", "f00ba4");
    const { url } = await served({ version: "1.2.3" });
    expect(await (await fetch(`${url}/api`)).json()).toMatchObject({ version: "f00ba4" });
  });

  it("knows who signed in, by the session, with their grants", async () => {
    const { url, keys, callers } = await served();
    const { token } = await issueSession(keys, "ada", { provider: "test" });
    await count(url);
    await count(url, { authorization: `Bearer ${token}` });
    await count(url, { cookie: `__Host-session=${token}`, origin: WEB });
    const ada = granted({ userId: "ada", kind: "user" }, { taskService: "Read" });
    expect(callers).toEqual([null, ada, ada]);
  });

  it("builds a principal of the app's own", async () => {
    const { url, keys, callers } = await served({
      signIn: signIn({
        loadPrincipal: (userId) => ({ userId, kind: "user", claims: { vip: true } }),
      }),
    });
    const { token } = await issueSession(keys, "ada", { provider: "test" });
    await count(url, { authorization: `Bearer ${token}` });
    expect(callers).toMatchObject([{ userId: "ada", claims: { vip: true } }]);
  });

  it("ends the pages of a session that signs out, and no other's", async () => {
    const { url, keys } = await served();
    const first = await issueSession(keys, "ada", { provider: "test" });
    const second = await issueSession(keys, "ada", { provider: "test" });
    const leaving = await connect(url, { token: first.token });
    const staying = await connect(url, { token: second.token });
    const gone = new Promise((resolve) => {
      leaving.once("disconnect", resolve);
    });
    const { status } = await fetch(`${url}/auth/logout`, {
      method: "POST",
      headers: { ...JSON_BODY, cookie: `__Host-session=${first.token}`, origin: WEB },
    });
    expect(status).toBe(204);
    await gone;
    expect(staying.connected).toBe(true);
  });

  it("lets somebody in by their id alone only when the setting says so", async () => {
    const byId = signIn({ devCredentials: (userId) => ({ userId, kind: "user" }) });
    const strict = await served({ signIn: byId });
    // Nobody: without a session they are no one
    expect((await connect(strict.url, { userId: "ada" })).connected).toBe(true);
    vi.stubEnv("ENABLE_DEV_CREDENTIALS", "true");
    const easy = await served({ signIn: byId });
    const socket = await connect(easy.url, { userId: "ada" });
    await socket.emitWithAck("qd:call", {
      id: 1,
      s: "taskService",
      m: "count",
      i: { projectId: "p" },
    });
    expect(easy.callers).toMatchObject([{ userId: "ada" }]);
    const online = await Promise.all(
      [strict, easy].map(({ server }) => server.presence.isOnline("ada")),
    );
    expect(online).toEqual([false, true]);
  });

  it("answers the pages of one list, over Express and over sockets", async () => {
    const { url, allowedOrigins } = await served({
      allowedOrigins: () => [/^https:\/\/pr-\d+\.preview\.example\.com$/],
    });
    expect(allowedOrigins.slice(0, 1)).toEqual([WEB]);
    const allowedAt = async (path: string, origin: string): Promise<string | null> =>
      (await fetch(`${url}${path}`, { headers: { origin } })).headers.get(
        "access-control-allow-origin",
      );
    const polling = "/socket.io/?EIO=4&transport=polling";
    for (const path of ["/health", polling]) {
      expect(await allowedAt(path, WEB)).toBe(WEB);
      expect(await allowedAt(path, PREVIEW)).toBe(PREVIEW);
      expect(await allowedAt(path, EVIL)).toBeNull();
    }
  });

  it("puts the app's own addresses behind the sign-in's, before the answer for errors", async () => {
    const { url, server } = await served({
      routes: async (express, running) => {
        // What it needs first is waited for
        await Promise.resolve();
        express.get("/auth/me", (_req, res) => void res.json({ userId: "somebody else" }));
        express.get("/online", (_req, res) => void res.json(running.server === server));
        express.get("/broken", () => {
          throw new Error("the printer is on fire");
        });
      },
    });
    expect((await fetch(`${url}/auth/me`)).status).toBe(401);
    expect((await fetch(`${url}/online`)).status).toBe(200);
    const broken = await fetch(`${url}/broken`);
    expect([broken.status, await broken.json()]).toEqual([500, { error: "Internal Server Error" }]);
    expect(logger.at("error")).toMatchObject([
      { message: "Request failed", meta: { error: { message: "the printer is on fire" } } },
    ]);
  });

  it("takes a body over HTTP as large as `server` allows", async () => {
    const { url } = await served({ server: { http: { maxBodyBytes: 300_000 } } });
    const rename = (length: number): Promise<Response> =>
      fetch(`${url}/qd/taskService/rename`, {
        method: "POST",
        headers: JSON_BODY,
        body: JSON.stringify({ id: "t1", title: "x".repeat(length) }),
      });
    // Past Express, and refused by the method for who asks
    expect((await rename(200_000)).status).toBe(401);
    expect((await rename(400_000)).status).toBe(413);
  });

  it("asks nothing but the database it was handed", async () => {
    const own = {
      get db(): FakeDb {
        throw new Error("a test reached for the app's own database");
      },
      close: (): Promise<void> => Promise.reject(new Error("a test closed the app's own database")),
    };
    const other = { db: { label: "fake-db" } as const, close: vi.fn(() => Promise.resolve()) };
    const seen: unknown[] = [];
    const taskService = qd.defineService(task, {
      methods: taskDefaults,
      onStart: ({ db: started }) => {
        seen.push(started);
      },
    });
    const app = defineApp(qd, {
      name: "acme",
      database: own,
      services: [taskService],
      signIn: (given) => {
        seen.push(given.db);
        return signIn();
      },
      routes: (_express, running) => {
        seen.push(running.database.db);
      },
    });
    const running = await app.build({ database: other, logger });
    expect(seen).toEqual([other.db, other.db, other.db]);
    expect(running.database).toBe(other);
    await running.close();
    // It belongs to whoever handed it in
    expect(other.close).not.toHaveBeenCalled();
  });

  it("leaves no listener on the process, no timer behind, and reads no file", async () => {
    const readFile = vi.spyOn(process, "loadEnvFile");
    const listeners = (): unknown[] =>
      process.eventNames().map((name) => [name, process.listenerCount(name)]);
    const timers = (): number =>
      process.getActiveResourcesInfo().filter((resource) => resource === "Timeout").length;
    const before = [listeners(), timers()];
    const { app } = defined({ envFiles: [new URL("file:///none")] });
    const running = await app.build({ database, logger });
    expect(listeners()).toEqual(before[0]);
    await running.close();
    expect([listeners(), timers()]).toEqual(before);
    expect(readFile).not.toHaveBeenCalled();
  });

  it("rejects by the name of a service that can't start, and ends the others", async () => {
    const stored = vi.fn();
    const cause = new Error("no such file");
    const services = [
      qd.defineService(task, { methods: taskDefaults, onStart: () => stored }),
      qd.defineService(project, {
        methods: { get: { access: "public", handler: () => ({ id: "p1", name: "Books" }) } },
        onStart: () => Promise.reject(cause),
      }),
    ];
    const { app } = defined({ services: services });
    await expect(app.build({ database, logger })).rejects.toThrow(
      "projectService could not start: no such file",
    );
    expect(stored).toHaveBeenCalledOnce();
  });

  it("ends the services when the app's own routes can't be made", async () => {
    const stored = vi.fn();
    const services = [qd.defineService(task, { methods: taskDefaults, onStart: () => stored })];
    const { app } = defined({
      services: services,
      routes: () => Promise.reject(new Error("no key for the payments")),
    });
    await expect(app.build({ database, logger })).rejects.toThrow("no key for the payments");
    expect(stored).toHaveBeenCalledOnce();
  });

  it("rejects with all that is wrong with the settings it is built by", async () => {
    vi.stubEnv("CLIENT_URL", "app.example.com");
    vi.stubEnv("TRUST_PROXY", "true");
    const { app } = defined({ signIn: signIn({ with: ["google"] }) });
    await expect(app.build({ database, logger })).rejects.toThrow(
      [
        'CLIENT_URL must be a web address such as https://app.example.com, not "app.example.com"',
        "Nobody could sign in: it takes GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET",
        'TRUST_PROXY must be a number of proxy hops (1 behind one proxy, 0 or false for none), not "true"',
      ].join("\n"),
    );
  });

  it("says when it believes a proxy that no setting named", async () => {
    await served();
    vi.stubEnv("TRUST_PROXY", "1");
    await served();
    const said = logger.at("info").filter(({ message }) => message.startsWith("TRUST_PROXY"));
    expect(said).toMatchObject([
      { message: expect.stringContaining("trusting 1 proxy, since API_URL is https") },
    ]);
  });
});

describe("what `server` leaves out", () => {
  type Options = ServerOptions<Services>;

  /** The options an app hands `createServer`. */
  async function optionsOf(
    server?: Definition["server"],
    more?: Partial<Definition>,
    hasNoLimits = false,
  ) {
    const seen: Options[] = [];
    const spying: typeof qd = {
      ...qd,
      createServer: (options) => {
        seen.push(options as unknown as Options);
        return qd.createServer(options);
      },
    };
    const app = defineApp(spying, {
      name: "acme",
      database,
      services: [qd.defineService(task, { methods: taskDefaults })],
      signIn: signIn(),
      ...(server !== undefined && { server }),
      ...more,
    } as Definition);
    const built = { database, logger, ...(hasNoLimits && { [NO_LIMITS]: true }) };
    await (await app.build(built)).close();
    return seen[0] as Options;
  }

  it("counts by person, spares agents, limits HTTP, and tells of slow methods", async () => {
    expect(await optionsOf()).toMatchObject({
      rateLimit: { keyBy: "principal", exemptKinds: ["agent"] },
      http: { rateLimit: expect.any(Function) },
      callStats: { top: 200 },
      stallWatchdog: true,
      auth: { serviceAccessSource: { model: "user", column: "serviceAccess" } },
    });
  });

  it("stays when only a part of it is said", async () => {
    const mine = vi.fn();
    const options = await optionsOf({
      peers: true,
      rateLimit: { maxRequests: 50, exemptKinds: [] },
      http: { path: "/calls" },
      callStats: { everyMs: 5000 },
    });
    expect(options).toMatchObject({
      peers: true,
      rateLimit: { maxRequests: 50, keyBy: "principal", exemptKinds: [] },
      http: { path: "/calls", rateLimit: expect.any(Function) },
      callStats: { everyMs: 5000, top: 200 },
      stallWatchdog: true,
    });
    const own = await optionsOf({
      rateLimit: { keyGenerator: () => "all" },
      http: { rateLimit: mine },
      stallWatchdog: { maxMs: 100 },
      callStats: true,
    });
    expect(own).toMatchObject({
      rateLimit: { keyGenerator: expect.any(Function), keyBy: undefined },
      stallWatchdog: { maxMs: 100 },
      callStats: { top: 200 },
    });
    expect((own.http as { rateLimit: unknown }).rateLimit).toBe(mine);
  });

  it("goes when `server` says no to it", async () => {
    const none = { rateLimit: false, http: false, callStats: false, stallWatchdog: false } as const;
    expect(await optionsOf(none)).toMatchObject(none);
  });

  it("is all but the limits in a browser test, where everybody has one address", async () => {
    const mine = { rateLimit: { maxRequests: 50 }, http: { path: "/calls", rateLimit: vi.fn() } };
    expect(await optionsOf(mine, undefined, true)).toMatchObject({
      rateLimit: false,
      http: { path: "/calls", rateLimit: undefined },
      callStats: { top: 200 },
      stallWatchdog: true,
    });
    expect(await optionsOf({ http: false }, undefined, true)).toMatchObject({ http: false });
  });

  it("leaves the grants where the app keeps them", async () => {
    const grantsIn = { model: "member", column: "rights" };
    const { auth } = await optionsOf(undefined, { signIn: signIn({ grantsIn }) });
    expect(auth?.serviceAccessSource).toEqual(grantsIn);
  });
});
