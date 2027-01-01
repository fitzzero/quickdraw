// An app with a push service says so once, among its services. Its server then
// serves what a service worker asks for, behind the app's own rules for other
// addresses, and looks at the keys before it starts. An app without one keeps
// its addresses and its settings to itself. What an agent gets of it is in
// `mcp.test.ts`, and what the routes do in `../kits/push/routes.test.ts`.

import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../test/prisma/generated/client";
import { issueSession } from "../auth";
import { push } from "../index";
import {
  pushContract,
  pushTests,
  qd,
  subscriptionOf,
  type Types,
} from "../kits/push/__tests__/fixture";
import type { AnyService } from "../service";
import { definedBy, NO_LIMITS } from "./app";
import { defineApp } from "./index";
import { appProblems } from "./problems";
import { Refusal } from "./refusal";

const t = pushTests();

const WEB = "https://app.example.com";

const KEYS = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"];

beforeEach(() => {
  for (const name of [...KEYS, "COOKIE_DOMAIN", "EXTRA_ALLOWED_ORIGINS", "TRUST_PROXY"]) {
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv("CLIENT_URL", WEB);
  vi.stubEnv("API_URL", "https://api.example.com");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** A client that nobody may look at yet. */
const closed = new Proxy(
  {},
  {
    get: () => {
      throw new Error("somebody looked at a client before the app was started");
    },
  },
);

const appWith = (services: readonly AnyService[]) =>
  defineApp(qd, {
    name: "acme",
    database: {
      db: closed as Types["db"],
      prisma: closed as PrismaClient,
      close: () => Promise.resolve(),
    },
    services: services as never,
    signIn: { with: ["demo"] },
  });

/** The push service, as an app that says no more than this has it. */
const ours = () => qd.defineService(pushContract, push.service(pushContract));
const withTransport = () =>
  qd.defineService(pushContract, push.service(pushContract, { transport: t.transport }));

async function start(services: readonly AnyService[], more: object = {}) {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: () => logger,
  };
  const { db, prisma } = t.h();
  const database = { db, prisma, close: () => Promise.resolve() };
  const app = await appWith(services).build({ database, logger, ...more });
  t.end(() => app.close());
  const { httpServer } = app.server;
  await new Promise<void>((resolve) => {
    httpServer.listen(0, "127.0.0.1", resolve);
  });
  return { ...app, url: `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}` };
}

describe("an app with a push service", () => {
  it("has the service worker's text, for the pages at their own address", async () => {
    const { url } = await start([withTransport()]);
    const worker = await fetch(`${url}/api/push/sw.js`);
    expect(worker.status).toBe(200);
    expect(worker.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(await worker.text()).toBe(push.workerScript());
    // All else stays for the server's own address
    const health = await fetch(`${url}/health`);
    expect(health.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  });

  it("lets a service worker renew, as whoever is signed in there", async () => {
    const { url, keys } = await start([withTransport()]);
    const { token } = await issueSession(keys, "ada", { provider: "demo" });
    const address = `${url}/api/push/resubscribe`;
    const asked = await fetch(address, {
      method: "OPTIONS",
      headers: {
        origin: WEB,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    expect(asked.status).toBe(204);
    expect(Object.fromEntries(asked.headers)).toMatchObject({
      "access-control-allow-origin": WEB,
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": "content-type",
    });
    const headers = { "content-type": "application/json", cookie: `__Host-session=${token}` };
    const body = JSON.stringify({ ...subscriptionOf("new"), expirationTime: null });
    const renewed = await fetch(address, {
      method: "POST",
      headers: { ...headers, origin: WEB },
      body,
    });
    expect(await renewed.json()).toEqual({ success: true });
    expect(await t.h().prisma.pushSubscription.findMany()).toMatchObject([{ userId: "ada" }]);
    const elsewhere = await fetch(address, {
      method: "POST",
      headers: { ...headers, origin: "https://evil.example.com" },
      body,
    });
    expect(elsewhere.status).toBe(403);
  });

  it("counts who renews, but in a browser test", async () => {
    const headers = { origin: WEB, "content-type": "application/json" };
    const statuses = async (more?: object): Promise<number[]> => {
      const { url } = await start([withTransport()], more);
      const replies = await Promise.all(
        Array.from({ length: 25 }, () =>
          fetch(`${url}/api/push/resubscribe`, { method: "POST", headers }),
        ),
      );
      return [...new Set(replies.map(({ status }) => status))].sort();
    };
    expect(await statuses()).toEqual([401, 429]);
    expect(await statuses({ [NO_LIMITS]: true })).toEqual([401]);
  });

  it("starts with all of its keys, or with none of them", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "p");
    vi.stubEnv("VAPID_PRIVATE_KEY", "k");
    const said = "VAPID_SUBJECT is missing: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are set";
    const { definition } = definedBy(appWith([ours()]), "a test");
    const database = { db: t.h().db, close: () => Promise.resolve() };
    // Said with whatever else is wrong, before anything is opened
    expect(
      appProblems(
        { ...definition, database, problems: [() => "no shelf"] },
        () => ({ with: ["demo"] }),
        [],
      ),
    ).toEqual([said, "no shelf"]);
    const refused = start([ours()]);
    await expect(refused).rejects.toBeInstanceOf(Refusal);
    await expect(refused).rejects.toMatchObject({ reasons: [said] });
  });

  it("needs no keys when it sends in a way of its own", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "p");
    const { url } = await start([withTransport()]);
    expect((await fetch(`${url}/api/push/sw.js`)).status).toBe(200);
  });

  it("looks at no client as it's defined", () => {
    expect(() => appWith([ours()])).not.toThrow();
  });
});

describe("an app without one", () => {
  it("has settings and addresses of these names to itself", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "p");
    const { url } = await start([]);
    expect((await fetch(`${url}/api/push/sw.js`)).status).toBe(404);
  });
});
