// Finding an app's manifests and the quickdraw entries in them, and reading the
// versions it has from bun.lock (src/workspaces.ts, src/upgrade/manifests.ts and
// src/upgrade/lockfile.ts).

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { installedPackages } from "../src/upgrade/lockfile";
import { entriesOf, movedRange, PACKAGES, patchesOf, withRanges } from "../src/upgrade/manifests";
import { manifestFiles } from "../src/workspaces";
import { PACKAGE, REPO } from "./helpers";

const ROOT = join(PACKAGE, ".test-output", `manifests-${String(process.pid)}`);

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

/** An app with `workspaces` and a package.json in each of `folders`. */
function app(name: string, workspaces: unknown, folders: readonly string[]): string {
  const root = join(ROOT, name);
  for (const folder of ["", ...folders]) {
    mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, folder, "package.json"), JSON.stringify({ workspaces }));
  }
  return root;
}

describe("an app's manifests", () => {
  it("are the root's and those its workspaces name, as bun reads the patterns", () => {
    const folders = [
      "apps/api",
      "apps/web",
      "apps/web/node_modules/other",
      "docs",
      "packages/deep/er/most",
      "packages/legacy",
      "packages/shared",
      "packages/shared/node_modules/other",
      "scripts/bench",
      "tools/not-a-workspace",
    ];
    const patterns = ["./apps/*", "packages/**", "!packages/legacy", "docs/", "scripts/bench"];
    const root = app("globs", patterns, [...folders, "docs/node_modules/other"]);
    expect(manifestFiles(root)).toEqual([
      "package.json",
      "apps/api/package.json",
      "apps/web/package.json",
      "docs/package.json",
      "packages/deep/er/most/package.json",
      "packages/shared/package.json",
      "scripts/bench/package.json",
    ]);
  });

  it("are found under `workspaces.packages` too, and are the root's alone without workspaces", () => {
    const root = app("object", { packages: ["apps/*"], catalog: {} }, ["apps/api"]);
    expect(manifestFiles(root)).toEqual(["package.json", "apps/api/package.json"]);
    expect(manifestFiles(app("single", undefined, ["apps/api"]))).toEqual(["package.json"]);
  });
});

describe("a manifest that can't be read", () => {
  it("is named", () => {
    const root = app("broken", undefined, []);
    writeFileSync(join(root, "package.json"), '{ "name": "app", // the app\n}');
    expect(() => manifestFiles(root)).toThrow(
      `quickdraw-codemod: ${join(root, "package.json")} is no valid JSON: `,
    );
  });
});

describe("a manifest's patches of quickdraw", () => {
  it("name the version, or the packed package, that each one is for", () => {
    const text = `{
  "dependencies": { "@fitzzero/quickdraw-core@5.1.0": "no-patch" },
  "patchedDependencies": {
    "@fitzzero/quickdraw-core@5.1.5": "patches/@fitzzero%2Fquickdraw-core@5.1.5.patch",
    "socket.io@4.8.3": "patches/socket.io@4.8.3.patch",
    "@fitzzero/quickdraw-corelike@1.0.0": "patches/other.patch",
    "@fitzzero/quickdraw-lint@/tmp/fitzzero-quickdraw-lint-5.2.0.tgz": "patches/lint.patch",
    "@fitzzero/quickdraw-skills": "patches/skills.patch",
    "@fitzzero/quickdraw-codemod@5.1.5": null
  }
}
`;
    expect(patchesOf("package.json", text)).toEqual([
      {
        file: "package.json",
        line: 4,
        name: "@fitzzero/quickdraw-core",
        resolved: "5.1.5",
        path: "patches/@fitzzero%2Fquickdraw-core@5.1.5.patch",
      },
      {
        file: "package.json",
        line: 7,
        name: "@fitzzero/quickdraw-lint",
        resolved: "/tmp/fitzzero-quickdraw-lint-5.2.0.tgz",
        path: "patches/lint.patch",
      },
      {
        file: "package.json",
        line: 8,
        name: "@fitzzero/quickdraw-skills",
        resolved: "",
        path: "patches/skills.patch",
      },
    ]);
    for (const other of ["{}", "[]", '{ "patchedDependencies": [] }', ""]) {
      expect(patchesOf("package.json", other)).toEqual([]);
    }
  });
});

describe("a manifest's quickdraw entries", () => {
  it("are in every field that holds ranges, and nowhere else", () => {
    const text = JSON.stringify(
      {
        name: "@fitzzero/quickdraw-core",
        "@fitzzero/quickdraw-core": "a",
        workspaces: {
          packages: ["@fitzzero/quickdraw-core"],
          catalog: { "@fitzzero/quickdraw-core": "1" },
          catalogs: { ui: { "@fitzzero/quickdraw-core": "2" } },
        },
        dependencies: { "@fitzzero/quickdraw-core": "3", "@fitzzero/quickdraw-other": "b" },
        devDependencies: { "@fitzzero/quickdraw-codemod": "4" },
        peerDependencies: { "@fitzzero/quickdraw-core": "5" },
        peerDependenciesMeta: { "@fitzzero/quickdraw-core": { optional: true } },
        overrides: { other: { "@fitzzero/quickdraw-core": "6" } },
        knip: { "@fitzzero/quickdraw-core": "c" },
      },
      null,
      2,
    );
    const entries = entriesOf("package.json", text);
    expect(entries.map(({ range }) => range)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(entries[0]?.line).toBe(9);
    const changed = withRanges({ file: "package.json", text, entries }, ({ range }) =>
      range === "3" ? undefined : `[${range}]`,
    );
    expect(changed).toBe(text.replaceAll(/"([12456])"/gu, '"[$1]"'));
  });

  it("can ask for a tarball in a folder with any name", () => {
    const file = "package.json";
    const text = '{ "dependencies": { "@fitzzero/quickdraw-core": "^5.1.6" } }';
    const range = 'file:/a "b" \\ c/core.tgz';
    const changed = withRanges({ file, text, entries: entriesOf(file, text) }, () => range);
    expect(JSON.parse(changed)).toEqual({ dependencies: { "@fitzzero/quickdraw-core": range } });
  });

  it("move to another version in their own form", () => {
    const moved = (range: string): string | undefined => movedRange(range, "5.2.0");
    expect(
      ["^5.1.6", "^5", "~5.1", "5.1.6", "=5.1.6", "^5.2.0-rc.1", "5.2.0-rc.1"].map(moved),
    ).toEqual(["^5.2.0", "^5.2.0", "~5.2.0", "5.2.0", "5.2.0", "^5.2.0", "5.2.0"]);
    const others = [
      ">=5.1.6",
      "5.x",
      "5",
      "5.1",
      "*",
      "latest",
      "^5.1.0 || ^6.0.0",
      "file:../core",
    ];
    expect(others.map(moved).filter((range) => range !== undefined)).toEqual([]);
  });

  it("are looked for under the names of every package this repository publishes", () => {
    const names = readdirSync(join(REPO, "packages")).map((folder) => {
      const manifest = readFileSync(join(REPO, "packages", folder, "package.json"), "utf8");
      return (JSON.parse(manifest) as { name: string }).name;
    });
    expect([...PACKAGES].toSorted()).toEqual(names.toSorted());
  });
});

describe("the lockfile", () => {
  it("says what each workspace gets: its own entry, else the shared one", () => {
    const text = `{
      "workspaces": {
        "": { "name": "app", "devDependencies": { "@fitzzero/quickdraw-lint": "^5.1.0", }, },
        "apps/api": { "name": "@project/api", "dependencies": { "@fitzzero/quickdraw-core": "^5.1.0", }, },
        "apps/old": { "name": "@project/old", "peerDependencies": { "@fitzzero/quickdraw-core": "5.0.1", }, },
        "apps/none": { "name": "@project/none", "optionalDependencies": { "@fitzzero/quickdraw-skills": "5", }, },
        "apps/packed": { "name": "@project/packed", "dependencies": { "@fitzzero/quickdraw-core": "file:x", }, },
      },
      "packages": {
        "@fitzzero/quickdraw-core": ["@fitzzero/quickdraw-core@5.1.6", "", {}, "sha512-a=="],
        "@fitzzero/quickdraw-lint": ["@fitzzero/quickdraw-lint@github:fitzzero/quickdraw#a1", {}, ""],
        "core-v4": ["@fitzzero/quickdraw-core@4.1.0", "", {}, "sha512-b=="],
        "app/@fitzzero/quickdraw-lint": ["@fitzzero/quickdraw-lint@4.0.0", "", {}, "sha512-c=="],
        "tool/@fitzzero/quickdraw-core": ["@fitzzero/quickdraw-core@4.1.0", "", {}, "sha512-b=="],
        "@project/old/@fitzzero/quickdraw-core": ["@fitzzero/quickdraw-core@5.0.1", "", {}, "sha512-d=="],
        "@project/packed/@fitzzero/quickdraw-core": ["@fitzzero/quickdraw-core@/a-1.2.3/fitzzero-quickdraw-core-5.2.0-rc.1.tgz", {}, ""],
      }
    }`;
    expect(
      installedPackages(text, PACKAGES).map(({ workspace, version, resolved }) => [
        workspace,
        version ?? resolved,
      ]),
    ).toEqual([
      ["", "github:fitzzero/quickdraw#a1"],
      ["apps/api", "5.1.6"],
      ["apps/old", "5.0.1"],
      ["apps/packed", "5.2.0-rc.1"],
    ]);
  });
});
