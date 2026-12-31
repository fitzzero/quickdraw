#!/usr/bin/env node
/**
 * The `quickdraw-audit` command: `bun audit` over an app's bun.lock, without the
 * advisories that the app ignores (USAGE below).
 *
 * It needs no install, because it reads bun.lock and package.json alone. So
 * .github/workflows/app-ci.yml and app-advisories.yml run this file from a checkout
 * of this repository: it imports nothing but Node, and looks for the app where it's
 * told, never beside itself.
 *
 * An app ignores an advisory in its root package.json, beside `overrides`:
 *
 *   "auditIgnore": [
 *     {
 *       "id": "GHSA-g7r4-m6w7-qqqr",
 *       "package": "esbuild",
 *       "copy": "which copy it is, and which parent brings it",
 *       "reason": "why the advisory doesn't reach the app",
 *       "until": "when the entry comes out"
 *     }
 *   ]
 *
 * An entry covers every copy of its package, and one that matches nothing any more
 * fails the audit. An advisory is known by its package and its GHSA id, because
 * `bun audit` doesn't say which copy it found: a second affected copy of a package
 * that already has the advisory doesn't count as new.
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const USAGE = `Usage: quickdraw-audit [--dir <app>] [--new-since <ref>] [--markdown]

Fails on the open advisories of an app's dependencies, by its bun.lock.

  --dir <app>        the app's root, with package.json and bun.lock (default: here)
  --new-since <ref>  fail only on what the checkout adds to this commit
  --markdown         print the report as Markdown, and nothing without findings

An advisory that doesn't reach the app is ignored under "auditIgnore" in the root
package.json, with "id", "package", "copy", "reason" and "until".

Exit codes: 0 nothing to do, 1 findings, 2 the audit could not run.
`;

const FIELDS = ["id", "package", "copy", "reason", "until"];

/** The audit itself failed: it says nothing about the dependencies. */
export class AuditError extends Error {}

const keyOf = (entry) => `${entry.package} ${entry.id}`;

/**
 * The advisories in the output of `bun audit --json`, one for each package
 * and GHSA id. Without a network bun prints nothing there and exits 1, as it
 * does for a finding, so anything but a JSON object is an error.
 */
export function parseAudit(stdout) {
  let report;
  try {
    report = JSON.parse(stdout);
  } catch {
    throw new AuditError("bun audit printed no JSON");
  }
  if (report === null || typeof report !== "object" || Array.isArray(report)) {
    throw new AuditError("bun audit printed JSON of an unknown shape");
  }
  const found = new Map();
  for (const [name, advisories] of Object.entries(report)) {
    if (!Array.isArray(advisories)) {
      throw new AuditError(`bun audit printed no list of advisories for ${name}`);
    }
    for (const { id, url, severity, title } of advisories) {
      const ghsa = /GHSA(?:-[0-9a-z]{4}){3}/.exec(url ?? "")?.[0];
      const advisory = { package: name, id: ghsa ?? String(id), url, severity, title };
      found.set(keyOf(advisory), advisory);
    }
  }
  return [...found.values()];
}

/**
 * What the audit fails on. `open`: the advisories in `head` that no entry
 * ignores. `stale`: the entries that match nothing in `head`. With a `base`,
 * both leave out what was already so there, and `known` counts the open
 * advisories left out.
 */
export function judge({ head, base, ignores }) {
  const inHead = new Set(head.map(keyOf));
  const inBase = base && new Set(base.map(keyOf));
  const ignored = new Set(ignores.map(keyOf));
  const unignored = head.filter((advisory) => !ignored.has(keyOf(advisory)));
  const open = unignored.filter((advisory) => !inBase?.has(keyOf(advisory)));
  const stale = ignores.filter(
    (entry) => !inHead.has(keyOf(entry)) && (!inBase || inBase.has(keyOf(entry))),
  );
  return { open, stale, known: unignored.length - open.length };
}

/** As a code span: a title from outside then mentions nobody and links nothing. */
const code = (text) => `\`${String(text).replace(/`/g, "'").replace(/\s+/g, " ")}\``;
const row = (cells) => `| ${cells.map((cell) => cell.replace(/\|/g, "\\|")).join(" | ")} |`;

/** The findings as Markdown, or "" when there are none. */
export function toMarkdown({ open, stale }) {
  const parts = [];
  if (open.length > 0) {
    parts.push(
      [
        row(["Package", "Severity", "Advisory", "Title"]),
        row(["---", "---", "---", "---"]),
        ...open.map((advisory) =>
          row([
            code(advisory.package),
            String(advisory.severity),
            advisory.url ? `[${advisory.id}](${advisory.url})` : advisory.id,
            code(advisory.title),
          ]),
        ),
      ].join("\n"),
      "Update the package or lift it with an entry in `overrides`. Ignore it under `auditIgnore` in `package.json` only with a reason and an end.",
    );
  }
  if (stale.length > 0) {
    parts.push(
      "These entries of `auditIgnore` in `package.json` match nothing any more. Take them out:",
      stale.map((entry) => `- ${code(entry.package)} ${entry.id}`).join("\n"),
    );
  }
  return parts.join("\n\n");
}

/** The result as a terminal shows it, also when there is nothing to do. */
export function toText({ open, stale, known }, since) {
  const lines = [];
  if (open.length > 0) {
    lines.push(since ? `Advisories this change adds to ${since}:` : "Open advisories:");
    for (const { package: name, severity, id, title, url } of open) {
      lines.push(`  ${name} (${severity}) ${id}: ${title}`, `    ${url}`);
    }
    lines.push(
      'Update the package or lift it with an entry in "overrides". Ignore it under "auditIgnore" in package.json only with a reason and an end.',
    );
  }
  if (stale.length > 0) {
    lines.push('Under "auditIgnore" in package.json, but nothing matches any more. Take them out:');
    for (const entry of stale) {
      lines.push(`  ${keyOf(entry)}`);
    }
  }
  if (lines.length === 0) {
    lines.push(since ? `No advisories added to ${since}.` : "No open advisories.");
  }
  if (known > 0) {
    lines.push(`${known} open already on ${since}: the daily check reports those.`);
  }
  return lines.join("\n");
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    timeout: 120_000,
  });
  if (result.error) {
    throw new AuditError(`${command} did not run: ${result.error.message}`);
  }
  return result;
}

function auditIn(directory) {
  const { stdout, stderr, status } = run("bun", ["audit", "--json"], directory);
  let advisories;
  try {
    advisories = parseAudit(stdout);
  } catch (error) {
    if (error instanceof AuditError) {
      error.message += `\n${stderr.trim()}`;
    }
    throw error;
  }
  if (status !== 0 && advisories.length === 0) {
    throw new AuditError(`bun audit exited ${status} without an advisory\n${stderr.trim()}`);
  }
  return advisories;
}

/** An app's root package.json. */
function readManifest(directory) {
  const file = join(directory, "package.json");
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new AuditError(`cannot read ${file}: ${error.message}`);
  }
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new AuditError(`${file} holds no JSON object`);
  }
  return manifest;
}

/**
 * The advisories that an app ignores: `auditIgnore` of its root package.json. One
 * that lacks a field is an error, so that nobody ignores an advisory without saying
 * why and until when.
 */
export function readIgnores(directory) {
  const { auditIgnore = [] } = readManifest(directory);
  if (!Array.isArray(auditIgnore)) {
    throw new AuditError('"auditIgnore" in package.json has to be a list');
  }
  for (const [index, entry] of auditIgnore.entries()) {
    const missing = FIELDS.filter(
      (field) => typeof entry?.[field] !== "string" || entry[field].trim() === "",
    );
    if (missing.length > 0) {
      throw new AuditError(
        `entry ${index + 1} of "auditIgnore" in package.json needs a text for ${missing.map((field) => `"${field}"`).join(", ")}`,
      );
    }
  }
  return auditIgnore;
}

/** The advisories of another commit, from its lockfile alone (no install). */
function auditAt(ref, root) {
  const commit = run("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], root);
  if (commit.status !== 0) {
    throw new AuditError(`no commit ${ref} in this checkout`);
  }
  const sha = commit.stdout.trim();
  const listed = run("git", ["ls-tree", "--name-only", sha, "bun.lock"], root);
  if (listed.status !== 0) {
    throw new AuditError(`cannot read ${ref}\n${listed.stderr.trim()}`);
  }
  // A base without a lockfile vouches for nothing: every advisory is new.
  if (listed.stdout.trim() === "") {
    return [];
  }

  const directory = mkdtempSync(join(tmpdir(), "quickdraw-audit-"));
  try {
    for (const file of ["bun.lock", "package.json"]) {
      // `./`, because git takes a bare path from the repository's root, and the app
      // can be in a folder of it.
      const shown = run("git", ["show", `${sha}:./${file}`], root);
      if (shown.status !== 0) {
        throw new AuditError(`no ${file} at ${ref}\n${shown.stderr.trim()}`);
      }
      writeFileSync(join(directory, file), shown.stdout);
    }
    return auditIn(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function options(args) {
  try {
    const { values } = parseArgs({
      args,
      options: {
        dir: { type: "string", default: "." },
        "new-since": { type: "string" },
        markdown: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
    // An empty one is a variable that was never set, and no audit of everything.
    if (values.dir === "" || values["new-since"] === "") {
      throw new Error("--dir and --new-since need a value");
    }
    return values;
  } catch (error) {
    throw new AuditError(`${error.message}\n\n${USAGE}`);
  }
}

function main(args) {
  const { dir, "new-since": since, markdown, help } = options(args);
  if (help) {
    process.stdout.write(USAGE);
    return 0;
  }
  const root = resolve(dir);
  const ignores = readIgnores(root);
  if (!existsSync(join(root, "bun.lock"))) {
    throw new AuditError(`no bun.lock in ${root}`);
  }
  const base = since === undefined ? undefined : auditAt(since, root);
  const result = judge({ head: auditIn(root), base, ignores });
  const report = markdown ? toMarkdown(result) : toText(result, since);
  if (report !== "") {
    process.stdout.write(`${report}\n`);
  }
  return result.open.length + result.stale.length > 0 ? 1 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    const why = error instanceof AuditError ? error.message : error.stack;
    process.stderr.write(`quickdraw-audit: the audit could not run: ${why}\n`);
    process.exitCode = 2;
  }
}
