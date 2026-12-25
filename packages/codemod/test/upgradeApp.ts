// Shared by the tests of `upgrade`: copies of the 5.x fixture app
// (test/fixtures/v5-app, whose bun.lock is bun's own, cut down to a few packages)
// as git repositories, and the command run on them. `npm` and `bun` are the small
// scripts in test/fakes, so nothing here reaches the network.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli";
import type { NoteBook } from "../src/upgrade/plan";
import { copyFixture, FIXTURE_V5, readTree } from "./helpers";

const FAKES = fileURLToPath(new URL("fakes", import.meta.url));

/** The versions the fake npm has. */
const VERSIONS = "5.1.2 5.1.4 5.1.5 5.1.6";

/** The upgrade notes of a test: none, from a codemod of the newest version. */
export const NO_NOTES: NoteBook = { version: "5.1.6", notes: [], versions: () => ({}) };

export function git(root: string, ...args: readonly string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

/** Commits everything in the app. */
export function commit(root: string): void {
  git(root, "add", "--all");
  git(
    root,
    ...["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgSign=false"],
    ...["commit", "--quiet", "--no-verify", "--allow-empty", "--message", "test"],
  );
}

/** A copy of the 5.x fixture app in a git repository of its own, committed after `change`. */
export function upgradeApp(label: string, change?: (root: string) => void): string {
  const root = copyFixture(label, FIXTURE_V5);
  git(root, "init", "--quiet");
  change?.(root);
  commit(root);
  return root;
}

/** Rewrites one file of the app. */
export function rewrite(root: string, file: string, change: (text: string) => string): void {
  const path = join(root, file);
  writeFileSync(path, change(readFileSync(path, "utf8")));
}

/** Every file of the app but git's own and what an install writes, with its text. */
export function appTree(root: string): Map<string, string> {
  return new Map(
    [...readTree(root)].filter(([file]) => !/^\.git\/|(?:^|\/)node_modules\//u.test(file)),
  );
}

export interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  /** The commands it ran, but git's. */
  readonly calls: readonly string[];
}

/** Runs `quickdraw-codemod upgrade <root> <args>` with the fake npm and bun. */
export function runUpgrade(
  root: string,
  args: readonly string[] = [],
  book: NoteBook = NO_NOTES,
  env: Readonly<Record<string, string>> = {},
): Run {
  // In .git, where it doesn't make the working tree dirty.
  const log = join(root, ".git", "calls.log");
  if (existsSync(join(root, ".git"))) {
    writeFileSync(log, "");
  }
  const before = { ...process.env };
  Object.assign(process.env, {
    PATH: `${FAKES}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_LOG: log,
    FAKE_VERSIONS: VERSIONS,
    ...env,
  });
  let out = "";
  let err = "";
  try {
    const code = main(
      ["upgrade", root, ...args],
      {
        out: (text) => {
          out += text;
        },
        err: (text) => {
          err += text;
        },
      },
      book,
    );
    const calls = existsSync(log) ? readFileSync(log, "utf8").split("\n").slice(0, -1) : [];
    return { code, out, err, calls };
  } finally {
    process.env = before;
  }
}
