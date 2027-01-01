// The whole of it, as an app has it: `playwright test` over `test/browser`.
// It's a process of its own, since vitest's `expect` and Playwright's can't
// be in one. The tests with a page run where Chromium is installed.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const PACKAGE = fileURLToPath(new URL("../../../", import.meta.url));
const PLAYWRIGHT = join(
  dirname(createRequire(import.meta.url).resolve("playwright/package.json")),
  "cli.js",
);

interface Ran {
  readonly code: number;
  readonly output: string;
}

/** Runs `node` with `args` in this package. */
async function node(args: readonly string[], env: NodeJS.ProcessEnv = {}): Promise<Ran> {
  const { VITEST: _vitest, NODE_ENV: _env, FORCE_COLOR: _color, ...rest } = process.env;
  return await new Promise((resolve) => {
    const options = { cwd: PACKAGE, env: { ...rest, ...env }, maxBuffer: 16 * 1024 * 1024 };
    execFile(process.execPath, args, options, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : Number(error.code ?? 1), output: stdout + stderr });
    });
  });
}

/** Runs these of the browser tests, with its files in a folder of its own. */
async function playwright(files: readonly string[], env: NodeJS.ProcessEnv = {}): Promise<Ran> {
  const output = mkdtempSync(join(tmpdir(), "quickdraw-browser-run-"));
  try {
    const args = ["test", "-c", "test/browser/playwright.config.ts", "--reporter=list"];
    return await node([PLAYWRIGHT, ...args, "--output", output, ...files], env);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}

/** Where Playwright looks for the browser without a window. */
async function hasChromium(): Promise<boolean> {
  const { output } = await node([PLAYWRIGHT, "install", "--dry-run", "--only-shell", "chromium"]);
  const places = [...output.matchAll(/Install location:\s+(.+)/g)].map(([, place = ""]) => place);
  const shell = places.find((place) => place.includes("chromium_headless_shell"));
  return shell !== undefined && existsSync(shell);
}

const isChromiumThere = await hasChromium();

describe("playwright test", () => {
  it("runs an app's server and its web app, each on a free port, over a fresh database", async () => {
    const { code, output } = await playwright(["server.spec"], {
      // Of vitest's tests alone
      TEST_DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
    });
    expect(output).toContain("8 passed");
    expect(code).toBe(0);
  }, 120_000);

  it("reads the README's example", async () => {
    const config = "test/readme/apps/browser-tests/playwright.config.ts";
    const { code, output } = await node([PLAYWRIGHT, "test", "--list", "-c", config]);
    for (const screen of ["desk", "phone"]) {
      expect(output).toContain(
        `[${screen}] › tasks.spec.ts:3:1 › shows a task that somebody else adds`,
      );
    }
    expect(code).toBe(0);
  }, 60_000);

  it("finds a database by the name of its package, as an import does", async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "quickdraw-browser-names-")));
    const urlAt = (path: string): string => pathToFileURL(join(folder, path)).href;
    const ours = JSON.stringify(new URL("index.ts", import.meta.url).href);
    const files = {
      "package.json": '{ "type": "module" }',
      "tsconfig.json":
        '{ "compilerOptions": { "allowJs": true, "paths": { "@mapped/db": ["./mapped.ts"] } } }',
      "mapped.ts": "",
      "app.ts": "",
      "tests/one.spec.ts": `import { test } from ${ours}; test("one", () => {});`,
      "node_modules/@acme/db/package.json": `{ "name": "@acme/db", "exports": {
        "./testing": { "import": "./testing.js" },
        "./both": { "import": "./both.js", "require": "./both.cjs" } } }`,
      "node_modules/@acme/db/testing.js": "",
      "node_modules/@acme/db/both.js": "",
      "node_modules/@acme/db/both.cjs": "",
      "playwright.config.ts": `import { browserTests } from ${ours};
        const configs = ["@acme/db/testing", "@acme/db/both", "@mapped/db"].map((database) =>
          browserTests({ app: "./app.ts", web: "true", database, rootDir: import.meta.dirname }));
        for (const { use } of configs) console.log("is at", use.qdBrowserWorker.databaseUrl);
        export default configs[0];`,
    };
    try {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(folder, path)), { recursive: true });
        writeFileSync(join(folder, path), text);
      }
      const config = join(folder, "playwright.config.ts");
      const { code, output } = await node([PLAYWRIGHT, "test", "--list", "-c", config]);
      for (const path of [
        "node_modules/@acme/db/testing.js",
        "node_modules/@acme/db/both.js",
        "mapped.ts",
      ]) {
        expect(output).toContain(`is at ${urlAt(path)}\n`);
      }
      expect(output).toContain("one.spec.ts");
      expect(code).toBe(0);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 60_000);

  it.runIf(isChromiumThere)(
    "has pages that reach their worker's server, and fails those that log an error",
    async () => {
      const [passes, fails] = await Promise.all([
        playwright(["pages.spec"]),
        playwright(["fails.spec", "--project=desk"], { QD_TEST_FAILS: "1" }),
      ]);
      expect(passes.output).toContain("18 passed");
      expect(passes.code).toBe(0);
      expect(fails.output).toContain("5 failed");
      expect(fails.output).not.toContain("passed");
      for (const said of [
        "The page broke",
        "The page complained",
        "The set-up complained",
        "Refused by its script-src-elem: inline",
        "what nobody says",
      ]) {
        expect(fails.output).toContain(`+   "${said}`);
      }
    },
    120_000,
  );
});
