// Shared by the tests of `upgrade`: copies of the 5.x fixture app
// (test/fixtures/v5-app, whose bun.lock is bun's own, cut down to a few packages)
// as git repositories, and the command run on them. `npm` and `bun` are the small
// scripts in test/fakes, so nothing here reaches the network.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli";
import type { NoteBook } from "../src/upgrade/plan";
import { copyFixture, FIXTURE_V5, readTree, REPO } from "./helpers";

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
  // A commit can start git's maintenance in the background, whose files come and go
  // while `appTree` reads the folder.
  git(root, "config", "maintenance.auto", "false");
  change?.(root);
  commit(root);
  return root;
}

/** An app with the repository's oxfmt installed, and `config` as its .oxfmtrc.json. */
export function formattedApp(label: string, config = "{}\n"): string {
  const root = upgradeApp(label, (app) => {
    writeFileSync(join(app, ".oxfmtrc.json"), config);
  });
  mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
  symlinkSync(
    join(REPO, "node_modules", ".bin", "oxfmt"),
    join(root, "node_modules", ".bin", "oxfmt"),
  );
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
  const own: Readonly<Record<string, string>> = {
    PATH: `${FAKES}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_LOG: log,
    FAKE_VERSIONS: VERSIONS,
    ...env,
  };
  const before = Object.keys(own).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, own);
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
    // One by one: in Node 24 a program that is started gets nothing of an object that
    // took the place of `process.env`.
    for (const [name, value] of before) {
      if (value === undefined) {
        Reflect.deleteProperty(process.env, name);
      } else {
        process.env[name] = value;
      }
    }
  }
}
