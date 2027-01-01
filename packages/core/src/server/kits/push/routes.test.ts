// The push kit's two addresses on a real Express app: the service worker's text,
// and the renewal that it asks for, as whoever is signed in. What the worker
// does with the text is in `worker.test.ts`.

import type { AddressInfo } from "node:net";
import express from "express";
import { describe, expect, it, vi } from "vitest";
import { captureLogger } from "../../__tests__/fixtures";
import { createMemorySessionStore, issueSession } from "../../auth";
import { push, type PushRoutesOptions, type PushServiceOptions } from "../../index";
import { addressOf, pushContract, pushTests, qd, subscriptionOf } from "./__tests__/fixture";

const t = pushTests();

const APP = "https://app.example.com";
/** The web app on a developer's machine, whose cookie has the other name. */
const LOCAL = "http://localhost:3000";
const SECRET = "a-test-secret-of-at-least-thirty-two-characters";

interface Setup {
  readonly service?: PushServiceOptions;
  readonly routes?: Partial<PushRoutesOptions>;
  /** The app's own middleware, before the kit's. */
  readonly before?: express.RequestHandler[];
}

/** An app with the push service and its routes, where Ada is signed in. */
async function start({ service = {}, routes = {}, before = [express.json()] }: Setup = {}) {
  const logger = captureLogger();
  const app = express();
  for (const handler of before) {
    app.use(handler);
  }
  const server = qd.createServer({
    app,
    services: [
      qd.defineService(
        pushContract,
        push.service(pushContract, { transport: t.transport, ...service }),
      ),
    ],
    db: t.h().db,
    logger,
  });
  const keys = { sessions: createMemorySessionStore(), jwtSecret: SECRET };
  app.use(push.routes({ server, keys, allowedOrigins: [APP, LOCAL], logger, ...routes }));
  app.use((_req, res) => {
    res.status(404).json({ error: "somebody else's" });
  });
  await server.ready;
  await new Promise<void>((resolve) => {
    server.httpServer.listen(0, "127.0.0.1", resolve);
  });
  t.end(() => server.close());
  const url = `http://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}`;
  const { token, session } = await issueSession(keys, "ada", { provider: "google" });
  return {
    url,
    server,
    logger,
    keys,
    token,
    sessionId: session.id,
    /** What the service worker asks, with the cookie of whoever is signed in. */
    renew: (body: unknown, headers: Record<string, string | undefined> = {}, path = "/api/push") =>
      fetch(`${url}${path}/resubscribe`, {
        method: "POST",
        headers: Object.entries({
          "content-type": "application/json",
          cookie: `__Host-session=${token}`,
          origin: APP,
          ...headers,
        }).filter((header): header is [string, string] => header[1] !== undefined),
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
  };
}

const answerOf = async (response: Response) => ({
  status: response.status,
  ...((await response.json()) as { readonly error?: string }),
});

describe("GET /api/push/sw.js", () => {
  it("is the worker's text, which a page at another address may load", async () => {
    // What an app's server says of all its answers
    const protect: express.RequestHandler = (_req, res, next) => {
      res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
      next();
    };
    const { url } = await start({
      service: { icon: "/logo.png", badge: null },
      before: [protect],
    });
    const response = await fetch(`${url}/api/push/sw.js?v=1`);
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "application/javascript; charset=utf-8",
      "cross-origin-resource-policy": "cross-origin",
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
    });
    expect(await response.text()).toBe(push.workerScript({ icon: "/logo.png", badge: null }));
    expect((await fetch(`${url}/elsewhere`)).headers.get("cross-origin-resource-policy")).toBe(
      "same-origin",
    );
  });

  it("has no limit, and its address is the app's to choose", async () => {
    const { url, renew } = await start({ routes: { basePath: "/push" } });
    for (let n = 0; n < 70; n += 1) {
      const response = await fetch(`${url}/push/sw.js`);
      expect(response.status).toBe(200);
      await response.text();
    }
    const text = await (await fetch(`${url}/push/sw.js`)).text();
    expect(text).toContain('"resubscribePath":"/push/resubscribe"');
    expect(await answerOf(await renew(subscriptionOf("new"), {}, "/push"))).toEqual({
      status: 200,
      success: true,
    });
  });

  it("leaves every other address alone", async () => {
    const { url } = await start();
    const others = [
      fetch(`${url}/api/push`),
      fetch(`${url}/api/push/sw.js`, { method: "POST" }),
      fetch(`${url}/api/push/resubscribe`),
    ];
    for (const response of await Promise.all(others)) {
      expect(await answerOf(response)).toEqual({ status: 404, error: "somebody else's" });
    }
  });
});

describe("POST /api/push/resubscribe", () => {
  it.each<[string, express.RequestHandler[]]>([
    ["behind the app's JSON parser", [express.json()]],
    ["without one", []],
  ])("stores a browser's new address for whoever is signed in, %s", async (_what, before) => {
    const { renew, token } = await start({ before });
    const response = await renew(subscriptionOf("new"));
    expect(await answerOf(response)).toEqual({ status: 200, success: true });
    expect(response.headers.get("cache-control")).toBe("no-store");
    const others = {
      local: { cookie: `session=${token}`, origin: LOCAL },
      // A token does it too, from anywhere
      token: { cookie: undefined, origin: undefined, authorization: `Bearer ${token}` },
    };
    for (const [name, headers] of Object.entries(others)) {
      const answer = await answerOf(await renew(subscriptionOf(name), headers));
      expect(answer, name).toMatchObject({ status: 200 });
    }
    expect(
      await t.h().prisma.pushSubscription.findMany({ orderBy: { endpoint: "asc" } }),
    ).toMatchObject([
      { userId: "ada", ...subscriptionOf("local").keys },
      { userId: "ada", ...subscriptionOf("new").keys },
      { userId: "ada", ...subscriptionOf("token").keys },
    ]);
  });

  it.each<[string, Record<string, string | undefined>, number, string]>([
    ["nobody", { cookie: undefined }, 401, "UNAUTHENTICATED"],
    ["a cookie that is none", { cookie: "__Host-session=x" }, 401, "UNAUTHENTICATED"],
    // The token stands for somebody else than the cookie, and decides alone
    ["a bad token beside the cookie", { authorization: "Bearer x" }, 401, "UNAUTHENTICATED"],
    ["no token beside the cookie", { authorization: "Bearer" }, 401, "UNAUTHENTICATED"],
    ["a page elsewhere", { origin: "https://evil.example.com" }, 403, "FORBIDDEN"],
    [
      "a page elsewhere that hides its address",
      { origin: undefined, "sec-fetch-site": "cross-site" },
      403,
      "FORBIDDEN",
    ],
    ["a form", { "content-type": "text/plain" }, 400, "VALIDATION"],
  ])("refuses %s", async (_what, headers, status, error) => {
    const { renew } = await start();
    expect(await answerOf(await renew(subscriptionOf("new"), headers))).toMatchObject({
      status,
      error,
    });
    expect(await t.stored()).toEqual([]);
  });

  it("refuses a session that is over", async () => {
    const { renew, keys, sessionId } = await start();
    await keys.sessions.revoke(sessionId);
    expect(await answerOf(await renew(subscriptionOf("new")))).toMatchObject({
      status: 401,
      error: "UNAUTHENTICATED",
    });
  });

  it.each<[string, unknown]>([
    ["an address of no push service", { ...subscriptionOf("x"), endpoint: "https://127.0.0.1/" }],
    ["no subscription", {}],
    ["no JSON", "{"],
    ["nothing", ""],
    ["far too much", { ...subscriptionOf("x"), more: "x".repeat(10_000) }],
  ])("refuses %s", async (_what, body) => {
    const { renew } = await start({ before: [] });
    expect(await answerOf(await renew(body))).toMatchObject({ status: 400, error: "VALIDATION" });
    expect(await t.stored()).toEqual([]);
  });

  it("is the method's own check of who may: an agent never does", async () => {
    const { renew } = await start({
      routes: { loadPrincipal: (userId) => ({ userId, kind: "agent" }) },
    });
    expect(await answerOf(await renew(subscriptionOf("new")))).toMatchObject({
      status: 403,
      error: "FORBIDDEN",
    });
  });

  it("says no more than that something is wrong with the server", async () => {
    const { renew, logger } = await start();
    vi.spyOn(t.h().db.pushSubscription, "upsert").mockRejectedValueOnce(
      new Error(`no row for ${addressOf("new")}`),
    );
    expect(await answerOf(await renew(subscriptionOf("new")))).toEqual({
      status: 500,
      error: "INTERNAL",
      message: "Internal error",
    });
    const said = logger.at("error").map(({ message }) => message);
    expect(said).toContain("Renewing a push subscription failed");
  });

  it("takes twenty in a quarter of an hour from one address", async () => {
    const { renew } = await start();
    const statuses: number[] = [];
    for (let n = 0; n < 21; n += 1) {
      const response = await renew(subscriptionOf("new"));
      statuses.push(response.status);
      await response.text();
    }
    expect(statuses).toEqual([...Array.from({ length: 20 }, () => 200), 429]);
  });

  it("has the app's own limit, or none", async () => {
    const limit = vi.fn((_req: unknown, res: express.Response) => res.status(429).json({}));
    const limited = await start({ routes: { rateLimit: limit as never } });
    expect((await limited.renew(subscriptionOf("new"))).status).toBe(429);
    expect(await t.stored()).toEqual([]);
    const free = await start({ routes: { rateLimit: false } });
    for (let n = 0; n < 25; n += 1) {
      const response = await free.renew(subscriptionOf("new"));
      expect(response.status).toBe(200);
      await response.text();
    }
  });

  it("fails, and doesn't hang, when a limiter does", async () => {
    const rateLimit = (_req: never, _res: never, next: (error?: unknown) => void): void => {
      next(new Error("the store of the limits is gone"));
    };
    const { renew, logger } = await start({ routes: { rateLimit } });
    expect((await renew(subscriptionOf("new"))).status).toBe(500);
    expect(logger.at("error").at(-1)?.meta).toMatchObject({
      error: "the store of the limits is gone",
    });
  });
});

describe("push.routes", () => {
  it("needs a server with a push service", () => {
    const dispatcher = qd.createDispatcher({ services: [], db: t.h().db });
    const keys = { sessions: createMemorySessionStore(), jwtSecret: SECRET };
    expect(() => push.routes({ server: { dispatcher }, keys })).toThrow(
      "the server has no push service",
    );
  });
});
