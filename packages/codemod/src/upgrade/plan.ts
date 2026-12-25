// What an upgrade starts from and goes to, read before anything is written:
// the app, the version it has, the target and the notes between the two. Every
// reason not to start is found here.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { git, type OpenApp, openApp } from "./app";
import { type Installed, installedPackages, LOCKFILE } from "./lockfile";
import { PACKAGES } from "./manifests";
import type { UpgradeNote } from "./notes";
import { packed, published, type Target } from "./target";
import { compareVersions, isVersion, type NoteVersions, UNRELEASED } from "./versions";

/** The notes an upgrade knows, and what they came with. */
export interface NoteBook {
  /** This package's own version: it knows no note of a later one. */
  readonly version: string;
  readonly notes: readonly UpgradeNote[];
  readonly versions: () => NoteVersions;
}

/** Options of one upgrade. */
export interface UpgradeOptions {
  /** The app's repository root. */
  readonly root: string;
  /** A version, or npm's name for one (`latest`, `next`). */
  readonly to: string;
  /** A folder of packed packages, taken instead of npm's. */
  readonly from?: string;
  /** `dry-run` and `check` write nothing. */
  readonly mode: "run" | "dry-run" | "check";
  readonly book: NoteBook;
  /**
   * Told what the command starts, because an install takes a while, what bun warns
   * about, and why an edit wasn't made.
   */
  readonly progress: (doing: string) => void;
}

/** A note and the version it came with. */
export interface DatedNote {
  readonly note: UpgradeNote;
  readonly version: string;
}

export interface Plan {
  readonly app: OpenApp;
  /** The oldest version among the app's packages, and the newest. */
  readonly oldest: string;
  readonly newest: string;
  readonly target: Target;
  /** The notes that came after `oldest` and up to the target, the oldest first. */
  readonly notes: readonly DatedNote[];
}

export function refuse(message: string): never {
  throw new Error(`quickdraw-codemod: ${message}`);
}

/** The quickdraw packages the app has, from its lockfile. */
function installedIn(app: OpenApp): Installed[] {
  const lockfile = app.read(LOCKFILE);
  if (lockfile === undefined) {
    const binary = existsSync(join(app.root, "bun.lockb"))
      ? " Its bun.lockb becomes one with: bun install --save-text-lockfile --frozen-lockfile --lockfile-only"
      : "";
    refuse(
      `there is no ${LOCKFILE} in ${app.root}, and it says what version the app has. Name the root of the app's repository.${binary}`,
    );
  }
  const installed = installedPackages(lockfile, PACKAGES);
  if (installed.length === 0) {
    refuse(`nothing in ${app.root} depends on quickdraw (${PACKAGES.join(", ")})`);
  }
  for (const { name, resolved, version } of installed) {
    if (version === undefined) {
      refuse(`the app has ${name} from ${resolved}, which names no version to start from`);
    }
  }
  return installed;
}

/** Refuses changes that nobody could tell from the upgrade's. Files git doesn't have are no such changes. */
function refuseDirtyTree(app: OpenApp): void {
  const { status, stdout, output } = git(
    app.root,
    "status",
    "--porcelain",
    "--untracked-files=no",
    "--",
    ".",
  );
  if (status !== 0) {
    refuse(`git could not say whether the working tree is clean\n${output}`);
  }
  if (stdout.trim() !== "") {
    refuse(
      `the working tree has changes, and nobody could tell the upgrade's from them. Commit or stash them first:\n${stdout.trimEnd()}`,
    );
  }
}

/** The notes that came after `had` and up to the target. */
function notesBetween(book: NoteBook, had: string, target: Target): DatedNote[] {
  const versions = book.versions();
  const dated = book.notes.map((note) => {
    const version = versions[note.id];
    if (version === undefined) {
      refuse(`no entry of CHANGELOG.md ends with "(note: ${note.id})"`);
    }
    return { note, version };
  });
  const released = dated
    .filter(({ version }) => version !== UNRELEASED)
    .filter(
      ({ version }) =>
        compareVersions(version, had) > 0 && compareVersions(version, target.version) <= 0,
    )
    .toSorted((a, b) => compareVersions(a.version, b.version));
  // Newer than every version, so only packages that are no release come with it.
  return target.folder === undefined
    ? released
    : [...released, ...dated.filter(({ version }) => version === UNRELEASED)];
}

/** Reads the app and finds the target, or refuses. */
export function planUpgrade({ root, to, from, mode, book }: UpgradeOptions): Plan {
  const app = openApp(root);
  const installed = installedIn(app);
  const versions = installed.map(({ version }) => version ?? "").toSorted(compareVersions);
  const [oldest = ""] = versions;
  const newest = versions.at(-1) ?? "";
  if (Number(oldest.split(".")[0]) < 5) {
    refuse(
      `the app has quickdraw ${oldest}. Run "quickdraw-codemod v5" first, which moves a 4.x app to 5.0`,
    );
  }
  if (mode === "run") {
    refuseDirtyTree(app);
  }
  const target =
    from === undefined
      ? published(app.root, to)
      : packed(
          from,
          PACKAGES.filter((name) => installed.some((it) => it.name === name)),
        );
  if (compareVersions(book.version, target.version) < 0) {
    refuse(
      `this is quickdraw-codemod ${book.version}, which knows nothing of later releases. Run the one of the version you want: bunx @fitzzero/quickdraw-codemod@${target.version} upgrade`,
    );
  }
  if (target.folder === undefined && isVersion(to) && compareVersions(to, newest) < 0) {
    refuse(
      `the app has quickdraw ${newest}, and ${to} is older. This command can't take an upgrade back: git can`,
    );
  }
  return { app, oldest, newest, target, notes: notesBetween(book, oldest, target) };
}
