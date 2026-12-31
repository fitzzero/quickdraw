#!/usr/bin/env node
// What .github/workflows/app-ci.yml has to find out about an app, and how it splits
// the app's tests over machines. Tested by packages/skills/test/app-ci-scripts.test.mjs.
//
//   node scripts/app-ci.mjs discover <app>
//       prints which jobs the app has a use for, as lines for $GITHUB_OUTPUT. The
//       workflow's inputs come from the environment: MIGRATIONS, IMAGES, CLOUDFLARE
//       (auto, true or false), TEST_MACHINES and BROWSER_MACHINES.
//   node scripts/app-ci.mjs test <app> <machine> <machines>
//       runs one machine's part of the app's tests.
//
// It runs before the app's packages are installed, so it imports nothing but Node.
// What `discover` prints is true, false, a number or a path that this file names:
// nothing of the app's own text gets into the workflow.
import { spawnSync } from "node:child_process";
import { existsSync, globSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** GitHub starts at most this many jobs of one matrix. */
const MOST_MACHINES = 256;

/** The scripts of a folder's package.json, or none where there is no such file. */
function scriptsOf(app, folder) {
  const file = join(app, folder, "package.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")).scripts ?? {}) : {};
}

/** The folders of the app's workspaces, in one order on every machine. */
function workspaces(app) {
  const { workspaces: named = [] } = JSON.parse(readFileSync(join(app, "package.json"), "utf8"));
  const patterns = Array.isArray(named) ? named : (named.packages ?? []);
  const found = (pattern) =>
    globSync(`${pattern.replace(/\/$/, "")}/package.json`, { cwd: app })
      .map((file) => file.split(sep).slice(0, -1).join("/"))
      .filter((folder) => !folder.includes("node_modules"));
  const left = new Set(
    patterns.filter((it) => it.startsWith("!")).flatMap((it) => found(it.slice(1))),
  );
  return [...new Set(patterns.filter((it) => !it.startsWith("!")).flatMap(found))]
    .filter((folder) => !left.has(folder))
    .toSorted();
}

/**
 * The parts of the app's tests. Of every workspace the script `test` runs on one
 * machine. The API's tests split over all machines instead, `unit` and `integration`
 * apart, when it has a `test:unit`. With `test` alone nothing says which tests that
 * script runs, so it runs whole, and `unsplit` says that there are integration files it
 * has to run too. With neither script the integration files are split. An app that wants
 * something else has a `test:ci` in its root package.json, which gets
 * `--shard=<machine>/<machines>` and is all that runs.
 */
export function testsOf(app) {
  if (scriptsOf(app, ".")["test:ci"]) {
    return { own: true, unit: false, integration: [], unsplit: false, whole: [] };
  }
  const api = "apps/api";
  const scripts = scriptsOf(app, api);
  const unit = Boolean(scripts["test:unit"]);
  const files = existsSync(join(app, api, "vitest.int.config.ts"))
    ? globSync("src/**/*.int.test.ts", { cwd: join(app, api) })
        .map((file) => file.split(sep).join("/"))
        .toSorted()
    : [];
  const split = unit || !scripts.test;
  const whole = workspaces(app).filter(
    (folder) => !(split && folder === api) && scriptsOf(app, folder).test,
  );
  return {
    own: false,
    unit,
    integration: split ? files : [],
    unsplit: !split && files.length > 0,
    whole,
  };
}

/** Whether to run an optional job. `needed` is what the app has to have for it. */
function decide(input, value, needed, what) {
  if (!["auto", "true", "false"].includes(value)) {
    throw new Error(`${input} is '${value}', and has to be auto, true or false`);
  }
  if (value === "true" && !needed) {
    throw new Error(`${input} is true, and the app has no ${what}`);
  }
  return value !== "false" && needed;
}

/** The machines of a matrix, [1..n]. Never an empty list, which GitHub refuses. */
function machines(input, value) {
  const count = Number(value);
  if (value.trim() === "" || !Number.isInteger(count) || count < 0 || count > MOST_MACHINES) {
    throw new Error(`${input} is '${value}', and has to be a number from 0 to ${MOST_MACHINES}`);
  }
  return { some: count > 0, list: Array.from({ length: Math.max(count, 1) }, (_, i) => i + 1) };
}

/** What the workflow's jobs go by, each a string as GitHub hands it on. */
export function discover(app, inputs) {
  const has = (file) => existsSync(join(app, file));
  const root = scriptsOf(app, ".");
  const database = ["packages/db", "."].find((folder) => has(`${folder}/prisma/schema.prisma`));
  const web = ["apps/web", "apps/web-experimental"].find((folder) => has(`${folder}/Dockerfile`));
  const tests = testsOf(app);
  const anyTest = tests.own || tests.unit || tests.integration.length > 0 || tests.whole.length > 0;
  const test = machines("test-machines", inputs.TEST_MACHINES);
  const browser = machines("browser-machines", inputs.BROWSER_MACHINES);

  const found = {
    migrations: decide(
      "migrations",
      inputs.MIGRATIONS,
      database !== undefined,
      "packages/db/prisma/schema.prisma or prisma/schema.prisma",
    ),
    database: database ?? "",
    images: decide("images", inputs.IMAGES, has("apps/api/Dockerfile"), "apps/api/Dockerfile"),
    web: web ?? "",
    served: Boolean(scriptsOf(app, "apps/web-experimental").served),
    cloudflare: decide(
      "cloudflare",
      inputs.CLOUDFLARE,
      Boolean(root["build:cloudflare"]) && has("apps/web-cloudflare/package.json"),
      "script build:cloudflare in its root package.json, or no apps/web-cloudflare",
    ),
    "cloudflare-unit": Boolean(scriptsOf(app, "apps/web-cloudflare")["test:unit"]),
    "cloudflare-browser": Boolean(scriptsOf(app, "apps/browser-tests")["test:cloudflare"]),
    test: test.some && anyTest,
    "test-shards": JSON.stringify(test.list),
    browser: browser.some && Boolean(root["test:browser"]),
    "browser-shards": JSON.stringify(browser.list),
  };
  return Object.fromEntries(Object.entries(found).map(([name, value]) => [name, String(value)]));
}

/** What one machine runs of the app's tests: a title, a folder and a command each. */
export function plan(app, machine, count) {
  const mine = (_, index) => (index % count) + 1 === machine;
  const shard = `--shard=${machine}/${count}`;
  const { own, unit, integration, whole } = testsOf(app);
  if (own) {
    return [{ title: "test:ci", folder: ".", command: ["bun", "run", "test:ci", "--", shard] }];
  }
  const steps = [];
  if (unit) {
    steps.push({
      title: "apps/api, unit",
      folder: "apps/api",
      // Vitest refuses more machines than there are test files without the last one.
      command: ["bun", "run", "test:unit", "--", "--silent", shard, "--passWithNoTests"],
    });
  }
  const files = integration.filter(mine);
  if (files.length > 0) {
    steps.push({
      title: `apps/api, integration: ${files.length} of ${integration.length} files`,
      folder: "apps/api",
      command: [
        "bunx",
        "vitest",
        "run",
        "--config",
        "vitest.int.config.ts",
        "--silent=true",
      ].concat(files),
    });
  }
  for (const folder of whole.filter(mine)) {
    steps.push({ title: folder, folder, command: ["bun", "run", "test"] });
  }
  return steps;
}

/** Runs a part in a group of the log, and says whether it passed. */
function runs({ title, folder, command: [program, ...args] }, app) {
  process.stdout.write(`::group::${title}\n`);
  const { status, error } = spawnSync(program, args, { cwd: join(app, folder), stdio: "inherit" });
  process.stdout.write("::endgroup::\n");
  if (status !== 0) {
    process.stdout.write(`::error::${title} failed${error ? `: ${error.message}` : ""}\n`);
  }
  return status === 0;
}

function main([command, app, machine, count]) {
  if (command === "discover" && app) {
    for (const [name, value] of Object.entries(discover(app, process.env))) {
      process.stdout.write(`${name}=${value}\n`);
    }
    return 0;
  }
  if (command === "test" && Number(machine) > 0 && Number(count) >= Number(machine)) {
    const steps = plan(app, Number(machine), Number(count));
    // Once, and not in `discover`, whose stdout goes into $GITHUB_OUTPUT.
    if (Number(machine) === 1 && testsOf(app).unsplit) {
      process.stdout.write(
        "::notice::apps/api has no script test:unit, so its script test runs whole on one " +
          "machine and has to run the integration tests (vitest.int.config.ts) too. " +
          "Add a test:unit to split both over all machines.\n",
      );
    }
    if (steps.length === 0) {
      process.stdout.write("Fewer tests than machines: nothing is left for this one.\n");
    }
    // All of them, so that one run shows everything that is broken.
    return steps.filter((step) => !runs(step, app)).length > 0 ? 1 : 0;
  }
  throw new Error("usage: app-ci.mjs discover <app> | test <app> <machine> <machines>");
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    // Not to stdout, which goes into $GITHUB_OUTPUT.
    process.stderr.write(`::error::${error.message}\n`);
    process.exitCode = 1;
  }
}
