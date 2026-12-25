// Puts the new version into the app's manifests and installs it. When that
// fails, the manifests and bun.lock are put back as they were.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { call } from "../call";
import type { OpenApp } from "./app";
import { installedPackages, LOCKFILE } from "./lockfile";
import {
  type Entry,
  type Manifest,
  movedRange,
  PACKAGES,
  pointsElsewhere,
  withRanges,
} from "./manifests";
import type { Target } from "./target";

/** What an entry asks for after the upgrade; `undefined` when it stays as it is. */
function rangeAfter(target: Target, entry: Entry): string | undefined {
  if (pointsElsewhere(entry)) {
    return undefined;
  }
  return target.folder === undefined
    ? movedRange(entry.range, target.version)
    : target.exactly(entry.name);
}

/** The manifests that the upgrade changes. */
export function manifestsToChange(app: OpenApp, target: Target): Manifest[] {
  return app.manifests.filter(({ entries }) =>
    entries.some((entry) => (rangeAfter(target, entry) ?? entry.range) !== entry.range),
  );
}

function write(app: OpenApp, rangeOf: (entry: Entry) => string | undefined): void {
  for (const manifest of app.manifests) {
    writeFileSync(join(app.root, manifest.file), withRanges(manifest, rangeOf));
  }
}

/**
 * What bun says when npm has only a part of `version` so far, or `undefined`. npm
 * names a version some minutes before it has the files, and the packages of a
 * release come one after another.
 */
function missingOnNpm(lines: readonly string[], version: string): string | undefined {
  return lines.find(
    (line) =>
      line.includes("quickdraw-") &&
      (line.endsWith(`-${version}.tgz - 404`) ||
        (line.includes(`No version matching "${version}"`) &&
          line.endsWith("(but package exists)"))),
  );
}

/** Installs what the manifests ask for, and returns bun's warnings. */
function bunInstall(app: OpenApp, version: string): string[] {
  // --ignore-scripts, so that an upgrade in CI runs no third-party script.
  const { status, output } = call("bun", ["install", "--ignore-scripts"], app.root);
  const lines = output.split("\n").map((line) => line.trimEnd());
  if (status !== 0) {
    const missing = missingOnNpm(lines, version);
    throw new Error(
      missing === undefined
        ? `bun install failed (exit code ${String(status)})\n${output}`
        : `npm is still putting ${version} up: it names the version and doesn't have all of its files yet. Try again in a few minutes.\n${missing}`,
    );
  }
  return lines.filter((line) => line.startsWith("warn"));
}

/** Fails when bun gave a workspace something else than the target. */
function verify(app: OpenApp, target: Target): void {
  const wrong = installedPackages(app.read(LOCKFILE) ?? "", PACKAGES).filter(
    ({ name, resolved }) => !target.is(name, resolved),
  );
  if (wrong.length === 0) {
    return;
  }
  const lines = wrong.map(({ workspace, name, resolved }) => {
    const file = workspace === "" ? "package.json" : `${workspace}/package.json`;
    const entry = app.manifests
      .find((manifest) => manifest.file === file)
      ?.entries.find((candidate) => candidate.name === name);
    const asks = entry === undefined ? "" : `:${String(entry.line)} asks for "${entry.range}" and`;
    return `  ${file}${asks} gets ${name} ${resolved}`;
  });
  throw new Error(
    `bun did not install ${target.version} everywhere. Give these entries \`^\`, \`~\` or an exact version first:\n${lines.join("\n")}`,
  );
}

/**
 * Moves the app's manifests and its lockfile to `target`. Returns what bun warned
 * about, that a patch of the old version no longer applies for example.
 */
export function install(app: OpenApp, target: Target): string[] {
  const lockfile = app.read(LOCKFILE) ?? "";
  target.provide();
  try {
    // bun takes the newest version that a range allows, so `^5.1.5` alone would
    // install 5.1.6. The version itself goes in first, and once it's locked, bun
    // keeps it for the range.
    write(app, (entry) => (pointsElsewhere(entry) ? undefined : target.exactly(entry.name)));
    const warnings = bunInstall(app, target.version);
    if (target.folder === undefined) {
      write(app, (entry) => rangeAfter(target, entry));
      warnings.push(...bunInstall(app, target.version));
    }
    verify(app, target);
    return [...new Set(warnings)];
  } catch (error) {
    write(app, () => undefined);
    writeFileSync(join(app.root, LOCKFILE), lockfile);
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(`quickdraw-codemod: ${why}\nThe manifests and ${LOCKFILE} are as they were.`, {
      cause: error,
    });
  }
}
