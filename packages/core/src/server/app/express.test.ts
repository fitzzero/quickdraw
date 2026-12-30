// The Express app of a server, on Express 4 and 5: its headers and its answers
// to pages elsewhere, compared one by one with those of `helmet` and `cors`,
// which an app needed for them, and what a broken request and a broken route
// get.

import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureLogger, type CapturingLogger } from "../__tests__/fixtures";
import { createExpress, errorHandler, rawBodyOf, type ExpressOptions } from "./express";

/** Express 5, installed as the `express5` alias; its API matches Express 4's types here. */
const express5 = createRequire(import.meta.url)("express5") as typeof express;

const WEB = "https://app.example.com";
const EVIL = "https://evil.example.com";
const isAllowed = (origin: string | undefined): boolean => origin === undefined || origin === WEB;

const servers: Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
  vi.restoreAllMocks();
});

/** Serves `app` on a free port; gives its address. */
async function serve(app: Express): Promise<string> {
  const server = createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** An answer without what differs each time: the date, and the tag of a body that has the time in it. */
interface Answer {
  readonly status: number | undefined;
  readonly headers: IncomingMessage["headers"];
}

/** Asks by Node's own client, which sends any header, `Origin` included. */
function ask(url: string, method: string, headers: Record<string, string>): Promise<Answer> {
  return new Promise((resolve, reject) => {
    request(url, { method, headers }, (res) => {
      res.resume();
      const { date: _date, etag: _etag, ...rest } = res.headers;
      resolve({ status: res.statusCode, headers: rest });
    })
      .on("error", reject)
      .end();
  });
}

const OPTIONS: ExpressOptions = { trustProxy: false, isAllowed, version: "1.0.0" };

describe.each([
  ["Express 4", express],
  ["Express 5", express5],
])("the app on %s", (_name, make) => {
  /** What the template had in this place. */
  function theTemplates(): Express {
    const app = make();
    app.use(helmet());
    app.use(
      cors({
        origin: (origin, callback) => callback(null, isAllowed(origin)),
        credentials: true,
      }),
    );
    app.get("/health", (_req, res) => {
      res.json({ status: "ok", timestamp: new Date().toISOString() });
    });
    return app;
  }

  const headers = { "access-control-request-headers": "content-type,x-more" };
  it.each([
    ["GET", "/health", {}],
    ["GET", "/health", { origin: WEB }],
    ["GET", "/health", { origin: EVIL }],
    ["GET", "/nowhere", { origin: WEB }],
    ["HEAD", "/health", { origin: WEB }],
    ["OPTIONS", "/health", { origin: WEB, "access-control-request-method": "POST", ...headers }],
    ["OPTIONS", "/health", { origin: WEB, "access-control-request-method": "DELETE" }],
    ["OPTIONS", "/health", { origin: EVIL, "access-control-request-method": "POST", ...headers }],
    ["OPTIONS", "/health", {}],
    ["OPTIONS", "/nowhere", { origin: "null", "access-control-request-method": "POST" }],
  ])("answers %s %s with %j as helmet and cors do", async (method, path, sent) => {
    const [ours, theirs] = await Promise.all([
      serve(createExpress(OPTIONS, make)),
      serve(theTemplates()),
    ]);
    const answer = await ask(`${ours}${path}`, method, sent);
    expect(answer).toEqual(await ask(`${theirs}${path}`, method, sent));
    expect(answer.headers).toHaveProperty("content-security-policy");
    expect(answer.headers).not.toHaveProperty("x-powered-by");
  });

  it("says that it's there, and which build it is", async () => {
    const url = await serve(createExpress({ ...OPTIONS, version: "3f2a" }, make));
    const health = (await (await fetch(`${url}/health`)).json()) as { timestamp: string };
    expect(health).toEqual({ status: "ok", timestamp: expect.any(String) as unknown });
    expect(Date.now() - Date.parse(health.timestamp)).toBeLessThan(10_000);
    expect(await (await fetch(`${url}/api`)).json()).toEqual({
      message: "API is running",
      version: "3f2a",
    });
  });

  it("believes as many proxies as there are, and not what a caller says beyond them", async () => {
    const addressOf = async (trustProxy: number | false): Promise<unknown> => {
      const app = createExpress({ ...OPTIONS, trustProxy }, make);
      app.get("/who", (req, res) => {
        res.json(req.ip);
      });
      const url = await serve(app);
      const forwarded = { "x-forwarded-for": "6.6.6.6, 203.0.113.9" };
      return (await fetch(`${url}/who`, { headers: forwarded })).json();
    };
    expect(await addressOf(false)).toMatch(/127\.0\.0\.1$/);
    expect(await addressOf(1)).toBe("203.0.113.9");
  });

  it("reads JSON, a bare text too, and keeps it byte by byte for a signature", async () => {
    const app = createExpress(OPTIONS, make);
    app.post("/echo", (req, res) => {
      res.json({ body: req.body as unknown, raw: rawBodyOf(req)?.toString("utf8") });
    });
    app.get("/none", (req, res) => {
      res.json({ raw: rawBodyOf(req) ?? null });
    });
    const url = await serve(app);
    for (const raw of ['{ "a":  1.0 }', '"a text"', "12"]) {
      const answer = await fetch(`${url}/echo`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: raw,
      });
      expect(await answer.json()).toEqual({ body: JSON.parse(raw) as unknown, raw });
    }
    expect(await (await fetch(`${url}/none`)).json()).toEqual({ raw: null });
  });

  describe("the answer for errors", () => {
    let logger: CapturingLogger;
    let url: string;

    beforeEach(async () => {
      logger = captureLogger();
      const app = createExpress(OPTIONS, make);
      // Express's own handler is silent under "test"
      app.set("env", "development");
      app.post("/echo", (req, res) => {
        res.json(req.body);
      });
      app.get("/throws", () => {
        throw new Error("the database is at 10.0.0.1");
      });
      app.get("/teapot", (_req, _res, next) => {
        next(Object.assign(new Error("short and stout"), { status: 418 }));
      });
      app.get("/odd", (_req, _res, next) => {
        next({ statusCode: 200 });
      });
      app.get("/started", (_req, res, next) => {
        res.write("half an ans");
        next(new Error("lost the rest"));
      });
      app.use(errorHandler(logger));
      url = await serve(app);
    });

    /** Posts `body` as JSON to a route that takes it. */
    const post = (body: string): Promise<Response> =>
      fetch(`${url}/echo?code=secret`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });

    it("answers broken JSON with 400 and logs one info line, without the error's text", async () => {
      const onConsole = vi.spyOn(console, "error").mockReturnValue(undefined);
      const res = await post('{"password": hunter2');
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "Bad Request" });
      expect(logger.entries).toEqual([
        {
          level: "info",
          message: "Request refused",
          meta: { status: 400, method: "POST", path: "/echo" },
        },
      ]);
      expect(onConsole).not.toHaveBeenCalled();
    });

    it("answers a body over the limit with 413", async () => {
      const res = await post(JSON.stringify("x".repeat(101 * 1024)));
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ error: "Payload Too Large" });
      expect(logger.entries.map(({ level }) => level)).toEqual(["info"]);
    });

    it("answers a thrown error with 500 and logs one error line with its stack", async () => {
      const onConsole = vi.spyOn(console, "error").mockReturnValue(undefined);
      const res = await fetch(`${url}/throws`);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "Internal Server Error" });
      expect(logger.entries).toEqual([
        {
          level: "error",
          message: "Request failed",
          meta: {
            status: 500,
            method: "GET",
            path: "/throws",
            error: {
              name: "Error",
              message: "the database is at 10.0.0.1",
              stack: expect.stringContaining("express.test.ts") as unknown,
            },
          },
        },
      ]);
      expect(onConsole).not.toHaveBeenCalled();
    });

    it("takes the status of the error when it's one for an error", async () => {
      const teapot = await fetch(`${url}/teapot`);
      expect([teapot.status, await teapot.json()]).toEqual([418, { error: "I'm a Teapot" }]);
      expect((await fetch(`${url}/odd`)).status).toBe(500);
    });

    it("closes the connection when the answer has already begun", async () => {
      await expect(fetch(`${url}/started`).then((res) => res.text())).rejects.toThrow();
      expect(logger.at("error")).toHaveLength(1);
    });
  });

  it("takes a larger body when it's told to", async () => {
    const app = createExpress({ ...OPTIONS, maxBodyBytes: 200 * 1024 }, make);
    app.post("/size", (req, res) => {
      res.json((req.body as string).length);
    });
    const url = await serve(app);
    const answer = await fetch(`${url}/size`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("x".repeat(150 * 1024)),
    });
    expect(await answer.json()).toBe(150 * 1024);
  });
});
