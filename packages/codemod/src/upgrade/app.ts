// The app as the upgrade and its notes read it: its files as git knows them, and
// the TypeScript of the packages that use quickdraw.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { Node, SourceFile } from "ts-morph";
import { call, type Call } from "../call";
import { newProject, SKIPPED } from "../project";
import { manifestFiles } from "../workspaces";
import { findManifests, type Manifest, PACKAGES } from "./manifests";
import type { Finding } from "./notes";

/** The app a note looks at. */
export interface UpgradeApp {
  /** The app's repository root, an absolute path. */
  readonly root: string;
  /** Every file git has or would add, from the root with forward slashes. */
  readonly files: readonly string[];
  /** The text of a file, also of one git ignores (`.env`); `undefined` when there is none. */
  read(file: string): string | undefined;
  /**
   * The TypeScript of the packages that depend on `@fitzzero/quickdraw-core`,
   * tests included. It's only parsed, because the app may not compile: match on
   * syntax and imports, not on types.
   */
  readonly sources: readonly SourceFile[];
  /** A finding at `node`. */
  at(node: Node, detail?: string): Finding;
}

/** The app, with what only the command needs. */
export interface OpenApp extends UpgradeApp {
  readonly manifests: readonly Manifest[];
  /** The files `sources` parses. */
  readonly sourceFiles: readonly string[];
  /** The sources that were changed and not saved yet, by their path, with their text now. */
  unsaved(): Map<string, string>;
  /** Takes back what was changed after `unsaved` gave `texts`. */
  restore(texts: ReadonlyMap<string, string>): void;
  save(): void;
}

/** Runs git in the app's folder. */
export function git(root: string, ...args: readonly string[]): Call {
  return call("git", args, root);
}

/** The TypeScript files among `files` whose nearest package depends on core. */
function sourceFilesOf(
  root: string,
  files: readonly string[],
  manifests: readonly Manifest[],
): string[] {
  const usesCore = new Set(
    manifests
      .filter(({ entries }) => entries.some(({ name }) => name === PACKAGES[0]))
      .map(({ file }) => file),
  );
  // The longest path first: a file belongs to the package nearest above it.
  const packages = manifestFiles(root).toSorted((a, b) => b.length - a.length);
  const packageOf = (file: string): string | undefined =>
    packages.find((manifest) => file.startsWith(manifest.slice(0, -"package.json".length)));
  return files.filter(
    (file) =>
      /(?<!\.d)\.[cm]?tsx?$/u.test(file) &&
      !dirname(file)
        .split("/")
        .some((folder) => SKIPPED.includes(folder)) &&
      usesCore.has(packageOf(file) ?? "") &&
      existsSync(join(root, file)),
  );
}

/** Opens the app at `folder`, which has to be in a git repository. */
export function openApp(folder: string): OpenApp {
  const root = resolve(folder);
  if (!existsSync(root)) {
    throw new Error(`quickdraw-codemod: there is no folder ${root}`);
  }
  const listed = git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard");
  if (listed.status !== 0) {
    throw new Error(
      `quickdraw-codemod: ${root} is not in a git repository, where you could see what the upgrade changed and take it back.\n${listed.output}`,
    );
  }
  if (!existsSync(join(root, "package.json"))) {
    throw new Error(
      `quickdraw-codemod: there is no package.json in ${root}. Name the root of the app's repository.`,
    );
  }
  const files = [...new Set(listed.stdout.split("\0").filter((file) => file !== ""))];
  const manifests = findManifests(root);
  const sourceFiles = sourceFilesOf(root, files, manifests);
  const project = newProject();
  let sources: readonly SourceFile[] | undefined;
  const pathOf = (file: SourceFile): string =>
    relative(root, file.getFilePath()).split(sep).join("/");
  return {
    root,
    files,
    manifests,
    sourceFiles,
    get sources() {
      // Parsed once a note asks for them: an app that no note is about needs none.
      sources ??= sourceFiles.map((file) => project.addSourceFileAtPath(join(root, file)));
      return sources;
    },
    read: (file) =>
      existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : undefined,
    at: (node, detail) => ({
      file: pathOf(node.getSourceFile()),
      line: node.getStartLineNumber(),
      ...(detail === undefined ? {} : { detail }),
    }),
    unsaved: () =>
      new Map(
        (sources ?? [])
          .filter((file) => !file.isSaved())
          .map((file) => [pathOf(file), file.getFullText()]),
      ),
    restore: (texts) => {
      for (const file of (sources ?? []).filter((it) => !it.isSaved())) {
        const text = texts.get(pathOf(file));
        if (text === undefined) {
          file.refreshFromFileSystemSync();
        } else {
          file.replaceWithText(text);
        }
      }
    },
    save: () => {
      project.saveSync();
    },
  };
}
