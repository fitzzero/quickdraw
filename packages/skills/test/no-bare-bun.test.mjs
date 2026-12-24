// Tests of the `no-bare-bun` hook (run with `node --test`), as Claude Code runs
// it: a child process with the tool call's JSON on stdin. A hook that crashes
// looks like one that allows, so an allowed command must also print nothing.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const hook = join(dirname(fileURLToPath(import.meta.url)), "..", "hooks", "no-bare-bun.mjs");
const SCRIPTS = Object.fromEntries(
  ["dev", "test", "test:unit", "build:prod", "check", "audit", "install", "a.c"].map((name) => [
    name,
    "true",
  ]),
);

const dirs = [];
after(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A throwaway project, with `manifest` as its package.json's text (none when `undefined`). */
function project(manifest) {
  const dir = mkdtempSync(join(tmpdir(), "no-bare-bun-"));
  dirs.push(dir);
  if (manifest !== undefined) {
    writeFileSync(join(dir, "package.json"), manifest);
  }
  return dir;
}

const app = project(JSON.stringify({ scripts: SCRIPTS }));

/** Runs the hook on `input` for the project at `dir`, named by the environment. */
function runInput(input, dir = app, { path = hook } = {}) {
  const env = { ...process.env, CLAUDE_PROJECT_DIR: dir };
  return spawnSync(process.execPath, [path], { env, input, encoding: "utf8" });
}

function runCommand(command, dir, options) {
  return runInput(JSON.stringify({ tool_name: "Bash", tool_input: { command } }), dir, options);
}

function assertRefused(result, script) {
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, "");
  const [blocked, why, ...rest] = result.stderr.split("\n");
  assert.equal(blocked, `BLOCKED: Use 'bun run ${script}' instead of 'bun ${script}'.`);
  assert.match(why, /package\.json script/);
  assert.deepEqual(rest, [""]);
}

function assertAllowed(result) {
  assert.deepEqual([result.status, result.stdout, result.stderr], [0, "", ""]);
}

describe("no-bare-bun refuses", () => {
  for (const [command, script] of [
    ["bun test", "test"],
    ["cd apps/web && bun test --watch", "test"],
    ["bun build:prod", "build:prod"],
    ["bun check|cat", "check"],
    ["echo a\nbun test", "test"],
    ["bun test\necho a", "test"],
    ["bun test;echo a", "test"],
    ["bun test&", "test"],
    ["(bun test)", "test"],
    ["bun  \\\n  test", "test"],
    ["bun test:unit", "test:unit"],
    ["bun run dev && bun test", "test"],
    // One of bun's own commands, and still a script here.
    ["bun audit", "audit"],
    ["bun a.c", "a.c"],
  ]) {
    it(JSON.stringify(command), () => assertRefused(runCommand(command), script));
  }
});

describe("no-bare-bun allows", () => {
  for (const command of [
    "bun run test",
    "bunx test",
    // A script here too, but a command that stays bun's.
    "bun install",
    "bun testing",
    "bun test:other",
    "bun run --cwd apps/api dev",
    "bun abc",
    "bun",
    "which bun\ntest -f package.json",
    "git status",
  ]) {
    it(JSON.stringify(command), () => assertAllowed(runCommand(command)));
  }
});

describe("no-bare-bun, by project and input", () => {
  it("reads the working directory's package.json without CLAUDE_PROJECT_DIR", () => {
    const env = { ...process.env };
    delete env.CLAUDE_PROJECT_DIR;
    const input = JSON.stringify({ tool_input: { command: "bun test" } });
    const run = (cwd) => spawnSync(process.execPath, [hook], { cwd, env, input, encoding: "utf8" });
    assertRefused(run(app), "test");
    assertAllowed(run(project()));
  });

  it("reads the scripts on every call", () => {
    const dir = project(JSON.stringify({ scripts: {} }));
    assertAllowed(runCommand("bun lint", dir));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { lint: "true" } }));
    assertRefused(runCommand("bun lint", dir), "lint");
  });

  it("works through a link, the way a repo runs it", () => {
    const link = join(project(), "no-bare-bun.mjs");
    symlinkSync(hook, link);
    assertRefused(runCommand("bun test", app, { path: link }), "test");
  });

  for (const [title, manifest] of [
    ["no package.json", undefined],
    ["a package.json without scripts", "{}"],
    ["scripts that are not an object", '{ "scripts": null }'],
    ["a package.json that is null", "null"],
    ["a package.json that is not JSON", "{ nope"],
  ]) {
    it(`allows everything with ${title}`, () => {
      assertAllowed(runCommand("bun test", project(manifest)));
    });
  }

  for (const input of ["", "not JSON", "null", "{}", '{"tool_input":{"command":["bun test"]}}']) {
    it(`allows input it cannot read: ${JSON.stringify(input)}`, () => {
      assertAllowed(runInput(input));
    });
  }
});
