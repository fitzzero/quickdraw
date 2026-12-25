// `quickdraw-codemod upgrade`: moves an app from one 5.x version to another, and
// says what is left to do by hand. It installs the version, does what the
// upgrade notes (notes.ts) can do safely, and leaves the rest as a list.

import { join } from "node:path";
import { call } from "../call";
import { manifestOf } from "../workspaces";
import type { OpenApp } from "./app";
import { applyEdits, detect, type Edit, type Failure, type Hit, previewEdits } from "./edits";
import { install, manifestsToChange } from "./install";
import { findPatches, type Patch } from "./manifests";
import { type Plan, planUpgrade, type UpgradeOptions } from "./plan";
import { compareVersions } from "./versions";

/** What an upgrade did or, in a dry run and a check, would do. */
export interface UpgradeResult {
  readonly mode: UpgradeOptions["mode"];
  /** The version the app had: the oldest, when its packages were at several. */
  readonly had: string;
  readonly version: string;
  /** The folder the packages came from, when not from npm. */
  readonly folder: string | undefined;
  /** Why there is nothing to do. Everything below is empty then. */
  readonly nothing?: string;
  /** The manifests it changed. */
  readonly manifests: readonly string[];
  /** The commands it ran after the install. */
  readonly ran: readonly string[];
  readonly edits: readonly Edit[];
  /** The notes left by hand. */
  readonly left: readonly Hit[];
  /**
   * The app's own patches that no longer count, because bun binds each one to what it was
   * made for. No note has them: that can happen in every upgrade.
   */
  readonly patches: readonly Patch[];
  readonly failures: readonly Failure[];
}

/** A command that follows the install, as it's shown and as it runs. */
interface FollowUp {
  readonly command: string;
  readonly bin: string;
  readonly args: readonly string[];
}

/** Links the rules, skills and hooks, which an install with `--ignore-scripts` leaves to do. */
function linkSkills({ root, manifests }: OpenApp): FollowUp[] {
  const name = "quickdraw-skills";
  return manifests.some(({ entries }) => entries.some((it) => it.name === `@fitzzero/${name}`))
    ? [{ command: `${name} link`, bin: join(root, "node_modules", ".bin", name), args: ["link"] }]
    : [];
}

/** The app's own script that writes its API pages, when it has one. */
function generateDocs({ root }: OpenApp): FollowUp[] {
  const script = "docs:generate";
  const scripts = manifestOf(root)?.scripts;
  return typeof scripts === "object" && scripts !== null && script in scripts
    ? [{ command: `bun run ${script}`, bin: "bun", args: ["run", script] }]
    : [];
}

function nothingToDo(
  { to }: UpgradeOptions,
  { oldest, newest, target }: Plan,
  changes: number,
): string | undefined {
  if (target.folder !== undefined) {
    return undefined;
  }
  if (compareVersions(target.version, newest) < 0) {
    return `The app has quickdraw ${newest}, which is newer than ${to} (${target.version}).`;
  }
  return oldest === target.version && changes === 0
    ? `The app has quickdraw ${target.version} already.`
    : undefined;
}

/** Upgrades the app or, in a dry run and a check, says what that would do. */
export function upgrade(options: UpgradeOptions): UpgradeResult {
  const { mode, progress } = options;
  const plan = planUpgrade(options);
  const { app, oldest, target, notes } = plan;
  const manifests = manifestsToChange(app, target).map(({ file }) => file);
  const result = {
    mode,
    had: oldest,
    version: target.version,
    folder: target.folder,
    manifests,
  };
  const nothing = nothingToDo(options, plan, manifests.length);
  if (nothing !== undefined) {
    const none = { manifests: [], ran: [], edits: [], left: [], patches: [], failures: [] };
    return { ...result, nothing, ...none };
  }
  const patches = findPatches(app.root).filter(({ name, resolved }) => !target.is(name, resolved));
  const hits = detect(app, notes);
  if (mode !== "run") {
    const ran = [...linkSkills(app), ...generateDocs(app)].map(({ command }) => command);
    return { ...result, ran, ...previewEdits(app, hits, progress), patches, failures: [] };
  }

  const ran: string[] = [];
  const failures: Failure[] = [];
  const follow = ({ command, bin, args }: FollowUp): void => {
    progress(command);
    const { status, output } = call(bin, args, app.root);
    if (status === 0) {
      ran.push(command);
    } else {
      failures.push({ command, output });
    }
  };
  progress(`bun install, for quickdraw ${target.version}`);
  install(app, target).forEach(progress);
  linkSkills(app).forEach(follow);
  const edited = applyEdits(app, hits, progress);
  failures.push(...edited.failures);
  // After the edits, because the pages are made from the code they change.
  generateDocs(app).forEach(follow);
  return { ...result, ran, edits: edited.edits, left: edited.left, patches, failures };
}
