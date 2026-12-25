#!/usr/bin/env node
// quickdraw-skills: links this package's agent rules, skills and hooks into a
// consumer repo's `.claude/` as relative symlinks, the way
// `@rallycry/conveyor-skills` links its skills:
//
//   .claude/skills/<name>     -> node_modules/@fitzzero/quickdraw-skills/skills/<name>
//   .claude/rules/<name>.md   -> node_modules/@fitzzero/quickdraw-skills/rules/<name>.md
//   .claude/hooks/<name>.mjs  -> node_modules/@fitzzero/quickdraw-skills/hooks/<name>.mjs
//
// A linked hook runs only once the repo's own `.claude/settings.json` names it:
// this command never edits settings.
//
// Claude Code follows symlinks there and skips broken ones, so the links are
// safe to commit: they are dead on a fresh clone and come alive at the first
// install, and their content always matches the installed version.
//
// Usage:
//   quickdraw-skills link           create or refresh the links, prune stale ones (the default)
//   quickdraw-skills link --check   change nothing; exit 1 when a link is missing, stale or dangling
//   quickdraw-skills link --check --strict
//                                   also exit 1 when a rule, skill or hook is not linked because a file,
//                                   another package's link or a symlinked .claude holds its place
//
// Only links this package owns (their target has the path segments
// `@fitzzero/quickdraw-skills/<kind>/`, with `skills`, `rules` or `hooks` as the
// kind, or lands in this package's directory) are ever replaced or pruned. A real
// file or directory, and another package's link, are left alone with a
// warning, even when they take the name of one of this package's rules,
// skills or hooks: that is how an app keeps its own version of one. `--check --strict`
// counts each of them as a problem, for a repo that keeps no copies of its own.
//
// Links are only written into real directories of the repo: when `.claude`
// or `.claude/<kind>` is a symlink, or resolves outside the repo, that kind is
// left alone with a warning, since relative links written through it would
// land elsewhere (a shared or global directory) and resolve against it.
//
// The repo is the project that installs this package: the nearest directory
// above the working directory with a `package.json` and
// `node_modules/@fitzzero/quickdraw-skills`, whatever `.git` is around it (the
// 5.1 audit's CLIENT-7: run by a consumer's `prepare` inside a dotfiles repo
// in the home directory, it linked into `~/.claude`). It never links into the
// home directory itself, whose `.claude` holds every project's settings.

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const PACKAGE = "@fitzzero/quickdraw-skills";

const USAGE = `Usage: quickdraw-skills link [--check] [--strict]

  link            link this package's rules into .claude/rules, its skills into
                  .claude/skills and its hooks into .claude/hooks of the
                  project that installs the package (the nearest package.json
                  above the working directory with
                  node_modules/@fitzzero/quickdraw-skills), and prune links to
                  rules, skills or hooks it no longer ships; a hook runs only
                  once .claude/settings.json names it, which this never edits
  link --check    change nothing; exit 1 when a link is missing, stale or dangling
  link --check --strict
                  also exit 1 when a rule, skill or hook is not linked because a
                  real file or directory, another package's link, or a
                  symlinked .claude or .claude/<kind> holds its place
`;

/** The kinds of entry this package links: skill directories, rule files and hook scripts. */
const KINDS = [
  { name: "skills", isEntry: (entry) => entry.isDirectory() },
  { name: "rules", isEntry: (entry) => entry.isFile() && entry.name.endsWith(".md") },
  { name: "hooks", isEntry: (entry) => entry.isFile() && entry.name.endsWith(".mjs") },
];

function warn(message) {
  process.stderr.write(`quickdraw-skills: warning: ${message}\n`);
}

function fail(message) {
  process.stderr.write(`quickdraw-skills: ${message}\n`);
  process.exit(1);
}

/**
 * The nearest directory from `start` up that has a `package.json` and
 * installs this package (`node_modules/@fitzzero/quickdraw-skills/package.json`):
 * the project whose install runs the link. A `.git` around it plays no part.
 */
function findProjectRoot(start) {
  const installed = join("node_modules", ...PACKAGE.split("/"), "package.json");
  let dir = start;
  for (;;) {
    if (existsSync(join(dir, "package.json")) && existsSync(join(dir, installed))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
}

/** True when `dir` is the home directory, through any symlink. */
function isHome(dir) {
  try {
    return realpathSync(dir) === realpathSync(homedir());
  } catch {
    return false;
  }
}

function isSymlink(path) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** True when `path` exists without following a symlink: a file, a directory, or a link. */
function occupied(path) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** The target of the symlink at `path`, with the platform's separator. */
function targetOf(path) {
  return readlinkSync(path).split("/").join(sep);
}

function parseArgs(args) {
  const known = new Set(["link", "--check", "--strict", "--help", "-h"]);
  const unknown = args.find((arg) => !known.has(arg));
  if (unknown !== undefined) {
    process.stderr.write(`quickdraw-skills: unknown argument "${unknown}"\n\n${USAGE}`);
    process.exit(2);
  }
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(USAGE);
    process.exit(0);
  }
  const check = args.includes("--check");
  const strict = args.includes("--strict");
  if (strict && !check) {
    process.stderr.write(`quickdraw-skills: --strict requires --check\n\n${USAGE}`);
    process.exit(2);
  }
  return { check, strict };
}

const { check, strict } = parseArgs(process.argv.slice(2));

// This package's own directory, through any install symlink (bun and pnpm may
// install it as a link into their store).
const packageDir = realpathSync(dirname(dirname(fileURLToPath(import.meta.url))));
const repoRoot = findProjectRoot(process.cwd());
if (repoRoot === undefined) {
  fail(`found no package.json above the working directory that installs ${PACKAGE}`);
}
if (isHome(repoRoot)) {
  fail(
    "refusing to link into the home directory (~/.claude holds every project's settings): run quickdraw-skills link from the app's repo",
  );
}

/**
 * What one kind links: its entries, where the links go, and the directory
 * they point into. Links name the project's stable
 * `node_modules/@fitzzero/quickdraw-skills` path, which the project root
 * always installs, so committed links never embed a package store's hashed
 * path; only an installed copy that lacks this kind's directory (a broken
 * install) makes them point at the package that runs.
 */
function planKind(kind) {
  const sourceDir = join(packageDir, kind.name);
  if (!existsSync(sourceDir)) {
    fail(`no ${kind.name} directory at ${sourceDir} (a broken install?)`);
  }
  const stableDir = join(repoRoot, "node_modules", ...PACKAGE.split("/"), kind.name);
  const names = readdirSync(sourceDir, { withFileTypes: true })
    .filter((entry) => kind.isEntry(entry))
    .map((entry) => entry.name)
    .sort();
  return {
    kind: kind.name,
    names,
    sourceDir,
    linkDir: join(repoRoot, ".claude", kind.name),
    targetDir: existsSync(stableDir) ? stableDir : sourceDir,
  };
}

/** True when the path `target` has the segments `@fitzzero/quickdraw-skills/<kind>/` in it. */
function namesPackage(target, kind) {
  const segments = target.split(sep);
  const [scope, name] = PACKAGE.split("/");
  return segments.some(
    (segment, index) =>
      segment === scope &&
      segments[index + 1] === name &&
      segments[index + 2] === kind &&
      index + 3 < segments.length,
  );
}

/** True when `path` lies inside `dir`. */
function inside(path, dir) {
  return path.startsWith(`${dir}${sep}`);
}

/**
 * True when the symlink at `linkPath` belongs to this package: its target
 * names the installed package, or it lands in this package's directory (as
 * written, or through any symlink on the way).
 */
function ownedBy(plan, linkPath) {
  const target = targetOf(linkPath);
  if (namesPackage(target, plan.kind)) {
    return true;
  }
  const landing = resolve(dirname(linkPath), target);
  if (inside(landing, plan.sourceDir)) {
    return true;
  }
  try {
    return inside(realpathSync(landing), plan.sourceDir);
  } catch {
    return false;
  }
}

/**
 * Why this package's links cannot go into `.claude/<kind>`, or `undefined`:
 * `.claude` or `.claude/<kind>` is a symlink, or resolves outside the repo.
 * A directory that does not exist yet is created inside the repo.
 */
function refusal(plan) {
  const realRoot = realpathSync(repoRoot);
  for (const [dir, shown] of [
    [dirname(plan.linkDir), ".claude"],
    [plan.linkDir, `.claude/${plan.kind}`],
  ]) {
    if (!occupied(dir)) {
      return undefined;
    }
    if (isSymlink(dir)) {
      return `${shown} is a symlink (to ${targetOf(dir)})`;
    }
    const real = realpathSync(dir);
    if (!inside(real, realRoot)) {
      return `${shown} resolves outside the repo (to ${real})`;
    }
  }
  return undefined;
}

/**
 * What `--check` and `link` found and did, for the summary: `problems` are
 * links out of date, `overrides` the places `--strict` refuses to leave
 * alone.
 */
const tally = { problems: 0, overrides: 0, linked: 0, pruned: 0 };

function problem(message) {
  warn(message);
  tally.problems += 1;
}

/** Something left alone: a warning, and with `--strict` a problem. */
function override(message) {
  warn(message);
  if (strict) {
    tally.overrides += 1;
  }
}

/** Leaves a real file or another package's link at `linkPath` alone, with a warning. */
function leaveAlone(plan, name, linkPath) {
  const shown = `.claude/${plan.kind}/${name}`;
  if (isSymlink(linkPath)) {
    override(`${shown} is a link owned by something else (${targetOf(linkPath)}): left alone`);
  } else {
    override(
      `${shown} exists and is not a link: left alone, so this package's ${name} is not linked`,
    );
  }
}

function linkOne(plan, name) {
  const linkPath = join(plan.linkDir, name);
  const desired = relative(plan.linkDir, join(plan.targetDir, name));
  const isLink = isSymlink(linkPath);
  if (isLink && targetOf(linkPath) === desired) {
    if (!existsSync(linkPath)) {
      problem(`link .claude/${plan.kind}/${name} is dangling (${desired})`);
    }
    return;
  }
  if (occupied(linkPath) && (!isLink || !ownedBy(plan, linkPath))) {
    leaveAlone(plan, name, linkPath);
    return;
  }
  if (check) {
    problem(`link .claude/${plan.kind}/${name} is ${isLink ? "stale" : "missing"}`);
    return;
  }
  try {
    rmSync(linkPath, { force: true });
    symlinkSync(desired, linkPath);
    tally.linked += 1;
    process.stdout.write(`linked .claude/${plan.kind}/${name} -> ${desired}\n`);
  } catch (error) {
    // A filesystem without symlinks (Windows without developer mode) gets a
    // warning, not a failed install.
    warn(`could not link ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Removes (or, with `--check`, reports) this package's links to entries it no longer ships. */
function pruneKind(plan) {
  if (!existsSync(plan.linkDir)) {
    return;
  }
  for (const entry of readdirSync(plan.linkDir)) {
    const linkPath = join(plan.linkDir, entry);
    if (plan.names.includes(entry) || !isSymlink(linkPath) || !ownedBy(plan, linkPath)) {
      continue;
    }
    if (check) {
      problem(
        `link .claude/${plan.kind}/${entry} points to a ${plan.kind} entry this package no longer ships`,
      );
      continue;
    }
    try {
      rmSync(linkPath);
      tally.pruned += 1;
      process.stdout.write(`pruned .claude/${plan.kind}/${entry}\n`);
    } catch (error) {
      warn(`could not prune ${entry}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

const plans = [];
const leftAlone = [];
for (const plan of KINDS.map(planKind)) {
  const refused = refusal(plan);
  if (refused !== undefined) {
    override(
      `${refused}: left alone, since links written through it would not resolve in this repo; make it a real directory to link this package's ${plan.kind}`,
    );
    leftAlone.push(`.claude/${plan.kind}`);
    continue;
  }
  plans.push(plan);
  if (!check) {
    mkdirSync(plan.linkDir, { recursive: true });
  }
  for (const name of plan.names) {
    linkOne(plan, name);
  }
  pruneKind(plan);
}

/** `items` as prose: "a", "a and b", "a, b and c". */
function list(items) {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** `1 hook`, `4 rules`: how many entries a plan links. */
function count({ names, kind }) {
  return `${names.length} ${names.length === 1 ? kind.slice(0, -1) : kind}`;
}

const counts = list(plans.map(count)) || "nothing";
const aside = leftAlone.length === 0 ? "" : `; ${list(leftAlone)} left alone`;
if (check) {
  const failures = [];
  if (tally.problems > 0) {
    failures.push(`${tally.problems} link(s) out of date: run 'quickdraw-skills link'`);
  }
  if (tally.overrides > 0) {
    failures.push(
      `${tally.overrides} rule(s), skill(s) or hook(s) left alone (--strict): remove what holds their place, then run 'quickdraw-skills link'`,
    );
  }
  if (failures.length > 0) {
    fail(failures.join("; "));
  }
  process.stdout.write(`quickdraw-skills: ${counts} linked and up to date${aside}\n`);
} else {
  process.stdout.write(
    `quickdraw-skills: ${counts} in .claude (${tally.linked} updated, ${tally.pruned} pruned)${aside}\n`,
  );
}
