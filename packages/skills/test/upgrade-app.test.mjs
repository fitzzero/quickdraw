// The workflow that upgrades an app (.github/workflows/upgrade-app.yml), and the
// callers that the quickdraw-upgrade skill and docs/releasing.md tell an app to
// write. Its scripts have their own tests (scripts/upgrade-app.test.sh). These hold
// the file to the rule of docs-api.yml: the jobs that run dependency code can only
// read, and the jobs that can write run none.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (file) => readFileSync(join(root, file), "utf8");
const lines = read(".github/workflows/upgrade-app.yml")
  .split("\n")
  .filter((line) => !/^\s*#/.test(line));
const workflow = lines.join("\n");

/** The lines of a job under `jobs:`, comments left out. */
function job(name) {
  const start = lines.indexOf(`  ${name}:`, lines.indexOf("jobs:"));
  assert.notEqual(start, -1, `the workflow has the job ${name}`);
  const end = lines.findIndex((line, index) => index > start && /^ {0,2}\S/.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

/** What a job's `permissions` say, one a line. */
const permissions = (text) =>
  /^ {4}permissions:\n((?: {6}.+\n)+)/m
    .exec(text)[1]
    .trimEnd()
    .split("\n")
    .map((line) => line.replace(/ #.*/, "").trim());

const jobs = ["upgrade", "merge", "open", "try"];

/** The jobs that a job waits for. */
const waitsFor = (name) => /^ {4}needs: \[?([^\]\n]+)/m.exec(job(name))?.[1].split(", ") ?? [];

/**
 * Whether GitHub starts a job, by its `if`. One that asks for no status, as
 * `!cancelled()` does, also needs every job it waits for to have succeeded.
 */
function starts(name, inputs, needs = {}) {
  const [, condition] = /^ {4}if: \$\{\{ (.+) \}\}$/m.exec(job(name));
  const value = (path) => path.split(".").reduce((from, key) => from?.[key], { inputs, needs });
  const holds = (term) => {
    if (term === "!cancelled()") {
      return true;
    }
    const [, not, path, operator, text] = /^(!?)([\w.-]+)(?: (==|!=) '(\w*)')?$/.exec(term);
    if (operator === undefined) {
      return Boolean(value(path)) === (not === "");
    }
    return (value(path) === text) === (operator === "==");
  };
  return (
    condition.split(" && ").every(holds) &&
    (condition.includes("cancelled()") ||
      waitsFor(name).every((needed) => needs[needed].result === "success"))
  );
}

/** What a job hands to its script, without the `${{ }}`. */
const environment = (name) =>
  Object.fromEntries(
    [...job(name).matchAll(/^ {10}([A-Z_]+): \$\{\{ (.+) \}\}$/gm)].map(([, key, from]) => [
      key,
      from,
    ]),
  );

describe("the workflow that upgrades an app", () => {
  it("has these jobs, is only ever called, and gives no right by itself", () => {
    const found = lines
      .slice(lines.indexOf("jobs:"))
      .flatMap((line) => /^ {2}(\S+):$/.exec(line)?.[1] ?? []);
    assert.deepEqual(found, jobs);
    assert.match(workflow, /^on:\n {2}workflow_call:\n/m);
    assert.doesNotMatch(workflow, /pull_request_target|secrets/);
    assert.match(workflow, /^permissions: \{\}$/m);
  });

  it("works on an app's base branch once at a time, and never stops halfway", () => {
    const [, group] = /^concurrency:\n {2}group: (.+)\n {2}cancel-in-progress: false$/m.exec(
      workflow,
    );
    assert.match(group, /inputs\.base\b/);
    assert.doesNotMatch(group, /github\./, "a second run is in the same group");
  });

  it("runs dependency code only where it can read, with no token at hand", () => {
    for (const name of ["upgrade", "try"]) {
      const text = job(name);
      assert.deepEqual(permissions(text), ["contents: read"]);
      assert.doesNotMatch(text, /github\.token|GH_TOKEN/);
      assert.equal(
        text.match(/actions\/checkout@/g).length,
        text.match(/persist-credentials: false/g).length,
        `${name} keeps no credentials of a checkout`,
      );
    }
  });

  it("keeps code of packages away from the app's Actions cache", () => {
    assert.match(job("upgrade"), /^ {4}cache-mode: none$/m);
    // Else setup-bun tries it all the same, and every run has two warnings.
    assert.match(job("upgrade"), /setup-bun@.+\n {8}with:\n(?: {10}.+\n)*? {10}no-cache: true\b/);
  });

  it("writes only from jobs that run its own scripts, git and gh", () => {
    for (const name of ["merge", "open"]) {
      const text = job(name);
      assert.deepEqual(permissions(text), [
        "actions: write",
        "contents: write",
        "pull-requests: write",
      ]);
      const runs = [...text.matchAll(/^ +(?:- )?run: (.+)$/gm)].map((run) => run[1]);
      assert.equal(runs.length, 1);
      assert.match(
        runs[0],
        new RegExp(
          `^bash \\.\\./workflow/scripts/upgrade-app-${name}\\.sh \\.\\./upgrade/upgrade\\.patch\\b`,
        ),
      );
      assert.match(text, /^ {10}name: quickdraw-upgrade\n {10}path: upgrade$/m);
      // What people took back is in the history.
      assert.match(text, /^ {10}path: app\n {10}fetch-depth: 0$/m);
      assert.deepEqual(
        [...text.matchAll(/uses: ([^@]+)@/g)].map((use) => use[1]),
        ["actions/checkout", "actions/checkout", "actions/download-artifact"],
      );
      const script = `${read(`scripts/upgrade-app-${name}.sh`)}\n${read("scripts/upgrade-app-lib.sh")}`;
      assert.doesNotMatch(
        script.replaceAll(/^\s*#.*$/gm, ""),
        /\b(bun|bunx|npm|npx|node|turbo|eval)\s|git (checkout|switch|reset|restore)\b/,
      );
    }
  });

  it("pins every action, and takes its scripts from its own commit", () => {
    for (const [, action] of workflow.matchAll(/uses: (.+)/g)) {
      assert.match(action, /^[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    }
    for (const name of jobs) {
      assert.match(
        job(name),
        /repository: \$\{\{ job\.workflow_repository \}\}\n +ref: \$\{\{ job\.workflow_sha \}\}\n +path: workflow\n/,
      );
    }
  });

  it("gives a shell nothing but through env", () => {
    const shell = [...workflow.matchAll(/^( +)(?:- )?run: (.*(?:\n\1 {2}.*)*)/gm)];
    assert.ok(shell.length > 5);
    for (const [, , text] of shell) {
      assert.doesNotMatch(text, /\$\{\{/);
    }
  });

  it("counts the packages that `quickdraw-codemod upgrade` raises", () => {
    const [, counted] = /^RELEASED='(.+)'$/m.exec(read("scripts/upgrade-app-lib.sh"));
    const [, raised] = /^export const PACKAGES\b[^[]*\[\] = \[([^\]]+)\]/m.exec(
      read("packages/codemod/src/upgrade/manifests.ts"),
    );
    assert.deepEqual(
      counted.split("|"),
      [...raised.matchAll(/"([^"]+)"/g)].map((name) => name[1]),
    );
  });

  it("names the command in one place", () => {
    const script = read("scripts/upgrade-app.sh");
    assert.equal(
      script.match(/^codemod=\(bunx @fitzzero\/quickdraw-codemod@latest\)$/gm).length,
      1,
    );
    assert.doesNotMatch(workflow, /quickdraw-codemod@/);
  });
});

describe("the order of its jobs", () => {
  it("opens after `merge`, which says whether it merged", () => {
    assert.deepEqual(jobs.map(waitsFor), [[], ["upgrade"], ["upgrade", "merge"], []]);
    assert.match(job("merge"), /^ {6}merged: \$\{\{ steps\.merge\.outputs\.merged \}\}$/m);
    assert.match(job("merge"), /^ {8}id: merge$/m);
  });

  it("merges only in an app that asked for it", () => {
    const upgrade = { result: "success", outputs: { changed: "true" } };
    assert.equal(starts("merge", { "merge-patches": false }, { upgrade }), false);
    assert.equal(starts("merge", { "merge-patches": true }, { upgrade }), true);
    for (const name of ["merge-patches", "candidate"]) {
      assert.match(
        workflow,
        new RegExp(`^ {6}${name}:\\n(?: {8}.+\\n)+? {8}default: false$`, "m"),
        `${name} is off unless an app turns it on`,
      );
    }
  });

  it("opens a pull request, whatever became of `merge`, unless it merged", () => {
    const upgrade = { result: "success", outputs: { changed: "true" } };
    const opens = (merge, from = upgrade) => starts("open", {}, { upgrade: from, merge });
    assert.equal(opens({ result: "skipped", outputs: {} }), true, "without `merge-patches`");
    assert.equal(opens({ result: "failure", outputs: {} }), true, "after one that failed");
    assert.equal(opens({ result: "success", outputs: { merged: "false" } }), true);
    assert.equal(opens({ result: "success", outputs: { merged: "true" } }), false);
    const skipped = { result: "skipped", outputs: {} };
    assert.equal(opens(skipped, { result: "failure", outputs: {} }), false);
    assert.equal(opens(skipped, { result: "success", outputs: { changed: "false" } }), false);
  });

  it("only tries with `candidate`, and never without", () => {
    const skipped = { result: "skipped", outputs: {} };
    const started = (inputs, needs) => jobs.filter((name) => starts(name, inputs, needs));
    assert.deepEqual(
      started({ candidate: true, "merge-patches": true }, { upgrade: skipped, merge: skipped }),
      ["try"],
    );
    const upgrade = { result: "success", outputs: { changed: "true" } };
    assert.deepEqual(
      started({ candidate: false, "merge-patches": false }, { upgrade, merge: skipped }),
      ["upgrade", "open"],
    );
  });

  it("tells both jobs that write the same, and the truth about what is left", () => {
    for (const name of ["merge", "open"]) {
      assert.deepEqual(environment(name), {
        GH_TOKEN: "github.token",
        GH_REPO: "github.repository",
        BASE: "inputs.base",
        BASE_SHA: "needs.upgrade.outputs.base-sha",
        LEFT: "needs.upgrade.outputs.left",
        CI_FILE: "inputs.ci",
      });
    }
    const upgrade = job("upgrade");
    assert.match(upgrade, /^ {6}left: \$\{\{ steps\.upgrade\.outputs\.left \}\}$/m);
    // Which commit it builds on is no choice of the code that runs in the job: it's
    // what the first step, a checkout, found.
    assert.match(upgrade, /^ {6}base-sha: \$\{\{ steps\.app\.outputs\.commit \}\}$/m);
    const [, first] = upgrade.split(/^ {4}steps:\n/m);
    assert.match(first, /^ {6}- id: app\n {8}uses: actions\/checkout@/);
  });
});

describe("the callers", () => {
  /** The YAML blocks of a document that call the workflow. */
  const callers = (file) =>
    [...read(file).matchAll(/^( *)```yaml\n([\s\S]*?)^\1```$/gm)]
      .map(([, indent, text]) => text.replaceAll(new RegExp(`^${indent}`, "gm"), ""))
      .filter((text) => text.includes("upgrade-app.yml@main"));
  const skill = callers("packages/skills/skills/quickdraw-upgrade/SKILL.md");

  it("are the same in the skill and in docs/releasing.md", () => {
    assert.equal(skill.length, 2);
    assert.deepEqual(callers("docs/releasing.md"), skill);
  });

  it("give every right that a job of the workflow asks for", () => {
    // GitHub refuses the whole run otherwise, also for a job that is skipped.
    const asked = new Set(
      jobs.flatMap((name) => permissions(job(name))).filter((right) => right.endsWith("write")),
    );
    for (const caller of skill) {
      const given = /permissions: \{ (.+) \}/.exec(caller)[1].split(", ");
      assert.deepEqual(given.toSorted(), [...asked].toSorted());
    }
  });

  it("pass only inputs that the workflow has", () => {
    const inputs = new Set([...workflow.matchAll(/^ {6}([\w-]+):$/gm)].map((input) => input[1]));
    for (const caller of skill) {
      for (const [, name] of caller.slice(caller.indexOf("with:")).matchAll(/^ {6}([\w-]+):/gm)) {
        assert.ok(inputs.has(name), name);
      }
    }
  });
});
