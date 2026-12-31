// What the tests of app-ci.yml and app-advisories.yml share: reading a workflow file as
// text, and running its shell and its scripts on folders made here.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const read = (file) => readFileSync(join(root, file), "utf8");

/** A workflow file without its comments. */
export function load(file) {
  const lines = read(`.github/workflows/${file}`)
    .split("\n")
    .filter((line) => !/^\s*#/.test(line));
  const start = lines.indexOf("jobs:");
  const names = lines.slice(start).flatMap((line) => /^ {2}(\S+):$/.exec(line)?.[1] ?? []);
  const job = (name) => {
    const first = lines.indexOf(`  ${name}:`, start);
    assert.notEqual(first, -1, `${file} has the job ${name}`);
    const end = lines.findIndex((line, index) => index > first && /^ {0,2}\S/.test(line));
    return lines.slice(first, end === -1 ? undefined : end).join("\n");
  };
  const text = lines.join("\n");
  const inputs = text.slice(text.indexOf("    inputs:"), text.indexOf("\nconcurrency:"));
  return {
    text,
    names,
    job,
    inputs: Object.fromEntries(
      [...inputs.matchAll(/^ {6}([\w-]+):\n {8}.+\n {8}type: (\w+)\n {8}default: (.+)$/gm)].map(
        ([, name, type, value]) => [name, `${type} ${value}`],
      ),
    ),
  };
}

/** What a job's `permissions` say, one a line. */
export const permissions = (job) =>
  /^ {4}permissions:\n((?: {6}.+\n)+)/m
    .exec(job)[1]
    .trimEnd()
    .split("\n")
    .map((line) => line.trim());

/** The shell of each step, as the runner writes it into a file. */
export const shells = (text) =>
  [...text.matchAll(/^( +)(?:- )?run: (?:\|\n((?:\1 {2}.*\n|\n)*)|(.+))/gm)].map(
    ([, indent, block, line]) => line ?? block.replaceAll(new RegExp(`^${indent} {2}`, "gm"), ""),
  );

/** The shell of the step of this name. */
export function shellOf(job, name) {
  const step = `${job}\n`.split(/^ {6}- /m).find((text) => text.startsWith(`name: ${name}\n`));
  assert.ok(step, `there is a step '${name}'`);
  return shells(step)[0];
}

const temporary = realpathSync(mkdtempSync(join(tmpdir(), "app-ci-test-")));
after(() => rmSync(temporary, { recursive: true, force: true }));

/** A folder with these files. A value that is no text is written as JSON. */
export function folder(files) {
  const made = mkdtempSync(join(temporary, "f-"));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(made, file)), { recursive: true });
    writeFileSync(
      join(made, file),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
  return made;
}

/** A folder for PATH with these commands in it. */
export function commands(scripts) {
  const made = folder(scripts);
  for (const name of Object.keys(scripts)) {
    chmodSync(join(made, name), 0o755);
  }
  return made;
}

/** Runs a command, and gives back how it ended and what it printed. */
export function run(command, args, { cwd, env = {}, path } = {}) {
  const { status, stdout, stderr } = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      ...env,
      PATH: path ? `${path}${delimiter}${process.env.PATH}` : process.env.PATH,
    },
  });
  return { status, stdout, stderr };
}
/** As `shell: bash` does on a runner. */
export const bash = (text, options) => run("bash", ["-eo", "pipefail", "-c", text], options);
