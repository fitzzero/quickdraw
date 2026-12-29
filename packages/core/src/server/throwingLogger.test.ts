// A logger that throws at every entry, given in every place that takes one:
// the server goes on. An error in a timer, or a rejection nobody hears, ends a
// process, and here it fails the run ("Unhandled errors"). `setupRedisAdapter`
// and `tryDecrypt` have theirs beside them, `trackPrisma` its own in
// `../prisma/trackPrisma.test.ts`.

import { createServer as createHttpServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { Server } from "socket.io";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerMockOAuthProvider } from "./auth/mock";
import {
  createAuthRoutes,
  createMemorySessionStore,
  guest,
  requireSession,
  type SessionRequest,
} from "./auth/index";
import {
  alice,
  db,
  deferred,
  qd,
  task,
  taskDefaults,
  taskRow,
  throwingLogger,
  tick,
} from "./__tests__/fixtures";
import {
  applyRateLimitMiddleware,
  createDispatcher,
  createHttpRouter,
  createRateLimiter,
  createServer,
  type PipelineOptions,
  type QuickdrawIo,
} from "./index";
import { createMcpHttpRouter, createMcpRegistry, createMcpStdioServer } from "./mcp/index";
import { peeredCluster } from "./transports/__tests__/harness";
import { createWriteTracker } from "./uow/unitOfWork";

const SECRET = "a-test-secret-of-at-least-thirty-two-characters";

const taskService = qd.defineService(task, { methods: taskDefaults });
const services = [taskService];

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

const stops: (() => unknown)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) {
    await stop();
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** Serves `listener` on a free port, and returns its URL. */
async function served(listener: RequestListener): Promise<string> {
  const server = createHttpServer(listener);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  stops.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("a server whose logger throws", () => {
  it("lives on after the stall watchdog's warning, which a timer logs", async () => {
    const logger = throwingLogger();
    const server = createServer({
      services,
      db,
      http: false,
      logger,
      // It logs as the server starts.
      rateLimit: false,
      stallWatchdog: { intervalMs: 1_000, maxMs: 100 },
    });
    stops.push(server.close);
    await tick(50);
    const until = performance.now() + 400;
    while (performance.now() < until) {
      // Nothing else runs meanwhile.
    }
    await vi.waitFor(
      () => {
        expect(logger.tried.filter((entry) => entry.startsWith("The event loop"))).not.toEqual([]);
      },
      { timeout: 5_000 },
    );
    expect(await server.dispatcher.caller(alice).taskService.count({ projectId: "p1" })).toBe(0);
  });

  it("lives on after a hook that rejected, and one that threw", async () => {
    const logger = throwingLogger();
    const hooks = [
      () => Promise.reject(new Error("metrics down")),
      () => {
        throw new Error("metrics down");
      },
    ] as const;
    for (const onCall of hooks) {
      const { caller } = createDispatcher({ services, db, logger, onCall });
      expect(await caller(alice).taskService.count({ projectId: "p1" })).toBe(0);
    }
    await tick(5);
    const threw = logger.tried.filter((entry) => entry.startsWith("onCall threw"));
    expect(threw).toHaveLength(2);
  });

  /** A dispatcher whose batches of live updates go to `flush`. */
  function flushing(flush: () => Promise<void>, options: PipelineOptions = {}) {
    const logger = throwingLogger();
    const tracker = createWriteTracker({ development: false });
    const dispatcher = createDispatcher({
      services,
      db,
      logger,
      unitOfWork: tracker.unitOfWork,
      flushSink: { flush },
      ...options,
    });
    const run = () =>
      dispatcher.run((ctx) => {
        ctx.log.info("saving");
        tracker.record([{ model: "task", id: "t1", op: "update", fields: ["title"] }]);
        return "saved";
      });
    return { logger, run };
  }

  it("resolves qd.run after a slow batch, and after a sink that failed", async () => {
    const slow = flushing(() => tick(40), { slowMs: 10 });
    await expect(slow.run()).resolves.toBe("saved");
    expect(slow.logger.tried).toEqual([
      "saving",
      expect.stringMatching(/^The live updates of a write outside any call took \d+ ms/),
    ]);
    const failed = flushing(() => Promise.reject(new Error("socket gone")));
    await expect(failed.run()).resolves.toBe("saved");
    expect(failed.logger.tried).toContain("A flush sink failed; the response was already sent");
  });

  it("answers a call whose handler logs, and lets its background work end", async () => {
    const logger = throwingLogger();
    const done = deferred();
    const service = qd.defineService(task, {
      methods: {
        ...taskDefaults,
        get: {
          access: "public",
          rowless: true,
          handler: ({ ctx }) => {
            ctx.log.info("reading");
            // As a push that is sent after the reply.
            void Promise.reject(new Error("push failed")).catch((error: unknown) => {
              ctx.log.error("Pushing failed", { error: String(error) });
              done.resolve();
            });
            return taskRow();
          },
        },
      },
    });
    const { caller } = createDispatcher({ services: [service], db, logger });
    expect(await caller(alice).taskService.get({ id: "t1" })).toEqual(taskRow());
    await done.promise;
    expect(logger.tried).toEqual(expect.arrayContaining(["reading", "Pushing failed"]));
  });

  it("leaves its degraded state once every node answers again", async () => {
    const { adapter, servers } = peeredCluster();
    let answering = false;
    const otherNode = {
      _onServerSideEmit(packet: unknown[]) {
        const answer = packet.at(-1);
        if (answering && typeof answer === "function") {
          (answer as (reply: true) => void)(true);
        }
      },
    };
    servers.push({ sockets: otherNode } as unknown as QuickdrawIo);
    const logger = throwingLogger();
    const server = createServer({
      services,
      db,
      http: false,
      logger,
      rateLimit: false,
      socket: { adapter },
      cluster: { timeoutMs: 20 },
      auth: { loadServiceAccess: () => ({}) },
    });
    stops.push(server.close);
    await server.access.refresh("alice");
    expect(logger.tried.join("\n")).toContain("A node did not answer a broadcast in time");
    answering = true;
    // The probe goes out every second.
    await vi.waitFor(
      () => {
        expect(logger.tried.join("\n")).toContain("Every node answers broadcasts again");
      },
      { timeout: 5_000 },
    );
  });
});

describe("a logger that throws, given to", () => {
  const authenticate = (): never => {
    throw new Error("the session store is down");
  };
  const registryWith = (logger: ReturnType<typeof throwingLogger>) =>
    createMcpRegistry({
      services,
      dispatcher: createDispatcher({ services, db, logger: throwingLogger() }),
      logger,
      principal: authenticate,
    });

  it("createHttpRouter: a failed call is answered", async () => {
    const logger = throwingLogger();
    const dispatcher = createDispatcher({ services, db, logger: throwingLogger() });
    const url = await served(createHttpRouter({ dispatcher, logger, auth: { authenticate } }));
    const response = await fetch(`${url}/qd/taskService/count`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(500);
    expect(logger.tried).toContain("HTTP authentication failed");
  });

  it("createMcpRegistry: a failed call resolves with its error", async () => {
    const logger = throwingLogger();
    const request = { transport: "stdio", sessionId: "s1" } as const;
    expect(
      await registryWith(logger).callMethod("taskService", "count", {}, { request }),
    ).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    expect(logger.tried).toContain("MCP authentication failed");
  });

  it("createMcpHttpRouter: a refused page is answered", async () => {
    const logger = throwingLogger();
    const registry = registryWith(throwingLogger());
    const url = await served(createMcpHttpRouter({ registry, logger }));
    const response = await fetch(`${url}/mcp/tools`, { headers: { origin: "https://evil.test" } });
    expect(response.status).toBe(403);
    expect(logger.tried).toEqual(["An MCP HTTP request was refused"]);
  });

  it("createMcpStdioServer: a broken stream ends its session", async () => {
    const logger = throwingLogger();
    const output = new PassThrough();
    const server = createMcpStdioServer({
      registry: registryWith(throwingLogger()),
      name: "test",
      version: "1.0.0",
      input: new PassThrough(),
      output,
      logger,
    });
    output.destroy(new Error("the client is gone"));
    await server.closed;
    expect(logger.tried).toEqual(["The MCP stdio stream failed; the session ends"]);
  });

  it("applyRateLimitMiddleware: the limiter is on", () => {
    const logger = throwingLogger();
    const io = new Server();
    applyRateLimitMiddleware(io, createRateLimiter(), { logger });
    expect(io.listenerCount("connection")).toBe(1);
    expect(logger.tried).toHaveLength(1);
  });

  it("createAuthRoutes: the routes are made", () => {
    const logger = throwingLogger();
    const routes = createAuthRoutes({
      providers: [guest({ createUser: () => "u1" })],
      sessions: createMemorySessionStore(),
      jwtSecret: SECRET,
      onLogin: () => "u1",
      // Only this machine reaches it, which is warned about.
      publicUrl: "http://localhost:4000",
      allowedOrigins: ["https://app.quickdraw.dev"],
      logger,
    });
    expect(routes).toBeTypeOf("function");
    expect(logger.tried).toHaveLength(1);
  });

  it("registerMockOAuthProvider: the provider is mounted", () => {
    vi.stubEnv("ENABLE_MOCK_OAUTH", "true");
    const logger = throwingLogger();
    const router = { get: vi.fn(), post: vi.fn() };
    expect(
      registerMockOAuthProvider(router, { listUsers: () => Promise.resolve([]), logger }),
    ).toBe(true);
    expect(logger.tried).toHaveLength(1);
  });

  it("requireSession: a cookie it has no origins for is refused", async () => {
    const logger = throwingLogger();
    const check = requireSession(
      { sessions: createMemorySessionStore(), jwtSecret: SECRET },
      { logger },
    );
    const url = await served((req, res) => {
      check(req as SessionRequest, res, () => {
        res.statusCode = 500;
        res.end();
      });
    });
    const response = await fetch(url, {
      headers: { cookie: "session=x", origin: "http://app.test" },
    });
    expect(response.status).toBe(403);
    expect(logger.tried).toHaveLength(1);
  });
});
