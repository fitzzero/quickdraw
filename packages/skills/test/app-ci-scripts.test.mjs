// The scripts of app-ci.yml and app-advisories.yml (scripts/app-ci.mjs,
// scripts/app-advisories.sh), and the shell in the two files that decides something, on
// apps and repositories made here. app-ci.test.mjs holds the files to their rules.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { discover, plan } from "../../../scripts/app-ci.mjs";
import { bash, commands, folder, load, root, run, shellOf } from "./workflows.mjs";

const ci = load("app-ci.yml");
const advisories = load("app-advisories.yml");

describe("where a change begins", () => {
  const text = shellOf(ci.job("security"), "Find where the change begins");
  const git = (cwd, ...args) => {
    const identity = ["-c", "user.name=test", "-c", "user.email=test@example.com"];
    const { status, stdout, stderr } = run("git", [...identity, ...args], { cwd });
    assert.equal(status, 0, stderr);
    return stdout.trim();
  };
  let commits = 0;
  const commit = (cwd) => {
    // Two that say the same in the same second on the same parent are one commit.
    git(cwd, "commit", "-q", "--allow-empty", "-m", `commit ${(commits += 1)}`);
    return git(cwd, "rev-parse", "HEAD");
  };
  const since = (cwd, GITHUB_EVENT_NAME, BASE = "dev") => {
    const GITHUB_OUTPUT = join(folder({}), "output");
    const { status, stdout } = bash(text, { cwd, env: { GITHUB_EVENT_NAME, BASE, GITHUB_OUTPUT } });
    return { status, stdout, output: status === 0 ? readFileSync(GITHUB_OUTPUT, "utf8") : "" };
  };

  const repository = folder({});
  git(repository, "init", "-q", "-b", "work");
  const first = commit(repository);
  const left = commit(repository);
  git(repository, "checkout", "-q", "-b", "dev");
  const tip = commit(repository);
  git(repository, "update-ref", "refs/remotes/origin/dev", tip);

  it("is where the branch left the base, for a run by hand", () => {
    git(repository, "checkout", "-q", "work");
    commit(repository);
    commit(repository);
    assert.equal(since(repository, "workflow_dispatch").output, `audit=${left}\nscan=${left}\n`);
  });

  it("is the commit before, for the scan of a run by hand on the base", () => {
    git(repository, "checkout", "-q", "dev");
    assert.equal(since(repository, "workflow_dispatch").output, `audit=${tip}\nscan=${left}\n`);
    git(repository, "checkout", "-q", "--detach", first);
    assert.equal(since(repository, "workflow_dispatch").output, `audit=${first}\nscan=\n`);
  });

  it("is the base that a pull request was merged with", () => {
    git(repository, "checkout", "-q", "--detach", "dev");
    git(repository, "merge", "-q", "--no-ff", "-m", "a merge", "work");
    assert.equal(since(repository, "pull_request").output, `audit=${tip}\nscan=\n`);
  });

  it("is nothing for a push, which the scan knows more about", () => {
    assert.equal(since(repository, "push").output, "audit=\nscan=\n");
  });

  it("says what to set when there is no such base", () => {
    const { status, stdout } = since(repository, "workflow_dispatch", "nowhere");
    assert.equal(status, 1);
    assert.match(stdout, /::error::.+Set the input 'base'/);
  });
});

describe("app-ci.mjs discover", () => {
  const auto = {
    MIGRATIONS: "auto",
    IMAGES: "auto",
    CLOUDFLARE: "auto",
    TEST_MACHINES: "2",
    BROWSER_MACHINES: "6",
  };
  const script = (...names) => ({ scripts: Object.fromEntries(names.map((name) => [name, "x"])) });
  const template = {
    "package.json": {
      workspaces: ["apps/*", "packages/*"],
      ...script("build:cloudflare", "test:browser"),
    },
    "packages/db/package.json": {},
    "packages/db/prisma/schema.prisma": "",
    "packages/shared/package.json": script("test"),
    "apps/api/Dockerfile": "",
    "apps/api/package.json": script("test", "test:unit"),
    "apps/web/Dockerfile": "",
    "apps/web/package.json": script("test"),
    "apps/web-experimental/package.json": script("test", "served"),
    "apps/web-cloudflare/package.json": script("test:unit"),
    "apps/browser-tests/package.json": script("test:cloudflare"),
  };

  it("finds everything that the template has", () => {
    assert.deepEqual(discover(folder(template), auto), {
      migrations: "true",
      database: "packages/db",
      images: "true",
      web: "apps/web",
      served: "true",
      cloudflare: "true",
      "cloudflare-unit": "true",
      "cloudflare-browser": "true",
      test: "true",
      "test-shards": "[1,2]",
      browser: "true",
      "browser-shards": "[1,2,3,4,5,6]",
    });
  });

  it("finds nothing to do in an app that has none of it, and never an empty matrix", () => {
    assert.deepEqual(discover(folder({ "package.json": {} }), auto), {
      migrations: "false",
      database: "",
      images: "false",
      web: "",
      served: "false",
      cloudflare: "false",
      "cloudflare-unit": "false",
      "cloudflare-browser": "false",
      test: "false",
      "test-shards": "[1,2]",
      browser: "false",
      "browser-shards": "[1,2,3,4,5,6]",
    });
  });

  it("finds a schema at the root, and the image of a web app that stands alone", () => {
    const found = discover(
      folder({
        "package.json": {},
        "prisma/schema.prisma": "",
        "apps/api/Dockerfile": "",
        "apps/web-experimental/Dockerfile": "",
      }),
      auto,
    );
    assert.equal(found.database, ".");
    assert.equal(found.images, "true");
    assert.equal(found.web, "apps/web-experimental");
  });

  it("leaves out what the app turned off", () => {
    const off = { MIGRATIONS: "false", IMAGES: "false", CLOUDFLARE: "false" };
    const none = { TEST_MACHINES: "0", BROWSER_MACHINES: "0" };
    const found = discover(folder(template), { ...off, ...none });
    for (const name of ["migrations", "images", "cloudflare", "test", "browser"]) {
      assert.equal(found[name], "false", name);
    }
    assert.equal(found["test-shards"], "[1]");
    assert.equal(found["browser-shards"], "[1]");
  });

  it("refuses what it doesn't know, and a job that the app has nothing for", () => {
    const app = folder({ "package.json": {} });
    const refused = [
      [{ IMAGES: "yes" }, /images is 'yes'/],
      [{ IMAGES: "true" }, /images is true, and the app has no apps\/api\/Dockerfile/],
      [{ MIGRATIONS: "true" }, /migrations is true/],
      [{ CLOUDFLARE: "true" }, /cloudflare is true/],
      ...["", "-1", "1.5", "many", "257"].map((value) => [
        { TEST_MACHINES: value },
        /test-machines is/,
      ]),
    ];
    for (const [inputs, message] of refused) {
      assert.throws(() => discover(app, { ...auto, ...inputs }), message);
    }
  });

  it("prints lines for GITHUB_OUTPUT, and what is wrong beside them", () => {
    const command = join(root, "scripts/app-ci.mjs");
    const cwd = folder(template);
    const good = run(process.execPath, [command, "discover", "."], { cwd, env: auto });
    assert.equal(good.status, 0);
    assert.match(good.stdout, /^(?:[a-z-]+=.*\n)+$/);
    assert.match(good.stdout, /^test-shards=\[1,2\]$/m);
    const env = { ...auto, IMAGES: "yes" };
    const bad = run(process.execPath, [command, "discover", "."], { cwd, env });
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, "");
    assert.match(bad.stderr, /^::error::images is 'yes'/);
  });
});

describe("app-ci.mjs test", () => {
  const tests = { scripts: { test: "x" } };
  const app = folder({
    "package.json": { workspaces: ["apps/*", "packages/*", "!packages/left-out"] },
    "apps/api/package.json": { scripts: { test: "x", "test:unit": "x" } },
    "apps/api/vitest.int.config.ts": "",
    "apps/api/src/a.int.test.ts": "",
    "apps/api/src/deep/b.int.test.ts": "",
    "apps/api/src/deep/c.int.test.ts": "",
    "apps/api/src/unit.test.ts": "",
    "apps/web/package.json": tests,
    "packages/db/package.json": {},
    "packages/left-out/package.json": tests,
    "packages/mine/package.json": tests,
    "packages/shared/package.json": tests,
  });
  const all = (from, machines) =>
    Array.from({ length: machines }, (_, index) => plan(from, index + 1, machines));

  it("runs every test on exactly one machine, however many there are", () => {
    for (const machines of [1, 2, 3, 7]) {
      const steps = all(app, machines).flat();
      const files = steps.flatMap(({ command }) =>
        command.filter((word) => /int\.test/.test(word)),
      );
      assert.deepEqual(files.toSorted(), [
        "src/a.int.test.ts",
        "src/deep/b.int.test.ts",
        "src/deep/c.int.test.ts",
      ]);
      const whole = steps.filter(({ folder: where }) => where !== "apps/api");
      assert.deepEqual(whole.map((step) => step.folder).toSorted(), [
        "apps/web",
        "packages/mine",
        "packages/shared",
      ]);
      const unit = steps.flatMap(({ command }) =>
        command.filter((word) => word.startsWith("--shard")),
      );
      assert.deepEqual(
        unit,
        Array.from({ length: machines }, (_, index) => `--shard=${index + 1}/${machines}`),
      );
    }
  });

  describe("of an API with integration tests", () => {
    const files = ["src/a.int.test.ts", "src/deep/b.int.test.ts", "src/deep/c.int.test.ts"];
    const api = (...names) =>
      folder({
        "package.json": { workspaces: ["apps/*"] },
        "apps/api/package.json": {
          scripts: Object.fromEntries(names.map((name) => [name, "x"])),
        },
        "apps/api/vitest.int.config.ts": "",
        ...Object.fromEntries(files.map((file) => [`apps/api/${file}`, ""])),
      });
    /** What runs on all machines together: integration files, shards of unit tests, `test`. */
    const ran = (from, machines) => {
      const steps = all(from, machines).flat();
      const words = steps.flatMap(({ command }) => command);
      return {
        files: words.filter((word) => word.includes(".int.test.")).toSorted(),
        shards: words.filter((word) => word.startsWith("--shard=")),
        whole: steps.filter(({ command }) => command.join(" ") === "bun run test").length,
      };
    };
    const shards = (machines) =>
      Array.from({ length: machines }, (_, index) => `--shard=${index + 1}/${machines}`);
    const inputs = {
      MIGRATIONS: "auto",
      IMAGES: "auto",
      CLOUDFLARE: "auto",
      TEST_MACHINES: "2",
      BROWSER_MACHINES: "0",
    };
    const cases = [
      {
        name: "splits all of them with `test:unit`",
        scripts: ["test", "test:unit"],
        expected: (machines) => ({ files, shards: shards(machines), whole: 0 }),
        notices: 0,
      },
      {
        name: "runs `test` whole without `test:unit`, and says what it has to run",
        scripts: ["test"],
        expected: () => ({ files: [], shards: [], whole: 1 }),
        notices: 1,
      },
      {
        name: "splits the integration tests with neither script",
        scripts: [],
        expected: () => ({ files, shards: [], whole: 0 }),
        notices: 0,
      },
    ];
    for (const { name, scripts, expected, notices } of cases) {
      it(name, () => {
        const from = api(...scripts);
        for (const machines of [1, 2, 3]) {
          assert.deepEqual(ran(from, machines), expected(machines), `${machines} machines`);
        }
        const command = join(root, "scripts/app-ci.mjs");
        const found = run(process.execPath, [command, "discover", "."], { cwd: from, env: inputs });
        assert.equal(found.status, 0);
        assert.match(found.stdout, /^(?:[a-z-]+=.*\n)+$/);
        assert.match(found.stdout, /^test=true$/m);

        const path = commands({ bun: "#!/bin/sh\nexit 0\n", bunx: "#!/bin/sh\nexit 0\n" });
        const said = ["1", "2"].map((machine) => {
          const args = [command, "test", ".", machine, "2"];
          const { status, stdout } = run(process.execPath, args, { cwd: from, path });
          assert.equal(status, 0);
          return stdout.match(/^::notice::.*test:unit.*$/gm)?.length ?? 0;
        });
        assert.deepEqual(said, [notices, 0]);
      });
    }
  });

  it("runs the whole of an API that has only the script `test`", () => {
    const small = folder({
      "package.json": { workspaces: { packages: ["apps/*"] } },
      "apps/api/package.json": tests,
    });
    assert.deepEqual(
      all(small, 2).map((steps) => steps.map((step) => step.command.join(" "))),
      [["bun run test"], []],
    );
  });

  it("runs the app's own `test:ci` and nothing else, when it has one", () => {
    const own = folder({
      "package.json": { workspaces: ["packages/*"], scripts: { "test:ci": "x" } },
      "packages/shared/package.json": tests,
    });
    assert.deepEqual(plan(own, 2, 3), [
      { title: "test:ci", folder: ".", command: ["bun", "run", "test:ci", "--", "--shard=2/3"] },
    ]);
  });

  it("goes on after a failure, and fails at the end", () => {
    const command = join(root, "scripts/app-ci.mjs");
    // Fails in packages/mine alone, and keeps where it was
    const path = commands({
      bun: '#!/bin/sh\npwd >> "$SEEN"\n[ "$(basename "$PWD")" != "$FAILS" ]\n',
      bunx: "#!/bin/sh\nexit 0\n",
    });
    const machine = (FAILS) => {
      const SEEN = join(folder({}), "seen");
      const args = [command, "test", ".", "1", "1"];
      const { status, stdout } = run(process.execPath, args, {
        cwd: app,
        path,
        env: { SEEN, FAILS },
      });
      return { status, stdout, seen: readFileSync(SEEN, "utf8").trim().split("\n").length };
    };
    assert.deepEqual(machine("nowhere").status, 0);
    const failed = machine("mine");
    assert.equal(failed.status, 1);
    assert.equal(failed.seen, 4, "the API's unit tests and three workspaces");
    assert.match(failed.stdout, /^::error::packages\/mine failed$/m);
  });
});

describe("the issue of the daily look for advisories", () => {
  const job = advisories.job("audit");

  it("hands on how the audit went, also when it failed", () => {
    const text = shellOf(job, "Audit the dependencies");
    for (const status of ["0", "1", "2"]) {
      const place = folder({});
      const env = { REPORT: join(place, "report"), GITHUB_OUTPUT: join(place, "output"), status };
      const path = commands({ node: `#!/bin/sh\necho a report\nexit ${status}\n` });
      assert.equal(bash(text, { env, path }).status, 0);
      assert.equal(readFileSync(env.GITHUB_OUTPUT, "utf8"), `status=${status}\n`);
      assert.equal(readFileSync(env.REPORT, "utf8"), "a report\n");
    }
  });

  /** Runs the script with a `gh` that finds this issue, and says what it changed. */
  function keeps(status, report, issue = "") {
    const place = folder({ report });
    const path = commands({
      gh: '#!/bin/sh\nif [ "$2" = list ]; then echo "$ISSUE"; else echo "$*" >> "$CHANGES"; fi\n',
    });
    const env = {
      ISSUE: issue,
      CHANGES: join(place, "changes"),
      TITLE: "Advisories",
      BASE: "dev",
    };
    const script = join(root, "scripts/app-advisories.sh");
    const ended = run("bash", [script, status, "report"], { cwd: place, env, path });
    return {
      status: ended.status,
      changes: existsSync(env.CHANGES) ? readFileSync(env.CHANGES, "utf8").trim() : "",
    };
  }

  it("opens an issue, writes into the same one, and closes it", () => {
    assert.deepEqual(keeps("1", "| zod |"), {
      status: 1,
      changes: "issue create --title Advisories --body-file report",
    });
    assert.deepEqual(keeps("1", "| zod |", "7"), {
      status: 1,
      changes: "issue edit 7 --body-file report",
    });
    assert.deepEqual(keeps("0", "", "7"), {
      status: 0,
      changes: "issue close 7 --comment No open advisories on dev any more.",
    });
    assert.deepEqual(keeps("0", ""), { status: 0, changes: "" });
  });

  it("leaves the issue alone when the audit could not run", () => {
    for (const [status, report] of [
      ["2", ""],
      ["2", "| zod |"],
      ["1", ""],
      ["", ""],
      ["127", ""],
    ]) {
      assert.deepEqual(keeps(status, report, "7"), { status: 1, changes: "" });
    }
  });
});
