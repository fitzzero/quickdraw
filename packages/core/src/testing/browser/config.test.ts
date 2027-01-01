// What `browserTests` makes of what an app says, where it looks for what an
// app doesn't say, and what ends with a run.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import nodeModule from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { buildConfig, PRINTS_PORT } from "./buildConfig";
import { applyEnv, freePort, webUrl } from "./env";
import globalSetup from "./globalSetup";
import { appIn, databaseIn, findDatabase, moduleUrl, seedFrom } from "./modules";
import type { BrowserTestsOptions } from "./types";

const OWN = { globalSetup: "/core/setup.js", watchdog: "file:///core/watchdog.js" };

let root: string;
const at = (path: string): string => join(root, path);
const urlAt = (path: string): string => pathToFileURL(at(path)).href;

function write(files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), text);
  }
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "quickdraw-browser-")));
  write({
    "package.json": '{ "workspaces": ["apps/*", "packages/*"] }',
    "packages/db/src/testing.ts": "",
    "apps/api/src/app.ts": "",
    "apps/web/package.json": "{}",
    "apps/web/node_modules/.bin/start-web": "",
    "apps/browser-tests/package.json": "{}",
  });
});
afterEach(() => {
  rmSync(root, { recursive: true });
  vi.unstubAllEnvs();
});

const config = (options: Partial<BrowserTestsOptions> = {}, folder = "apps/browser-tests") =>
  buildConfig({ app: "../api/src/app.ts", web: "start-web", ...options }, at(folder), OWN);

/** The web server of a config. */
function webServer(...args: Parameters<typeof config>) {
  const server = config(...args).webServer;
  if (server === undefined || Array.isArray(server)) {
    throw new Error("one web server");
  }
  return server;
}

describe("the config", () => {
  it("has the app, its database and two screens out of two lines", () => {
    expect(config()).toMatchObject({
      testDir: "./tests",
      fullyParallel: true,
      globalSetup: [OWN.globalSetup],
      projects: [
        { name: "desk", use: { viewport: { width: 1280, height: 800 } } },
        {
          name: "phone",
          use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
        },
      ],
      use: {
        qdBrowserWorker: {
          appUrl: urlAt("apps/api/src/app.ts"),
          databaseUrl: urlAt("packages/db/src/testing.ts"),
          apiUrl: "http://localhost:4000",
          env: {},
        },
      },
    });
  });

  it("takes whatever else Playwright's does, and hands it none of its own", () => {
    const made = config({
      testDir: "./e2e",
      retries: 2,
      globalSetup: "./mine.ts",
      use: { locale: "de-DE" },
      screens: [{ name: "wall", viewport: { width: 3840, height: 2160 } }],
    });
    expect(made).toMatchObject({
      testDir: "./e2e",
      retries: 2,
      globalSetup: [OWN.globalSetup, "./mine.ts"],
      projects: [{ name: "wall", use: { viewport: { width: 3840, height: 2160 } } }],
      use: { locale: "de-DE", timezoneId: "UTC" },
    });
    expect(Object.keys(made)).not.toEqual(expect.arrayContaining(["app"]));
    for (const name of ["app", "web", "database", "seed", "apiUrl", "env", "screens", "rootDir"]) {
      expect(made).not.toHaveProperty(name);
    }
    expect(config({ projects: [{ name: "one" }] }).projects).toEqual([{ name: "one" }]);
  });

  it("refuses an address of the API that no browser can be led from", () => {
    expect(() => config({ apiUrl: "https://api.example.com" })).toThrow(
      "`apiUrl` is an http address",
    );
    expect(() => config({ apiUrl: "localhost:4000" })).toThrow("`apiUrl` is an http address");
  });
});

describe("the web server", () => {
  it("runs beside the tests' folder, on a free port, with what it has installed", () => {
    vi.stubEnv("NODE_OPTIONS", "--no-deprecation");
    const server = webServer();
    expect(server).toMatchObject({
      command: "start-web",
      cwd: at("apps/web"),
      wait: { stdout: PRINTS_PORT },
      env: {
        PORT: "0",
        NODE_OPTIONS: "--no-deprecation --import=file:///core/watchdog.js",
        QD_BROWSER_PARENT_PID: String(process.pid),
      },
    });
    expect(server.env?.PATH?.split(delimiter)[0]).toBe(at("apps/web/node_modules/.bin"));
    expect(server.env?.PATH).toContain(process.env.PATH);
  });

  it("runs in the config's folder when that has the app, or where the config says", () => {
    write({ "apps/shop/src/page.ts": "", "apps/shop/testing.ts": "" });
    expect(webServer({}, "apps/shop").cwd).toBe(at("apps/shop"));
    expect(webServer({ web: { command: "x", cwd: "../api" } }).cwd).toBe(at("apps/api"));
  });

  it("has a port of its own when the config names one", () => {
    vi.stubEnv("QD_WEB_PORT", undefined);
    const web = { command: "start-web", port: 3100, env: { A: "b" }, reuseExistingServer: true };
    const server = webServer({ web });
    expect(server).toMatchObject({
      url: "http://localhost:3100",
      reuseExistingServer: true,
      env: { PORT: "3100", A: "b" },
    });
    expect(server).not.toHaveProperty("wait");
    expect(webUrl()).toBe("http://localhost:3100");
  });

  it.each([
    ["quickdraw-ui 2.4.0 sends the app at http://localhost:41234", "41234"],
    ["   - Local:        http://localhost:41234", "41234"],
    ["[wrangler:info] Ready on http://localhost:41234", "41234"],
    ["Listening on http://127.0.0.1:41234/", "41234"],
    ["  Local:   http://localhost:\u001B[1m41234\u001B[22m/", "41234"],
    ["http://localhost:", undefined],
  ])("is where it prints: %s", (line, port) => {
    expect(PRINTS_PORT.exec(line)?.groups?.qd_web_port).toBe(port);
  });
});

describe("where a module is", () => {
  const url = (name: string): string => moduleUrl(name, at("apps/browser-tests"), "app");

  it("is a file, by the name that an import has for it", () => {
    write({ "apps/api/src/db/index.ts": "", "apps/browser-tests/app.js": "" });
    for (const name of ["../api/src/app.ts", "../api/src/app.js", "../api/src/app"]) {
      expect(url(name)).toBe(urlAt("apps/api/src/app.ts"));
    }
    expect(url(urlAt("apps/api/src/app.ts"))).toBe(urlAt("apps/api/src/app.ts"));
    expect(url("../api/src/db")).toBe(urlAt("apps/api/src/db/index.ts"));
    expect(url("app.js")).toBe(urlAt("apps/browser-tests/app.js"));
  });

  it("is a package's export, which may be there for an import alone", () => {
    write({
      "node_modules/@acme/db/package.json":
        '{ "name": "@acme/db", "exports": { "./testing": { "types": "./x.d.ts", "import": "./src/testing.ts" } } }',
      "node_modules/@acme/db/src/testing.ts": "",
    });
    expect(url("@acme/db/testing")).toBe(urlAt("node_modules/@acme/db/src/testing.ts"));
  });

  it("is what an import would get, also once somebody has hooks, as Playwright does", () => {
    write({
      "node_modules/@acme/db/package.json": `{ "name": "@acme/db", "exports": {
        "./testing": { "import": "./testing.mjs" },
        "./both": { "import": "./both.mjs", "require": "./both.cjs" },
        "./old": { "require": "./old.cjs" } } }`,
      ...Object.fromEntries(
        ["testing.mjs", "both.mjs", "both.cjs", "old.cjs"].map((file) => [
          `node_modules/@acme/db/${file}`,
          "",
        ]),
      ),
    });
    const hook = nodeModule.registerHooks({
      resolve: (specifier, context, next) => next(specifier, context),
    });
    try {
      expect(url("@acme/db/testing")).toBe(urlAt("node_modules/@acme/db/testing.mjs"));
      expect(url("@acme/db/both")).toBe(urlAt("node_modules/@acme/db/both.mjs"));
      // There is no other
      expect(url("@acme/db/old")).toBe(urlAt("node_modules/@acme/db/old.cjs"));
      expect(() => url("@acme/db/none")).toThrow("nothing is there");
    } finally {
      hook.deregister();
    }
  });

  it("is said when nothing is there", () => {
    expect(() => url("../api/src/main.ts")).toThrow(
      '`app` is "../api/src/main.ts", and nothing is there',
    );
    expect(() => url("@acme/none")).toThrow('`app` is "@acme/none", and nothing is there');
  });

  it("is found for the database in the workspace, else beside the config", () => {
    const folder = at("apps/browser-tests");
    expect(findDatabase(folder)).toBe(urlAt("packages/db/src/testing.ts"));
    rmSync(at("packages/db"), { recursive: true });
    expect(() => findDatabase(folder)).toThrow("say in `database`");
    write({ "apps/browser-tests/testing.ts": "" });
    expect(findDatabase(folder)).toBe(urlAt("apps/browser-tests/testing.ts"));
  });
});

describe("what a module exports", () => {
  const url = "file:///acme/testing.ts";
  const database = { db: {}, close: () => Promise.resolve() };

  it("is the database by one of its names", () => {
    expect(databaseIn({ database }, url)).toBe(database);
    expect(databaseIn({ database: undefined, testDatabase: database }, url)).toBe(database);
    expect(databaseIn({ default: database }, url)).toBe(database);
    expect(() => databaseIn({ db: {}, setup: {} }, url)).toThrow("has to export `database`");
  });

  it("is an app that defineApp made", () => {
    expect(() => appIn({ app: {} }, url)).toThrow(
      "/acme/testing.ts has to export `app`: it takes an app that defineApp made",
    );
  });

  it("is the seed: a function, one of the database's module, or a module of its own", async () => {
    const seedDemo = (): string => "demo";
    write({ "seed.mjs": 'export const seed = () => "mine";', "none.mjs": "" });
    expect(await seedFrom(undefined, {})).toBeUndefined();
    expect(await seedFrom(seedDemo, {})).toBe(seedDemo);
    expect(await seedFrom("seedDemo", { seedDemo })).toBe(seedDemo);
    expect((await seedFrom(new URL(urlAt("seed.mjs")), {}))?.(null, null)).toBe("mine");
    await expect(seedFrom("seedDemo", {})).rejects.toThrow("exports no such function");
    await expect(seedFrom(new URL(urlAt("none.mjs")), {})).rejects.toThrow("the function `seed`");
  });

  it("is looked for where a seed's name says", () => {
    write({ "apps/browser-tests/rows.ts": "" });
    const seedOf = (seed: string): unknown => config({ seed }).use?.qdBrowserWorker?.seed;
    expect(seedOf("seedDemo")).toBe("seedDemo");
    expect(String(seedOf("./rows.ts"))).toBe(urlAt("apps/browser-tests/rows.ts"));
  });
});

describe("a worker's settings", () => {
  it("are those of a test, then what was set, then what the config says", () => {
    for (const name of ["JWT_SECRET", "LOG_LEVEL", "ENABLE_MOCK_OAUTH", "NODE_ENV", "API_URL"]) {
      vi.stubEnv(name, undefined);
    }
    vi.stubEnv("TEST_DATABASE_URL", "postgres://somebody");
    vi.stubEnv("LOG_LEVEL", "debug");
    vi.stubEnv("BACKEND_PORT", "4000");
    vi.stubEnv("CLIENT_URL", "https://acme.example");
    vi.stubEnv("ADMIN_EMAILS", "ada@example.com");
    vi.stubEnv("QD_WEB_PORT", "3111");
    applyEnv(
      { port: 23_456, apiUrl: "http://localhost:4000" },
      { ENABLE_MOCK_OAUTH: "false", ADMIN_EMAILS: undefined },
    );
    expect(process.env).toMatchObject({
      NODE_ENV: "test",
      LOG_LEVEL: "debug",
      BACKEND_PORT: "23456",
      API_URL: "http://localhost:4000",
      CLIENT_URL: "http://localhost:3111",
      ENABLE_MOCK_OAUTH: "false",
    });
    expect(process.env.JWT_SECRET?.length).toBeGreaterThanOrEqual(32);
    expect(process.env).not.toHaveProperty("TEST_DATABASE_URL");
    expect(process.env).not.toHaveProperty("ADMIN_EMAILS");
  });

  it("have a port that no other worker of the run looks for", async () => {
    vi.stubEnv("TEST_PARALLEL_INDEX", "7");
    const port = await freePort();
    expect(port % 100).toBe(7);
    expect(port).toBeGreaterThanOrEqual(20_000);
    expect(port).toBeLessThan(30_000);
  });
});

describe("the set-up of a run", () => {
  /** A database's module that writes down its settings, as it loads and as it's set up. */
  const recorder = (): string => `import { appendFileSync } from "node:fs";
    const record = () =>
      appendFileSync(${JSON.stringify(at("log"))}, JSON.stringify(process.env) + "\\n");
    record();
    export const database = { db: {}, close() {}, async setup() { record(); } };`;
  const recorded = (): unknown[] =>
    readFileSync(at("log"), "utf8")
      .trim()
      .split("\n")
      .map((line): unknown => JSON.parse(line));
  const project = (env = {}) => ({
    use: {
      qdBrowserWorker: { databaseUrl: urlAt("db.mjs"), apiUrl: "http://localhost:4000", env },
    },
  });

  it("migrates each database once, and never a real one", async () => {
    vi.stubEnv("TEST_DATABASE_URL", "postgres://somebody");
    write({ "db.mjs": recorder() });
    await globalSetup({ projects: [project(), project(), { use: {} }] } as never);
    expect(recorded()).toHaveLength(2);
    expect(recorded()[1]).not.toHaveProperty("TEST_DATABASE_URL");
  });

  it("loads the database with a worker's settings, and leaves none of them to the workers", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("LOG_LEVEL", "debug");
    vi.stubEnv("JWT_SECRET", undefined);
    vi.stubEnv("ENABLE_MOCK_OAUTH", undefined);
    write({ "db.mjs": recorder() });
    const before = { ...process.env };
    await globalSetup({ projects: [project({ OWN: "yes", LOG_LEVEL: "warn" })] } as never);
    const [loaded, setUp] = recorded();
    expect(loaded).toMatchObject({
      NODE_ENV: "test",
      OWN: "yes",
      LOG_LEVEL: "warn",
      ENABLE_MOCK_OAUTH: "true",
      API_URL: "http://localhost:4000",
      BACKEND_PORT: "0",
    });
    expect(setUp).toEqual(loaded);
    expect(process.env).toEqual(before);
  });

  it("leaves none of them when the database fails, either", async () => {
    write({ "db.mjs": 'throw new Error("no " + process.env.OWN);' });
    await expect(globalSetup({ projects: [project({ OWN: "way" })] } as never)).rejects.toThrow(
      "no way",
    );
    expect(process.env).not.toHaveProperty("OWN");
  });
});

describe("the watchdog", () => {
  const isThere = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  const WATCHDOG = new URL("watchdog.ts", import.meta.url).href;
  const NODE = `"${process.execPath}"`;
  const STAYS = "setInterval(() => {}, 1000);";

  /**
   * Starts a run that starts `command` as Playwright does, and gives a function that kills it.
   * Nobody asks how the run ended, so it stays as a zombie, unless the shell before it `waits`.
   * All of them hold one pipe, which closes once the last of them has ended: where nobody reaps
   * orphans, a look at their pids would still find them.
   */
  async function startRun(command: string, { waits = false, imports = [WATCHDOG] } = {}) {
    const nodeOptions = imports.map((url) => `--import=${url}`).join(" ");
    write({
      "run.mjs": `import { spawn } from "node:child_process";
        console.log(process.pid);
        const env = { ...process.env, NODE_OPTIONS: ${JSON.stringify(nodeOptions)},
          QD_BROWSER_PARENT_PID: String(process.pid) };
        spawn(${JSON.stringify(command)}, { shell: true, stdio: "inherit", env }); ${STAYS}`,
      // A server that starts another process, as a package's script does
      "web.mjs": `import { spawn } from "node:child_process";
        spawn(process.execPath, ["server.mjs"], { stdio: "inherit" }); ${STAYS}`,
      "server.mjs": `console.log("ready"); ${STAYS}`,
    });
    // `sleep` takes the shell's place, and never asks about a child
    const line = `${NODE} run.mjs & ${waits ? "wait; " : ""}exec sleep 60 >/dev/null`;
    const holder = spawn("sh", ["-c", line], {
      cwd: root,
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    // It leads the group that all the others are in
    onTestFinished(() => {
      process.kill(-Number(holder.pid), "SIGKILL");
    });
    let output = "";
    let isClosed = false;
    holder.stdout.setEncoding("utf8").on("data", (text: string) => {
      output += text;
    });
    holder.stdout.once("close", () => {
      isClosed = true;
    });
    await vi.waitFor(() => {
      expect(output).toContain("ready");
    }, 10_000);
    const run = Number.parseInt(output, 10);
    return async () => {
      process.kill(run, "SIGKILL");
      // It looks once a second. The rest is for a busy computer
      await vi.waitFor(() => {
        expect(isClosed).toBe(true);
      }, 5000);
      return isThere(run) ? "a zombie" : "gone";
    };
  }

  it("ends the web server with the run, through whatever stands between", async () => {
    const kill = await startRun(`${NODE} web.mjs; true`, { waits: true });
    expect(await kill()).toBe("gone");
  }, 20_000);

  it.runIf(process.platform === "linux")(
    "ends it also when nobody reaps the run",
    async () => {
      const kill = await startRun(`${NODE} web.mjs; true`);
      expect(await kill()).toBe("a zombie");
    },
    20_000,
  );

  it("ends what the run itself started, where no file says what a process does", async () => {
    write({
      "noProc.mjs": `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
        const read = fs.readFileSync;
        fs.readFileSync = (path, ...rest) => {
          if (String(path).startsWith("/proc/")) throw new Error("not here");
          return read(path, ...rest);
        };
        syncBuiltinESMExports();`,
    });
    const kill = await startRun(`exec ${NODE} server.mjs`, {
      imports: [urlAt("noProc.mjs"), WATCHDOG],
    });
    expect(await kill()).toBe("a zombie");
  }, 20_000);

  it("leaves a server alone that outlives its launcher, while the run goes on", async () => {
    // Ready only once the watchdog has looked without the launcher
    write({ "late.mjs": `setTimeout(() => console.log("ready"), 1500); ${STAYS}` });
    const kill = await startRun(`${NODE} late.mjs & sleep 0.5`, { waits: true });
    expect(await kill()).toBe("gone");
  }, 20_000);
});
