// Versions: which of two is newer, and which one an upgrade note came with. A
// note doesn't say it itself. Its changelog entry ends with `(note: <id>)`, and
// the version is the heading that entry stands under, which the release writes.
// The build reads them from CHANGELOG.md into dist/note-versions.json
// (tsup.config.ts), because the published package has no changelog.

import { readFileSync } from "node:fs";
import { plain, read } from "../../../../scripts/read-changelog.mjs";

/** The version of a note whose changelog entry stands under `## [Unreleased]`. */
export const UNRELEASED = "unreleased";

/** The version each note came with, by the note's id. */
export type NoteVersions = Readonly<Record<string, string>>;

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9a-z.-]+))?$/iu;

/** Whether `text` is one version (`5.1.6`, `5.2.0-rc.1`), not a range or a dist-tag. */
export function isVersion(text: string): boolean {
  return VERSION.test(text);
}

/** Orders two parts of a prerelease: numbers by their value and below words, words by their letters. */
function comparePart(a: string, b: string): number {
  const numbers = [a, b].map((part) => (/^\d+$/u.test(part) ? Number(part) : undefined));
  const [first, second] = numbers;
  if (first !== undefined && second !== undefined) {
    return first - second;
  }
  if (first === undefined && second === undefined) {
    return a < b ? -1 : Number(a > b);
  }
  return first === undefined ? 1 : -1;
}

/** Orders two versions by semantic versioning: negative when `a` is the older one. */
export function compareVersions(a: string, b: string): number {
  const [left, right] = [VERSION.exec(a), VERSION.exec(b)];
  if (left === null || right === null) {
    throw new Error(`quickdraw-codemod: "${left === null ? a : b}" is no version`);
  }
  for (const part of [1, 2, 3]) {
    const difference = Number(left[part]) - Number(right[part]);
    if (difference !== 0) {
      return difference;
    }
  }
  // 5.2.0 is newer than each of its prereleases.
  const [before, after] = [left[4]?.split(".") ?? [], right[4]?.split(".") ?? []];
  if (before.length === 0 || after.length === 0) {
    return after.length - before.length;
  }
  for (const [index, part] of before.entries()) {
    const other = after[index];
    const difference = other === undefined ? 1 : comparePart(part, other);
    if (difference !== 0) {
      return difference;
    }
  }
  return before.length - after.length;
}

/** The version of each note that `changelog` names, by where its entry stands. */
export function noteVersions(changelog: string): NoteVersions {
  const versions = new Map<string, string>();
  for (const { name, items } of read(changelog).sections) {
    for (const item of items) {
      // `(note: none, <reason>)` is an entry that no code can show, and no id.
      const id = /\(note: ([a-z0-9-]+)\)$/u.exec(plain(item.text))?.[1];
      if (item.type !== "entry" || id === undefined) {
        continue;
      }
      const other = versions.get(id);
      if (other !== undefined && other !== name) {
        throw new Error(
          `CHANGELOG.md:${String(item.line)}: "(note: ${id})" stands under ${other} too, and a note comes with one version`,
        );
      }
      versions.set(id, name);
    }
  }
  return Object.fromEntries(versions);
}

/** The versions the build wrote beside `dist/cli.js`. */
export function builtNoteVersions(): NoteVersions {
  return JSON.parse(
    readFileSync(new URL("note-versions.json", import.meta.url), "utf8"),
  ) as NoteVersions;
}
