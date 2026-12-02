// What a socket passes before it is served (RFC 0003 section 8.1): the
// protocol check, authentication with `loadServiceAccess`, and the socket
// rate limiter answering in each protocol's reply shape.

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  defineContract,
  isAuthenticationRefused,
  isAuthenticationUnavailable,
  isProtocolMismatch,
  PROTOCOL_VERSION,
  query,
  QuickdrawError,
} from "../../index";
import {
  alice,
  bob,
  captureLogger,
  db,
  granted,
  qd,
  task,
  taskDefaults,
  type AppPrincipal,
} from "../__tests__/fixtures";
import {
  applyRateLimitMiddleware,
  createRateLimiter,
  initQuickdraw,
  type PipelineOptions,
  type ServerOnlyOptions,
} from "../index";
import { call, trustingAuth, transportHarness, v5Auth } from "./__tests__/harness";
import { createProbe } from "./__tests__/probe";

const harness = transportHarness();

async function serve(extra: ServerOnlyOptions<AppPrincipal> & PipelineOptions = {}) {
  const logger = captureLogger();
  const { server, url } = await harness.start({
    services: [qd.defineService(task, { methods: taskDefaults }), createProbe().service],
    db,
    logger,
    auth: trustingAuth,
    ...extra,
  });
  return { server, url, logger };
}

async function refusal(url: string, auth: Record<string, unknown> | undefined) {
  const opened = harness.open(url, auth);
  const error: unknown = await opened.connected.then(
    () => {
      throw new Error("the connection was accepted");
    },
    (reason: unknown) => reason,
  );
  return error as Error & { readonly data?: unknown };
}

describe("the protocol check", () => {
  it.each([
    ["no auth.qd (a 4.x client)", { token: "t" }],
    ["no auth at all", undefined],
    ["another protocol", { qd: { protocol: 4, client: "4.1.0" } }],
    ["a malformed qd", { qd: { protocol: "5" } }],
  ])("refuses %s with PROTOCOL_MISMATCH when legacyWire is off", async (_label, auth) => {
    const { url } = await serve();
    const error = await refusal(url, auth);
    expect(error.message).toBe("This server speaks quickdraw protocol 5");
    expect(error.data).toEqual({ code: "PROTOCOL_MISMATCH", expected: PROTOCOL_VERSION });
    expect(isProtocolMismatch(error.data)).toBe(true);
  });

  it("still refuses another protocol when legacyWire is on", async () => {
    const { url } = await serve({ legacyWire: true });
    const error = await refusal(url, { qd: { protocol: 6, client: "6.0.0" } });
    expect(isProtocolMismatch(error.data)).toBe(true);
  });
});

describe("authentication", () => {
  const who = defineContract("whoService", {
    methods: { whoami: query({ input: z.undefined(), output: z.unknown() }) },
  });

  it("accepts a bare user id, and loads the grants a principal does not carry", async () => {
    const loadServiceAccess = vi.fn((userId: string) =>
      Promise.resolve(userId === "carol" ? { whoService: "Moderate" as const } : null),
    );
    const app = initQuickdraw();
    const whoService = app.defineService(who, {
      methods: { whoami: { access: "authenticated", handler: ({ ctx }) => ctx.principal } },
    });
    const { url } = await harness.start({
      services: [whoService],
      logger: captureLogger(),
      auth: {
        authenticate: ({ auth, transport, headers }) => {
          expect(transport).toBe("socket");
          expect(headers.host).toMatch(/^127\.0\.0\.1:/);
          if (typeof auth.token === "string") {
            return auth.token;
          }
          return (auth.principal as AppPrincipal | undefined) ?? null;
        },
        loadServiceAccess,
      },
    });
    const whoami = async (auth: Record<string, unknown>) => {
      const opened = harness.open(url, auth);
      await opened.hello;
      return call(opened.socket, { id: 1, s: "whoService", m: "whoami" });
    };
    const qdAuth = v5Auth(null);
    expect(await whoami({ ...qdAuth, token: "carol" })).toEqual({
      ok: true,
      d: { userId: "carol", serviceAccess: { whoService: "Moderate" } },
    });
    expect(await whoami({ ...qdAuth, token: "dave" })).toEqual({
      ok: true,
      d: { userId: "dave", serviceAccess: {} },
    });
    const carrying = granted(alice, { whoService: "Read" });
    expect(await whoami(v5Auth(carrying))).toEqual({ ok: true, d: carrying });
    expect(loadServiceAccess.mock.calls).toEqual([["carol"], ["dave"]]);
  });

  it("refuses with INTERNAL, logged at error, when authenticating fails without a refusal", async () => {
    const { url, logger } = await serve({
      auth: {
        authenticate: ({ auth }) => {
          if (auth.token === "throw") {
            throw new Error("the session store is down");
          }
          if (auth.token === "grants") {
            return { userId: "carol", kind: "user" } as AppPrincipal;
          }
          return { kind: "user" } as unknown as AppPrincipal;
        },
        loadServiceAccess: () => {
          throw new Error("the database is down");
        },
      },
    });
    // a store that failed, grants that could not be loaded, and a principal without a userId
    for (const error of [
      await refusal(url, { ...v5Auth(null), token: "throw" }),
      await refusal(url, { ...v5Auth(null), token: "grants" }),
      await refusal(url, v5Auth(null)),
    ]) {
      expect(error.message).toBe("Authentication failed");
      expect(error.data).toEqual({ code: "INTERNAL" });
      expect(isAuthenticationUnavailable(error.data)).toBe(true);
      expect(isAuthenticationRefused(error.data)).toBe(false);
      expect(isProtocolMismatch(error.data)).toBe(false);
    }
    expect(logger.at("error").map((entry) => entry.message)).toEqual([
      "Socket authentication failed",
      "Socket authentication failed",
      "Socket authentication failed",
    ]);
  });

  it("refuses with UNAUTHENTICATED, logged at debug, what authenticate refuses on purpose", async () => {
    const { url, logger } = await serve({
      auth: {
        authenticate: ({ auth }) => {
          throw auth.token === "forbidden"
            ? new QuickdrawError("FORBIDDEN", "This page may not connect")
            : new QuickdrawError("UNAUTHENTICATED", "The session was revoked");
        },
      },
    });
    for (const token of ["revoked", "forbidden"]) {
      const error = await refusal(url, { ...v5Auth(null), token });
      expect(error.message).toBe("Authentication failed");
      expect(error.data).toEqual({ code: "UNAUTHENTICATED" });
      expect(isAuthenticationRefused(error.data)).toBe(true);
      expect(isAuthenticationUnavailable(error.data)).toBe(false);
    }
    expect(logger.at("error")).toEqual([]);
    expect(logger.at("debug")).toEqual([
      expect.objectContaining({
        message: "Socket authentication failed",
        meta: expect.objectContaining({
          error: expect.objectContaining({ message: "The session was revoked" }),
        }),
      }),
      expect.objectContaining({
        message: "Socket authentication failed",
        meta: expect.objectContaining({
          error: expect.objectContaining({ message: "This page may not connect" }),
        }),
      }),
    ]);
  });

  it("serves a socket anonymously when authenticate returns nothing, or there is none", async () => {
    for (const auth of [trustingAuth, undefined]) {
      const { url } = await serve({ auth });
      const opened = harness.open(url, v5Auth(null));
      await opened.hello;
      expect(
        await call(opened.socket, { id: 1, s: "probeService", m: "echo", i: { text: "x" } }),
      ).toMatchObject({ ok: true, d: { userId: null } });
    }
  });
});

describe("the socket rate limiter", () => {
  it("allows 600 events per minute per socket by default, then answers RATE_LIMITED", async () => {
    expect(createRateLimiter().options).toMatchObject({ maxRequests: 600, windowMs: 60_000 });
    const { url } = await serve();
    const opened = harness.open(url, v5Auth(alice));
    await opened.hello;
    const { socket } = opened;
    // Calls without an acknowledgement are counted, then ignored by the transport.
    for (let id = 0; id < 599; id += 1) {
      socket.emit("qd:call", { id, s: "taskService", m: "get", i: { id: "t1" } });
    }
    const get = (id: number) => call(socket, { id, s: "taskService", m: "get", i: { id: "t1" } });
    expect(await get(600)).toMatchObject({ ok: true });
    expect(await get(601)).toMatchObject({ ok: false, e: { code: "RATE_LIMITED" } });
  });

  it("answers a v5 call over the limit with RATE_LIMITED, and never counts qd:cancel", async () => {
    const { url } = await serve({ rateLimit: { maxRequests: 2, windowMs: 60_000 } });
    const opened = harness.open(url, v5Auth(alice));
    await opened.hello;
    const { socket } = opened;
    for (let index = 0; index < 5; index += 1) {
      socket.emit("qd:cancel", { id: index });
    }
    const get = (id: number) => call(socket, { id, s: "taskService", m: "get", i: { id: "t1" } });
    expect(await get(1)).toMatchObject({ ok: true });
    expect(await get(2)).toMatchObject({ ok: true });
    expect(await get(3)).toEqual({
      ok: false,
      e: {
        code: "RATE_LIMITED",
        message: "Rate limit exceeded",
        data: { retryAfterMs: expect.any(Number) },
      },
    });
  });

  it("lets an event named with a number through, and the socket stays served", async () => {
    const { url } = await serve({ rateLimit: { maxRequests: 5, windowMs: 60_000 } });
    const opened = harness.open(url, v5Auth(alice));
    await opened.hello;
    const { socket } = opened;
    // Socket.IO accepts a number as an event name. Before the guard the limiter
    // called `startsWith` on it and the throw took the server process down.
    socket.emit(42 as unknown as string, "x");
    socket.emit(7 as unknown as string, "y", () => undefined);
    expect(await call(socket, { id: 1, s: "taskService", m: "get", i: { id: "t1" } })).toEqual({
      ok: true,
      d: expect.objectContaining({ id: "t1" }),
    });
    expect(socket.connected).toBe(true);
  });

  it("with keyBy principal, gives each signed-in user one budget across their sockets and methods", async () => {
    const { url } = await serve({
      rateLimit: { maxRequests: 3, windowMs: 60_000, keyBy: "principal" },
    });
    const open = async (principal: AppPrincipal | null) => {
      const opened = harness.open(url, v5Auth(principal));
      await opened.hello;
      return opened.socket;
    };
    const [first, second, other] = [await open(alice), await open(alice), await open(bob)];
    const get = (socket: typeof first, id: number) =>
      call(socket, { id, s: "taskService", m: "get", i: { id: "t1" } });
    const echo = (socket: typeof first, id: number) =>
      call(socket, { id, s: "probeService", m: "echo", i: { text: "x" } });
    expect(await get(first, 1)).toMatchObject({ ok: true });
    expect(await echo(second, 2)).toMatchObject({ ok: true });
    expect(await echo(first, 3)).toMatchObject({ ok: true });
    const limited = (await get(second, 4)) as { readonly e: { readonly data: unknown } };
    expect(limited).toEqual({
      ok: false,
      e: {
        code: "RATE_LIMITED",
        message: "Rate limit exceeded",
        data: { retryAfterMs: expect.any(Number) },
      },
    });
    expect((limited.e.data as { readonly retryAfterMs: number }).retryAfterMs).toBeGreaterThan(0);
    // Another user has a budget of their own.
    for (let id = 5; id < 8; id += 1) {
      expect(await get(other, id)).toMatchObject({ ok: true });
    }
    expect(await get(other, 8)).toMatchObject({ ok: false, e: { code: "RATE_LIMITED" } });
    // Anonymous sockets keep one budget each.
    const [anonymous, stranger] = [await open(null), await open(null)];
    for (let id = 9; id < 12; id += 1) {
      expect(await echo(anonymous, id)).toMatchObject({ ok: true });
    }
    expect(await echo(anonymous, 12)).toMatchObject({ ok: false, e: { code: "RATE_LIMITED" } });
    expect(await echo(stranger, 13)).toMatchObject({ ok: true });
  });

  it("never counts a socket whose principal's kind is in exemptKinds", async () => {
    const { url, logger } = await serve({
      rateLimit: { maxRequests: 3, windowMs: 60_000, exemptKinds: ["agent"] },
    });
    const agent = harness.open(url, v5Auth({ userId: "runner-1", kind: "agent" }));
    const user = harness.open(url, v5Auth(alice));
    await Promise.all([agent.hello, user.hello]);
    const get = (socket: typeof agent.socket, id: number) =>
      call(socket, { id, s: "taskService", m: "get", i: { id: "t1" } });
    for (let id = 0; id < 40; id += 1) {
      expect(await get(agent.socket, id)).toMatchObject({ ok: true });
    }
    for (let id = 0; id < 3; id += 1) {
      expect(await get(user.socket, id)).toMatchObject({ ok: true });
    }
    expect(await get(user.socket, 3)).toMatchObject({ ok: false, e: { code: "RATE_LIMITED" } });
    const refusals = logger
      .at("warn")
      .filter((entry) => entry.message.startsWith("Rate limit exceeded"));
    expect(refusals).toEqual([
      expect.objectContaining({ message: expect.stringContaining(user.socket.id ?? "") }),
    ]);
  });

  it("gives skip the typed socket, so an app may pass its own trusted sockets", async () => {
    const seen: (AppPrincipal | null)[] = [];
    const { url } = await serve({
      rateLimit: {
        maxRequests: 1,
        windowMs: 60_000,
        skip: (_eventName, _args, socket) => {
          seen.push(socket.data.principal);
          return socket.data.principal?.claims?.trusted === true;
        },
      },
    });
    const trusted: AppPrincipal = { userId: "ci", kind: "user", claims: { trusted: true } };
    const opened = harness.open(url, v5Auth(trusted));
    await opened.hello;
    for (let id = 0; id < 5; id += 1) {
      expect(
        await call(opened.socket, { id, s: "taskService", m: "get", i: { id: "t1" } }),
      ).toMatchObject({ ok: true });
    }
    expect(seen[0]).toEqual(trusted);
  });

  it("answers in protocol 5's shape when applyRateLimitMiddleware is attached on its own", async () => {
    const { server, url } = await serve({ rateLimit: false });
    const limiter = createRateLimiter({ maxRequests: 1, windowMs: 60_000 });
    applyRateLimitMiddleware(server.io, limiter, { logger: captureLogger() });
    const opened = harness.open(url, v5Auth(alice));
    const errors: unknown[] = [];
    opened.socket.on("error", (error: unknown) => errors.push(error));
    await opened.hello;
    const get = (id: number) =>
      call(opened.socket, { id, s: "taskService", m: "get", i: { id: "t1" } });
    expect(await get(1)).toMatchObject({ ok: true });
    expect(await get(2)).toEqual({
      ok: false,
      e: {
        code: "RATE_LIMITED",
        message: "Rate limit exceeded",
        data: { retryAfterMs: expect.any(Number) },
      },
    });
    expect(errors).toEqual([]);
  });

  it("can be turned off", async () => {
    const { url } = await serve({ rateLimit: false });
    const opened = harness.open(url, v5Auth(alice));
    await opened.hello;
    for (let id = 0; id < 120; id += 1) {
      opened.socket.emit("qd:call", { id, s: "taskService", m: "get", i: { id: "t1" } });
    }
    expect(
      await call(opened.socket, { id: 500, s: "taskService", m: "get", i: { id: "t1" } }),
    ).toMatchObject({ ok: true });
  });
});
