#!/usr/bin/env node
// A Claude Code PreToolUse hook for Bash: refuses `bun <script>` when the
// project's package.json has a script of that name, which `bun run <script>`
// runs. Bare, a name bun has a command of its own for (`bun test`, `bun build`,
// `bun audit`) runs that command and skips the script without a word.
//
// `quickdraw-skills link` links it to `.claude/hooks/no-bare-bun.mjs`; it runs
// once the repo's own `.claude/settings.json` names it (this package's README
// has the lines to copy).
//
// Exit 2 refuses the command, and Claude Code passes stderr, not stdout, to the
// agent. Everything else exits 0, input it cannot read included: a guard that
// fails must not stop every command.
//
// It is Node and not a shell script so that it behaves the same everywhere:
// `grep -P` does not exist on macOS, where a guard built on it let everything
// through.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

/** bun's own commands that stay allowed when a script has the same name. */
const ALLOWED = new Set([
  "run",
  "x",
  "install",
  "add",
  "remove",
  "update",
  "link",
  "unlink",
  "pm",
  "init",
  "create",
  "upgrade",
  "completions",
  "repl",
  "exec",
]);

/** The value `text` holds as JSON, or `undefined`. */
function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * `text` as a pattern that matches only itself. Not `RegExp.escape`, which a
 * node older than 24 on the PATH lacks: the hook would crash there, and a
 * crashed hook blocks nothing.
 */
function escapeForRegExp(text) {
  return text.replace(/[\\^$.*+?()[\]{}|]/g, String.raw`\$&`);
}

/** The script names in the project's package.json, none when it has none or cannot be read. */
function scriptNames() {
  const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  let text;
  try {
    text = readFileSync(join(root, "package.json"), "utf8");
  } catch {
    return [];
  }
  const scripts = parse(text)?.scripts;
  return typeof scripts === "object" && scripts !== null ? Object.keys(scripts) : [];
}

/** The first script `command` runs as `bun <script>`, or `undefined`. */
function bareScript(command) {
  const names = scriptNames()
    .filter((name) => name !== "" && !ALLOWED.has(name))
    .sort((a, b) => b.length - a.length)
    .map(escapeForRegExp);
  if (names.length === 0) {
    return undefined;
  }
  // The gap after `bun` stays on one line, unless a backslash continues it: a
  // line that ends in `bun` (`which bun`) says nothing about the next one.
  const gap = String.raw`(?:[^\S\n]|\\\n)+`;
  const pattern = new RegExp(String.raw`(?<![\w-])bun${gap}(${names.join("|")})(?=[\s;&|)]|$)`);
  return pattern.exec(command)?.[1];
}

let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) {
  input += chunk;
}

const command = parse(input)?.tool_input?.command;
const script = typeof command === "string" ? bareScript(command) : undefined;
if (script !== undefined) {
  process.stderr.write(
    `BLOCKED: Use 'bun run ${script}' instead of 'bun ${script}'.\n` +
      `Without 'run', bun picks its own command of that name over the package.json script when it has one (test, build, audit).\n`,
  );
  process.exitCode = 2;
}
