// An app's start and its end, each in a process of its own: the fixture apps
// (`__tests__/shelfApp.ts`, and `peopleApp.ts` with `APP=people`) write a line
// for each thing that happens, and these tests read what came after what. The
// refusals were in the quickdraw template (`apps/api/src/__tests__/boot.test.ts`).

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { tick } from "../__tests__/fixtures";

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const CHILD = resolve(PACKAGE, "src/server/app/__tests__/startChild.ts");

/** `node --import tsx` compiles the server's sources: seconds, on a busy machine more. */
const TIMEOUT_MS = 45_000;

const folder = mkdtempSync(join(tmpdir(), "qd-start-"));

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** Writes a file into the tests' folder; gives its address. */
function file(name: string, text: string): string {
  const path = join(folder, name);
  writeFileSync(path, text);
  return pathToFileURL(path).href;
}

/** Every setting that production needs. */
const PRODUCTION = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://boot:boot@127.0.0.1:1/boot",
  JWT_SECRET: "a-boot-test-secret-of-at-least-32-characters",
  CLIENT_URL: "https://app.example.com",
  API_URL: "https://api.example.com",
  ENCRYPTION_KEY: "0".repeat(64),
  GOOGLE_CLIENT_ID: "id",
  GOOGLE_CLIENT_SECRET: "secret",
};
/** Its app has Google and the demo. */
const NOBODY = "Nobody could sign in: it takes GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET";
const DEVELOPMENT = { NODE_ENV: "development", PORT: "0" };

/** An app in a process of its own, with `env` for all its settings. */
function start(env: Record<string, string>, ...flags: string[]) {
  const child = spawn(process.execPath, [...flags, "--import", "tsx", CHILD], {
    cwd: PACKAGE,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const read = (text: string): void => {
    output += text;
  };
  child.stdout.setEncoding("utf8").on("data", read);
  child.stderr.setEncoding("utf8").on("data", read);
  const ended = new Promise<number | string | null>((done) => {
    child.on("close", (code, signal) => {
      done(code ?? signal);
    });
  });
  const says = (text: string): Promise<void> =>
    vi.waitFor(() => expect(output).toContain(text), { timeout: TIMEOUT_MS, interval: 10 });
  return {
    says,
    /** What it wrote so far. */
    output: () => output,
    /** Resolves with its code, or the signal it died of. */
    ended,
    tell: (signal: NodeJS.Signals) => child.kill(signal),
    /** Resolves with its address, once its port is open. */
    async address(): Promise<string> {
      await says("API running at");
      return /API running at (\S+)/.exec(output)?.[1] ?? "";
    },
  };
}

/** The reasons an app gives for not starting, once it has ended with 1. */
async function refusals(env: Record<string, string>, ...flags: string[]): Promise<string[]> {
  const app = start(env, ...flags);
  expect(await app.ended).toBe(1);
  expect(app.output()).not.toContain("API running at");
  return [...app.output().matchAll(/(?:\[error\]: |"message":")(.+?) — refusing to start/g)].map(
    ([, reason = ""]) => reason,
  );
}

/** Those of `texts` that are in `output`, in the order in which they are there. */
function inOrder(output: string, texts: readonly string[]): string[] {
  return texts
    .filter((text) => output.includes(text))
    .sort((one, other) => output.indexOf(one) - output.indexOf(other));
}

describe.concurrent("an app doesn't start", { timeout: TIMEOUT_MS }, () => {
  it.each<[what: string, env: Record<string, string>, reasons: unknown[]]>([
    [
      "without production's settings when NODE_ENV is unset",
      {},
      [
        "Missing required environment variables: DATABASE_URL, JWT_SECRET, CLIENT_URL, API_URL, ENCRYPTION_KEY",
        NOBODY,
      ],
    ],
    [
      "in production when only the demo could sign anybody in",
      { ...PRODUCTION, GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" },
      [NOBODY],
    ],
    [
      "with a development sign-in under NODE_ENV staging",
      { ...PRODUCTION, NODE_ENV: "staging", ENABLE_MOCK_OAUTH: "true" },
      ["ENABLE_MOCK_OAUTH=true needs NODE_ENV=development (NODE_ENV is staging)"],
    ],
    [
      "with a default grant above Read in production",
      { ...PRODUCTION, SERVICE_DEFAULT_ACCESS: "shelfService:Admin" },
      [
        "SERVICE_DEFAULT_ACCESS gives every signed-in user shelfService:Admin: outside development and test the highest default is Read",
      ],
    ],
    [
      "for a web app on another machine without API_URL, in development too",
      { ...DEVELOPMENT, CLIENT_URL: "https://app.example.com" },
      [expect.stringMatching(/^API_URL is required: CLIENT_URL is https:\/\/app/)],
    ],
    [
      "when a service can't",
      { ...DEVELOPMENT, SHELF_START: "fails" },
      ["shelfService could not start: the shelf is broken"],
    ],
  ])("%s", async (_what, env, reasons) => {
    expect(await refusals(env)).toEqual(reasons);
  });

  it("and says all that is wrong at once, the database's and its own too", async () => {
    expect(
      await refusals({
        ...DEVELOPMENT,
        TRUST_PROXY: "true",
        ENCRYPTION_KEY: "not-a-key",
        GOOGLE_CLIENT_SECRET: "secret",
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318",
        OTEL_TRACES_SAMPLER_ARG: "10%",
        DB_QUERY_TIMEOUT_MS: "20s",
        SHELVES: "many",
      }),
    ).toEqual([
      "ENCRYPTION_KEY must be 64 hex characters (32 bytes: openssl rand -hex 32)",
      'TRUST_PROXY must be a number of proxy hops (1 behind one proxy, 0 or false for none), not "true"',
      "GOOGLE_CLIENT_ID is missing: GOOGLE_CLIENT_SECRET is set",
      'OTEL_TRACES_SAMPLER_ARG must be a number from 0 to 1, not "10%"',
      'DB_QUERY_TIMEOUT_MS is no number: "20s"',
      "SHELVES must be a number",
    ]);
  });

  it("on a port that somebody else has, and ends its services", async () => {
    const other = createServer();
    await new Promise<void>((done) => {
      other.listen(0, "0.0.0.0", done);
    });
    const { port } = other.address() as AddressInfo;
    const app = start({ ...DEVELOPMENT, PORT: String(port) });
    expect(await app.ended).toBe(1);
    other.close();
    const steps = [
      "the shelf is up",
      "the shelf is stored",
      "EADDRINUSE",
      "the database is closed",
    ];
    expect(inOrder(app.output(), [...steps].reverse())).toEqual(steps);
    expect(app.output()).toContain(`0.0.0.0:${port} — refusing to start`);
  });

  it("and leaves a database alone that it never opened", async () => {
    const app = start({ ...DEVELOPMENT, SHELVES: "many" });
    expect(await app.ended).toBe(1);
    expect(app.output()).not.toContain("the database is closed");
  });
});

describe.concurrent("an app that leaves its sign-in to quickdraw", { timeout: TIMEOUT_MS }, () => {
  const PEOPLE = { APP: "people" };
  const NO_SESSION =
    "The Prisma schema has no model Session. Add it, or give signIn sessions of the app's own";

  it("starts over its tables, and deletes the sessions there that are over", async () => {
    const app = start({ ...DEVELOPMENT, ...PEOPLE, DATABASE: "here", ENABLE_MOCK_OAUTH: "true" });
    const url = await app.address();
    expect(await (await fetch(`${url}/auth/providers`)).json()).toMatchObject({
      providers: [{ id: "mock" }],
    });
    await app.says('Deleted expired sessions {"count":1}');
    app.tell("SIGTERM");
    expect(await app.ended).toBe(0);
  });

  it("doesn't start without one of them, and closes the database that it opened to look", async () => {
    const app = start({ ...PRODUCTION, ...PEOPLE, LACKS: "Session" });
    expect(await app.ended).toBe(1);
    const steps = ["a client opens", `${NO_SESSION} — refusing to start`, "the database is closed"];
    expect(inOrder(app.output(), [...steps].reverse())).toEqual(steps);
  });

  it("waits only a moment for a database that doesn't close", async () => {
    const env = { ...PRODUCTION, ...PEOPLE, LACKS: "Session", DATABASE_END: "60000" };
    const app = start(env);
    expect(await app.ended).toBe(1);
    expect(app.output()).toContain("the database closes");
    expect(app.output()).not.toContain("the database is closed");
  });

  it("opens no database while a setting is missing", async () => {
    const { DATABASE_URL: _url, ...unset } = PRODUCTION;
    const app = start({ ...unset, ...PEOPLE, LACKS: "Session" });
    expect(await app.ended).toBe(1);
    expect(app.output()).toContain("Missing required environment variables: DATABASE_URL — ");
    expect(app.output().match(/refusing to start/g)).toHaveLength(1);
    expect(app.output()).not.toMatch(/a client opens|the database closes/);
  });

  it("says in development, too, that DATABASE_URL is missing", async () => {
    expect(await refusals({ ...DEVELOPMENT, ...PEOPLE })).toEqual([
      "DATABASE_URL environment variable is not set",
    ]);
  });
});

describe.concurrent("an app that starts", { timeout: TIMEOUT_MS }, () => {
  it("opens its port only once its services have started", async () => {
    // A port that was free a moment ago
    const probe = createServer();
    await new Promise<void>((done) => {
      probe.listen(0, "0.0.0.0", done);
    });
    const { port } = probe.address() as AddressInfo;
    await new Promise((done) => {
      probe.close(done);
    });
    const url = `http://127.0.0.1:${port}/health`;
    const app = start({ ...DEVELOPMENT, BACKEND_PORT: String(port), SHELF_START: "700" });
    // `createServer` has come and gone by then
    await app.says("Rate limiting enabled");
    await expect(fetch(url)).rejects.toThrow();
    expect(app.output()).not.toContain("the shelf is up");
    expect(await app.address()).toBe(`http://localhost:${port}`);
    expect(app.output().indexOf("the shelf is up")).toBeLessThan(
      app.output().indexOf("API running at"),
    );
    expect((await fetch(url)).status).toBe(200);
    app.tell("SIGTERM");
    expect(await app.ended).toBe(0);
  });

  it("deletes the sessions that are over, and goes on when it can't", async () => {
    const [clean, broken] = [start(DEVELOPMENT), start({ ...DEVELOPMENT, SESSIONS: "fail" })];
    await clean.says('Deleted expired sessions {"count":1}');
    await broken.says("Session cleanup failed");
    expect((await fetch(`${await broken.address()}/health`)).status).toBe(200);
    for (const app of [clean, broken]) {
      app.tell("SIGINT");
      expect(await app.ended).toBe(0);
    }
  });

  it("reads its files with settings, the first one first, over nothing that is set", async () => {
    const first = file("first.env", "SHELF_NAME=first\nSHELF_COLOR=first\nLOG_LEVEL=debug");
    const second = file("second.env", "SHELF_NAME=second\nSHELF_SIZE=second\nPORT=0");
    const files = { FIRST_FILE: first, SECOND_FILE: second, SHELF_COLOR: "set" };
    const app = start({ NODE_ENV: "development", ...files });
    // The logger was made before any of them was read
    await app.says('[debug]: its settings {"name":"first","color":"set","size":"second"}');
    await app.address();
    app.tell("SIGTERM");
    expect(await app.ended).toBe(0);

    const own = { DOTENV_CONFIG_PATH: join(folder, "own.env") };
    file("own.env", "SHELF_NAME=own\nLOG_LEVEL=debug\nPORT=0");
    const only = start({ NODE_ENV: "development", ...files, ...own });
    await only.says('[debug]: its settings {"name":"own","color":"set"}');
    await only.address();
    only.tell("SIGTERM");
    expect(await only.ended).toBe(0);
  });
});

/** Which packages for traces a process loads: it says each of them. */
const SAYS_WHAT_IT_LOADS = file(
  "says-what-it-loads.mjs",
  `import { registerHooks } from "node:module";
  registerHooks({
    load(url, context, next) {
      const [, name] = /node_modules\\/(@opentelemetry\\/[^/]+|@prisma\\/instrumentation)\\//.exec(url) ?? [];
      if (name) console.log("loads " + name);
      return next(url, context);
    },
  });`,
);

/** Two of them are not installed, as far as an app can see. */
const LACKS_TWO = file(
  "lacks-two.mjs",
  `import { registerHooks } from "node:module";
  const lacks = ["@opentelemetry/resources", "@prisma/instrumentation"];
  registerHooks({
    resolve(specifier, context, next) {
      if (lacks.includes(specifier) && context.parentURL.includes("/server/app/")) {
        throw Object.assign(new Error("Cannot find package"), { code: "ERR_MODULE_NOT_FOUND" });
      }
      return next(specifier, context);
    },
  });`,
);

describe.concurrent("traces", { timeout: TIMEOUT_MS }, () => {
  it("load what they need only when they are on", async () => {
    const loads = async (env: Record<string, string>): Promise<string[]> => {
      const flags = ["--import", SAYS_WHAT_IT_LOADS];
      // It ends by itself, at a check that comes after the traces
      const app = start({ ...DEVELOPMENT, SHELVES: "many", ...env }, ...flags);
      expect(await app.ended).toBe(1);
      const loaded = [...app.output().matchAll(/^loads (.+)$/gm)].map(([, name = ""]) => name);
      return [...new Set(loaded)];
    };
    const [off, on] = await Promise.all([
      loads({}),
      loads({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318" }),
    ]);
    expect(off).toEqual([]);
    expect(on).toEqual(
      expect.arrayContaining([
        "@opentelemetry/exporter-trace-otlp-proto",
        "@opentelemetry/resources",
        "@opentelemetry/sdk-trace-node",
        "@prisma/instrumentation",
      ]),
    );
  });

  it("name the packages that are missing, beside all else that is wrong", async () => {
    const env = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318", SHELVES: "many" };
    expect(await refusals({ ...DEVELOPMENT, ...env }, "--import", LACKS_TWO)).toEqual([
      "OTEL_EXPORTER_OTLP_ENDPOINT is set, and traces need packages that are not installed. Add @opentelemetry/resources @prisma/instrumentation",
      "SHELVES must be a number",
    ]);
  });
});

describe.concurrent("an app that is told to stop", { timeout: TIMEOUT_MS }, () => {
  it("stores, sends its last traces, closes the database, in this order, and says 0", async () => {
    let atArrival = "";
    // A backend that takes its time, so the next thing would show if nobody waited
    const backend: Server = createServer((req, res) => {
      req.resume().on("end", () => {
        void tick(300).then(() => {
          atArrival = app.output();
          res.end();
        });
      });
    });
    await new Promise<void>((done) => {
      backend.listen(0, "127.0.0.1", done);
    });
    const { port } = backend.address() as AddressInfo;
    const app = start({
      ...DEVELOPMENT,
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`,
    });
    const url = `${await app.address()}/qd/shelfService/count`;
    const headers = { "content-type": "application/json" };
    expect((await fetch(url, { method: "POST", headers, body: "{}" })).status).toBe(200);
    app.tell("SIGTERM");
    expect(await app.ended).toBe(0);
    backend.close();
    const steps = ["SIGTERM: shutting down", "the shelf is stored", "the database is closed"];
    expect(inOrder(atArrival, steps)).toEqual(steps.slice(0, 2));
    expect(inOrder(app.output(), [...steps].reverse())).toEqual(steps);
  });

  it("does so once it can when it's only just starting", async () => {
    const app = start({ ...DEVELOPMENT, SHELF_START: "700" });
    await app.says("Rate limiting enabled");
    app.tell("SIGTERM");
    expect(await app.ended).toBe(0);
    const steps = [
      "SIGTERM: shutting down",
      "the shelf is up",
      "the shelf is stored",
      "the database is closed",
    ];
    expect(inOrder(app.output(), [...steps].reverse())).toEqual(steps);
  });

  it("ends at once when it's told twice", async () => {
    const app = start({ ...DEVELOPMENT, SHELF_START: "20000" });
    await app.says("Rate limiting enabled");
    app.tell("SIGINT");
    await app.says("SIGINT: shutting down");
    app.tell("SIGINT");
    expect(await app.ended).toBe("SIGINT");
  });

  it("closes the rest when one part can't be closed, and says 1", async () => {
    const app = start({ ...DEVELOPMENT, DATABASE_END: "fails", SHELF_END: "fails" });
    await app.address();
    app.tell("SIGTERM");
    expect(await app.ended).toBe(1);
    expect(app.output()).toContain("Closing the database failed");
    expect(app.output()).toContain("the shelf fell down");
  });
});
