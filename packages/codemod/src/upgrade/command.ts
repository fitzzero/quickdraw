// `upgrade` as the command line runs it: with the notes this package ships.

import type { UpgradeCommand } from "../args";
import type { Output } from "../cli";
import { ownVersion } from "../ownVersion";
import { openApp } from "./app";
import { upgrade } from "./index";
import { NOTES } from "./notes";
import type { NoteBook } from "./plan";
import { reportText } from "./report";
import { builtNoteVersions } from "./versions";

export type { NoteBook } from "./plan";

/** The notes of this package. */
export const SHIPPED: NoteBook = {
  version: ownVersion(),
  notes: NOTES,
  versions: builtNoteVersions,
};

/** Runs `upgrade` and returns its exit code: 0, or 3 when something is left by hand. */
export function runUpgrade(
  { root, to, from, mode }: UpgradeCommand,
  output: Output,
  book: NoteBook,
): number {
  const result = upgrade({
    root,
    to,
    ...(from === undefined ? {} : { from }),
    mode,
    book,
    progress: (doing) => {
      output.err(`quickdraw-codemod: ${doing}\n`);
    },
  });
  // Before the report, which has to be the last thing on the screen.
  for (const failure of result.failures) {
    output.err(`quickdraw-codemod: ${failure.command} failed:\n${failure.output.trimEnd()}\n`);
  }
  output.out(reportText(result));
  const { left, patches, failures } = result;
  return left.length + patches.length + failures.length === 0 ? 0 : 3;
}

/** How many source files the notes of an upgrade parse. */
export function countUpgradeFiles(root: string): number {
  return openApp(root).sourceFiles.length;
}
