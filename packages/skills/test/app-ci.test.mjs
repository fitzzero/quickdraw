// The workflows that check an app (.github/workflows/app-ci.yml) and look for its
// advisories every day (app-advisories.yml), and the callers that the quickdraw-upgrade
// skill and docs/releasing.md tell an app to write. GitHub alone can run them, so these
// tests hold the files to their rules. app-ci-scripts.test.mjs runs what is a script.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { discover } from "../../../scripts/app-ci.mjs";
import { bash, folder, load, permissions, read, shells } from "./workflows.mjs";

const ci = load("app-ci.yml");
const advisories = load("app-advisories.yml");

describe("both workflows", () => {
  for (const [file, workflow] of Object.entries({
    "app-ci.yml": ci,
    "app-advisories.yml": advisories,
  })) {
    describe(file, () => {
      it("is only ever called, and gives no right by itself", () => {
        assert.match(workflow.text, /^on:\n {2}workflow_call:\n {4}inputs:\n/m);
        const on = workflow.text.slice(
          workflow.text.indexOf("\non:"),
          workflow.text.indexOf("\nconcurrency:"),
        );
        assert.deepEqual(on.match(/^ {2}\S+$/gm), ["  workflow_call:"]);
        assert.doesNotMatch(workflow.text, /pull_request_target|\bsecrets(\.|\[|:)|inherit/);
        assert.match(workflow.text, /^permissions: \{\}$/m);
      });

      it("pins every action, and keeps no token of a checkout", () => {
        const actions = [...workflow.text.matchAll(/uses: (.+)/g)].map((use) => use[1]);
        for (const action of actions) {
          assert.match(action, /^[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
        }
        assert.equal(
          actions.filter((action) => action.startsWith("actions/checkout@")).length,
          workflow.text.match(/persist-credentials: false/g).length,
        );
      });

      it("uses the same version of an action as upgrade-app.yml", () => {
        const pins = (text) =>
          new Map(
            [...text.matchAll(/uses: ([^@/]+\/[^@/]+)[^@]*@(.+)/g)].map((use) => [use[1], use[2]]),
          );
        const known = pins(read(".github/workflows/upgrade-app.yml"));
        for (const [action, version] of pins(workflow.text)) {
          assert.equal(version, known.get(action) ?? version, action);
        }
      });

      it("takes quickdraw's scripts from its own commit", () => {
        for (const name of workflow.names) {
          const job = workflow.job(name);
          if (!/\bworkflow\//.test(job)) {
            continue;
          }
          assert.match(
            job,
            /repository: \$\{\{ job\.workflow_repository \}\}\n +ref: \$\{\{ job\.workflow_sha \}\}\n +path: workflow\n/,
          );
        }
      });

      it("gives a shell nothing but through env", () => {
        const found = shells(workflow.text);
        assert.equal(found.length, workflow.text.match(/^ +(?:- )?run:/gm).length - 1);
        for (const text of found) {
          assert.doesNotMatch(text, /\$\{\{/);
        }
      });
    });
  }
});

describe("the workflow that checks an app", () => {
  const optional = {
    "migrate-check": "migrations",
    images: "images",
    cloudflare: "cloudflare",
    test: "test",
    "browser-shards": "browser",
  };

  it("has these jobs, whose names are in the branch protection of apps", () => {
    assert.deepEqual(ci.names, [
      "discover",
      "security",
      "migrate-check",
      "lint-and-typecheck",
      "build",
      "images",
      "cloudflare",
      "test",
      "browser-shards",
      "browser-tests",
    ]);
    const named = ci.names.filter((name) => /^ {4}name:/m.test(ci.job(name)));
    assert.deepEqual(named, ["browser-shards"]);
  });

  it("only reads, in every job, with no token at hand", () => {
    for (const name of ci.names) {
      assert.deepEqual(permissions(ci.job(name)), ["contents: read"], name);
    }
    assert.doesNotMatch(ci.text, /github\.token|GH_TOKEN|GITHUB_TOKEN|: write/);
  });

  it("installs nothing where it looks for secrets and advisories", () => {
    const job = ci.job("security");
    assert.doesNotMatch(job, /\b(bun (install|run|x)|bunx|npm|npx|turbo)\b/);
    assert.match(
      job,
      /uses: trufflesecurity\/trufflehog@4ef51f69ca6347aaa76a5e64a87eac9c0c909f71 # v3\.100\.1\n {8}with:\n {10}path: app\n(?: {10}.+\n)* {10}version: 3\.100\.1\n {10}extra_args: --only-verified\n/,
    );
    assert.match(job, /^ {10}fetch-depth: 0\n {10}path: app$/m);
  });

  it("has a group of its own, in which a newer run ends an older one", () => {
    assert.match(
      ci.text,
      /^concurrency:\n {2}group: app-ci-\$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: true$/m,
    );
  });

  it("starts an optional job when `discover` says so, and never waits for it elsewhere", () => {
    for (const [name, output] of Object.entries(optional)) {
      const job = ci.job(name);
      assert.match(job, /^ {4}needs: discover$/m, name);
      const [, condition] = /^ {4}if: \$\{\{ (.+) \}\}$/m.exec(job);
      assert.equal(condition, `needs.discover.outputs.${output} == 'true'`);
    }
    // A job that is skipped after `discover` failed counts as passed.
    for (const name of ["discover", "security", "lint-and-typecheck", "build"]) {
      assert.doesNotMatch(ci.job(name), /^ {4}(needs|if):/m, name);
    }
  });

  it("hands on every output that a job goes by, and `discover` prints each", () => {
    const outputs = [
      ...ci
        .job("discover")
        .matchAll(/^ {6}([\w-]+): \$\{\{ steps\.discover\.outputs\.(.+) \}\}$/gm),
    ].map(([, name, from]) => {
      assert.equal(name, from);
      return name;
    });
    const used = new Set(
      [...ci.text.matchAll(/needs\.discover\.outputs\.([\w-]+)/g)].map((use) => use[1]),
    );
    assert.deepEqual([...used].toSorted(), outputs.toSorted());
    const printed = discover(folder({ "package.json": {} }), {
      MIGRATIONS: "auto",
      IMAGES: "auto",
      CLOUDFLARE: "auto",
      TEST_MACHINES: "2",
      BROWSER_MACHINES: "6",
    });
    assert.deepEqual(Object.keys(printed).toSorted(), outputs.toSorted());
  });

  it("has these inputs, and `discover` gets them", () => {
    assert.deepEqual(ci.inputs, {
      base: "string dev",
      "release-branch": "string main",
      migrations: "string auto",
      images: "string auto",
      cloudflare: "string auto",
      "test-machines": "number 2",
      "browser-machines": "number 6",
    });
    for (const input of Object.keys(ci.inputs).slice(2)) {
      const variable = input.toUpperCase().replace("-", "_");
      assert.ok(ci.job("discover").includes(`${variable}: \${{ inputs.${input} }}`), input);
    }
  });

  it("starts the API with made-up keys for each sign-in that defineApp knows by name", () => {
    const start = shells(ci.job("images")).find((text) => text.includes("--name api "));
    assert.ok(start);
    for (const name of [
      "JWT_SECRET",
      "ENCRYPTION_KEY",
      ...["GOOGLE", "DISCORD", "GITHUB"].flatMap((way) => [
        `${way}_CLIENT_ID`,
        `${way}_CLIENT_SECRET`,
      ]),
    ]) {
      assert.match(start, new RegExp(` -e ${name}=[^\\s\\\\]`), name);
    }
  });

  it("has one check for all browser tests, which fails unless they passed or there are none", () => {
    const job = ci.job("browser-tests");
    assert.match(job, /^ {4}needs: \[discover, browser-shards\]\n {4}if: \$\{\{ always\(\) \}\}$/m);
    const [verdict] = shells(`${job}\n`);
    const passes = (DISCOVER, BROWSER, SHARDS) =>
      bash(verdict, { env: { DISCOVER, BROWSER, SHARDS } }).status === 0;
    assert.equal(passes("success", "true", "success"), true);
    assert.equal(passes("success", "false", "skipped"), true, "an app without browser tests");
    assert.equal(passes("success", "true", "failure"), false);
    assert.equal(passes("success", "true", "cancelled"), false);
    assert.equal(passes("success", "true", "skipped"), false);
    assert.equal(passes("failure", "", "skipped"), false, "nobody knows whether it has some");
  });
});

describe("the daily look for advisories", () => {
  const job = advisories.job("audit");

  it("writes issues, and runs no code of the app or of its packages", () => {
    assert.deepEqual(advisories.names, ["audit"]);
    assert.deepEqual(permissions(job), ["contents: read", "issues: write"]);
    const code = `${shells(`${job}\n`).join("\n")}\n${read("scripts/app-advisories.sh")}`;
    assert.doesNotMatch(code.replaceAll(/^\s*#.*$/gm, ""), /\b(bun|bunx|npm|npx|turbo|eval|git)\s/);
    assert.deepEqual(
      [...job.matchAll(/uses: ([^@]+)@/g)].map((use) => use[1]),
      ["actions/checkout", "actions/checkout", "actions/setup-node", "oven-sh/setup-bun"],
    );
    // The audit's own code starts nothing but these two.
    const audit = read("packages/lint/bin/quickdraw-audit.mjs");
    assert.deepEqual(
      new Set([...audit.matchAll(/\brun\("([^"]+)", \["([^"]+)"/g)].map((call) => call[1])),
      new Set(["bun", "git"]),
    );
    assert.deepEqual(audit.match(/run\("bun", .+\]/g), ['run("bun", ["audit", "--json"]']);
  });

  it("gives the token to the last step alone", () => {
    const steps = job.split(/^ {6}- /m);
    assert.deepEqual(
      steps.map((step) => step.includes("github.token")),
      steps.map((_, index) => index === steps.length - 1),
    );
    assert.match(
      steps.at(-1),
      /run: bash workflow\/scripts\/app-advisories\.sh "\$STATUS" "\$REPORT"/,
    );
  });

  it("audits the branch `base`, and only one run at a time does", () => {
    assert.deepEqual(advisories.inputs, {
      base: "string dev",
      title: "string Open dependency advisories",
    });
    assert.match(job, /ref: \$\{\{ inputs\.base \}\}\n {10}path: app\n/);
    assert.match(
      advisories.text,
      /^concurrency:\n {2}group: app-advisories-\$\{\{ inputs\.base \}\}\n {2}cancel-in-progress: false$/m,
    );
  });
});

describe("the callers", () => {
  /** The YAML blocks of a document that call the workflow. */
  const callers = (file, called) =>
    [...read(file).matchAll(/^( *)```yaml\n([\s\S]*?)^\1```$/gm)]
      .map(([, indent, text]) => text.replaceAll(new RegExp(`^${indent}`, "gm"), ""))
      .filter((text) => text.includes(`/.github/workflows/${called}@main`));
  const skill = "packages/skills/skills/quickdraw-upgrade/SKILL.md";

  for (const [file, workflow] of Object.entries({
    "app-ci.yml": ci,
    "app-advisories.yml": advisories,
  })) {
    describe(`of ${file}`, () => {
      const [caller, ...others] = callers(skill, file);

      it("is the same in the skill and in docs/releasing.md, and no longer than promised", () => {
        assert.deepEqual(others, []);
        assert.deepEqual(callers("docs/releasing.md", file), [caller]);
        assert.ok(caller.trimEnd().split("\n").length <= 12);
      });

      it("gives every right that a job of the workflow asks for, and no other", () => {
        const asked = new Set(workflow.names.flatMap((name) => permissions(workflow.job(name))));
        const given = /permissions: \{ (.+) \}/.exec(caller)[1].split(", ");
        assert.deepEqual(given.toSorted(), [...asked].toSorted());
      });

      it("passes only inputs that the workflow has, and the skill names them all", () => {
        const passed = [...caller.slice(caller.indexOf("with:")).matchAll(/^ {6}([\w-]+):/gm)].map(
          (input) => input[1],
        );
        assert.ok(passed.length > 0);
        for (const name of passed) {
          assert.ok(name in workflow.inputs, name);
        }
        for (const name of Object.keys(workflow.inputs)) {
          assert.ok(read(skill).includes(`\`${name}\``), name);
        }
      });
    });
  }

  it("start the CI by hand too, which is how upgrade-app.yml starts it", () => {
    assert.match(callers(skill, "app-ci.yml")[0], /^ {2}workflow_dispatch:$/m);
  });
});
