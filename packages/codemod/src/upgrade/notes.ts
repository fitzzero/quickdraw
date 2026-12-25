// The upgrade notes: what a release changed that an app may have to follow.
// `quickdraw-codemod upgrade` prints the ones that touch the app, or does them
// itself. Writing one is part of making the change: add it here, and end the
// change's entry in CHANGELOG.md with `(note: <id>)`, which is the only place
// that says what version it came with (versions.ts).

import type { UpgradeApp } from "./app";

/** One place in the app. */
export interface Finding {
  /** From the app's root, with forward slashes. */
  readonly file: string;
  /** 1-based. */
  readonly line: number;
  /** What stands there, in a few words. A detector that can't be sure says so here. */
  readonly detail?: string;
}

/** A change that an app may have to follow. */
export interface UpgradeNote {
  /** Stable. The changelog entry ends with "(note: <id>)". */
  readonly id: string;
  readonly title: string;
  /** What to do, in one or two sentences, for a person or an agent. */
  readonly todo: string;
  /** Where the app is touched. Empty when it isn't. */
  detect(app: UpgradeApp): readonly Finding[];
  /**
   * The edit, when it can't change who may do what. Without it the note is done
   * by hand. It edits `app.sources`, and the command saves and formats them. What
   * `detect` still finds afterwards is left by hand.
   */
  fix?(app: UpgradeApp, findings: readonly Finding[]): void;
}

export const NOTES: readonly UpgradeNote[] = [];
