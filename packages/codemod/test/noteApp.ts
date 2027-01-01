// Shared by the tests of the upgrade notes that ship: an app of a few files, in
// memory, and the places a note has to find in it. The code marks them itself, with
// `// here` at the end of the line, or `// here: <words>` when the finding has to say
// those words too. A case without a mark is one that the note leaves alone.

import { Project } from "ts-morph";
import { expect } from "vitest";
import type { UpgradeApp } from "../src/upgrade/app";
import type { UpgradeNote } from "../src/upgrade/notes";

/** What they depend on: the app's own package, and others that a case can import something from. */
const OTHERS = [
  ...["@project/shared", "@acme/shared"],
  ...["arktype", "graphql-helpers", "socket.io", "valibot", "vite", "zod"],
  ...["http-proxy", "miragejs", "restify"],
];

/** The packages of a test's app. All of them depend on quickdraw. */
const MANIFESTS = Object.fromEntries(
  [
    ["", "app"],
    ["apps/api/", "@project/api"],
    ["apps/web/", "@project/web"],
    ["packages/shared/", "@project/shared"],
    ["packages/db/", "@project/db"],
  ].map(([folder, name]) => {
    const dependencies = Object.fromEntries(
      ["@fitzzero/quickdraw-core", ...OTHERS].map((it) => [it, "1.0.0"]),
    );
    return [`${folder ?? ""}package.json`, JSON.stringify({ name, dependencies })];
  }),
);

/** The files of a case by their paths, or the code of one file of the API. */
export type Files = Readonly<Record<string, string>> | string;

function pathsOf(files: Files): Record<string, string> {
  return typeof files === "string" ? { "apps/api/src/app.ts": files } : { ...files };
}

/** An app that has `files`, as `openApp` would give it to a note. */
export function noteApp(files: Files): UpgradeApp {
  const all: Record<string, string> = { ...MANIFESTS, ...pathsOf(files) };
  const project = new Project({ useInMemoryFileSystem: true });
  return {
    root: "/",
    // git has no `.env`, as in most apps, and a note can still read it
    files: Object.keys(all).filter((file) => !/(?:^|\/)\.env$/u.test(file)),
    read: (file) => all[file],
    sources: Object.entries(all)
      .filter(([file]) => /\.tsx?$/u.test(file))
      .map(([file, text]) => project.createSourceFile(`/${file}`, text)),
    at: (node, detail) => ({
      file: node.getSourceFile().getFilePath().slice(1),
      line: node.getStartLineNumber(),
      ...(detail === undefined ? {} : { detail }),
    }),
  };
}

const MARK = /(?:\/\/|#|\{\/\*) here(?:: (?<words>.*?))?(?: \*\/\})?$/u;

/** The places that the code marks: `apps/api/src/app.ts:3`, and the words that go with one. */
function marks(files: Files): Map<string, string> {
  const places = new Map<string, string>();
  for (const [file, text] of Object.entries(pathsOf(files))) {
    for (const [index, line] of text.split("\n").entries()) {
      const mark = MARK.exec(line);
      if (mark !== null) {
        places.set(`${file}:${String(index + 1)}`, mark.groups?.words ?? "");
      }
    }
  }
  return places;
}

/** Expects that `note` finds the places that `files` mark, and no other one. */
export function expectPlaces(note: UpgradeNote, files: Files): void {
  const marked = marks(files);
  const found = note.detect(noteApp(files));
  const lines = found.map(({ file, line }) => `${file}:${String(line)}`);
  expect([...new Set(lines)].toSorted()).toEqual([...marked.keys()].toSorted());
  for (const { file, line, detail } of found) {
    expect(detail ?? "").toContain(marked.get(`${file}:${String(line)}`));
  }
}

/** The text of a file after the edit of `note`. */
export function edited(note: UpgradeNote, files: Files, file = "apps/api/src/app.ts"): string {
  const app = noteApp(files);
  note.fix?.(app, note.detect(app));
  return app.sources.find((it) => it.getFilePath() === `/${file}`)?.getFullText() ?? "";
}
