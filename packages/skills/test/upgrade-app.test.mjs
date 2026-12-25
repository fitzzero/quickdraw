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

describe("the workflow that upgrades an app", () => {
  it("has these jobs, is only ever called, and gives no right by itself", () => {
    const found = lines
      .slice(lines.indexOf("jobs:"))
      .flatMap((line) => /^ {2}(\S+):$/.exec(line)?.[1] ?? []);
    assert.deepEqual(found, jobs);
    assert.match(workflow, /^on:\n {2}workflow_call:\n/m);
    assert.doesNotMatch(workflow, /pull_request_target|secrets/);
    assert.match(workflow, /^permissions: \{\}$/m);
    assert.match(workflow, /^ {2}cancel-in-progress: false$/m);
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

  it("writes only from jobs that run its own scripts, git and gh", () => {
    assert.deepEqual(permissions(job("merge")), [
      "actions: read",
      "contents: write",
      "pull-requests: write",
    ]);
    assert.deepEqual(permissions(job("open")), [
      "actions: write",
      "contents: write",
      "pull-requests: write",
    ]);
    for (const name of ["merge", "open"]) {
      const text = job(name);
      const runs = [...text.matchAll(/^ +(?:- )?run: (.+)$/gm)].map((run) => run[1]);
      assert.equal(runs.length, 1);
      assert.match(runs[0], new RegExp(`^bash \\.\\./workflow/scripts/upgrade-app-${name}\\.sh `));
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

  it("names the command in one place", () => {
    const script = read("scripts/upgrade-app.sh");
    assert.equal(
      script.match(/^codemod=\(bunx @fitzzero\/quickdraw-codemod@latest\)$/gm).length,
      1,
    );
    assert.doesNotMatch(workflow, /quickdraw-codemod@/);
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
