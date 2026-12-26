// `quickdraw-codemod upgrade --from <folder>`: an app tries packed packages that
// aren't released yet.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { NoteBook } from "../src/upgrade/plan";
import { removeCopies } from "./helpers";
import { appTree, commit, NO_NOTES, rewrite, type Run, runUpgrade, upgradeApp } from "./upgradeApp";

afterAll(() => {
  removeCopies();
});

/** An app, and a folder of tarballs beside it: one of each `names`, all with this content. */
function packedApp(
  label: string,
  names = ["core-5.1.2", "lint-5.1.2", "skills-5.1.2"],
): { root: string; folder: string; pack: (content: string) => void } {
  const root = upgradeApp(label);
  // Has the process's id in its name too, so `removeCopies` takes it along.
  const folder = join(dirname(root), `tarballs-${label}-${String(process.pid)}-`);
  mkdirSync(folder);
  const pack = (content: string): void => {
    for (const name of names) {
      writeFileSync(join(folder, `fitzzero-quickdraw-${name}.tgz`), `${name} ${content}`);
    }
  };
  pack("first");
  return { root, folder, pack };
}

/** The tarball that the app's shared package asks for. */
function tarballOf(root: string): string {
  const text = appTree(root).get("packages/shared/package.json") ?? "";
  return /"file:([^"]+)"/u.exec(text)?.[1] ?? "";
}

describe("upgrade --from", () => {
  it("installs the tarballs of the folder, asks npm nothing, and takes each entry's place", () => {
    const { root, folder } = packedApp("from");
    const { code, out, calls } = runUpgrade(root, ["--from", folder]);
    expect(code).toBe(0);
    expect(calls).toEqual([
      "bun install --ignore-scripts",
      "quickdraw-skills link",
      "bun run docs:generate",
    ]);
    expect(out).toContain(`## quickdraw 5.1.2 to 5.1.2 (packed in ${folder})\n`);
    for (const file of ["package.json", "apps/api/package.json", "scripts/seed/package.json"]) {
      const text = appTree(root).get(file) ?? "";
      expect(text.match(/"@fitzzero\/quickdraw-\w+": "(?!file:\/)/gu)).toBeNull();
    }
    expect(readFileSync(tarballOf(root), "utf8")).toBe("core-5.1.2 first");
    expect(appTree(root).get("bun.lock")).toContain(`quickdraw-core@${tarballOf(root)}"`);
  });

  it("points a catalog's entry at the tarball, and leaves the entries that point at the catalog", () => {
    const { root, folder } = packedApp("from-catalog");
    rewrite(root, "package.json", (text) =>
      text.replace(
        /"workspaces": (\[[^\]]+\])/u,
        '"workspaces": { "packages": $1, "catalog": { "@fitzzero/quickdraw-core": "^5.1.2" } }',
      ),
    );
    rewrite(root, "packages/shared/package.json", (text) => text.replace("^5.1.2", "catalog:"));
    commit(root);
    expect(runUpgrade(root, ["--from", folder]).code).toBe(0);
    const tree = appTree(root);
    expect(tree.get("package.json")).toMatch(
      /"catalog": \{ "@fitzzero\/quickdraw-core": "file:\//u,
    );
    expect(tree.get("packages/shared/package.json")).toContain('"catalog:"');
  });

  it("gives other packages under the same names another path, since bun keeps what it unpacked", () => {
    const { root, folder, pack } = packedApp("from-again");
    runUpgrade(root, ["--from", folder]);
    const first = tarballOf(root);
    commit(root);
    expect(runUpgrade(root, ["--from", folder]).code).toBe(0);
    expect(tarballOf(root)).toBe(first);
    pack("second");
    expect(runUpgrade(root, ["--from", folder]).code).toBe(0);
    expect(tarballOf(root)).not.toBe(first);
    expect(readFileSync(tarballOf(root), "utf8")).toBe("core-5.1.2 second");
  });

  it("shows the notes that aren't released yet, and older ones only up to the packages' version", () => {
    const { root, folder } = packedApp("from-notes", ["core-5.1.4", "lint-5.1.4", "skills-5.1.4"]);
    const note = (id: string) => ({
      id,
      title: id,
      todo: "",
      detect: () => [{ file: "env.example", line: 1 }],
    });
    const book: NoteBook = {
      ...NO_NOTES,
      notes: ["waiting", "later", "now", "old"].map(note),
      versions: () => ({ waiting: "unreleased", later: "5.1.5", now: "5.1.4", old: "5.1.2" }),
    };
    const titles = ({ out }: Run): string[] =>
      [...out.matchAll(/^### (.*)$/gmu)].map((match) => match[1] ?? "");
    expect(titles(runUpgrade(root, ["--from", folder, "--check"], book))).toEqual([
      "now (`now`, 5.1.4)",
      "waiting (`waiting`, not released yet)",
    ]);
    expect(titles(runUpgrade(root, ["--check"], book))).toEqual([
      "now (`now`, 5.1.4)",
      "later (`later`, 5.1.5)",
    ]);
  });

  it("writes nothing in a dry run", () => {
    const { root, folder } = packedApp("from-dry");
    const before = [appTree(root), readdirSync(folder)];
    expect(runUpgrade(root, ["--from", folder, "--dry-run"]).code).toBe(0);
    expect([appTree(root), readdirSync(folder)]).toEqual(before);
  });

  it("goes back to an older version when that is what is packed", () => {
    const { root, folder } = packedApp("from-older", ["core-5.1.1", "lint-5.1.1", "skills-5.1.1"]);
    const { code, out } = runUpgrade(root, ["--from", folder]);
    expect(code).toBe(0);
    expect(out).toContain("## quickdraw 5.1.2 to 5.1.1 (packed in ");
  });

  it("leaves a patch by hand that is for the version from npm, and not one for the tarball", () => {
    const { root, folder } = packedApp("from-patch");
    const patch = (key: string): void => {
      rewrite(root, "package.json", (text) =>
        text
          .replace(/ {2}"patchedDependencies".*\n/u, "")
          .replace("{\n", `{\n  "patchedDependencies": { "${key}": "patches/own.patch" },\n`),
      );
      commit(root);
    };
    patch("@fitzzero/quickdraw-core@5.1.2");
    const { code, out } = runUpgrade(root, ["--from", folder]);
    expect(code).toBe(3);
    expect(out).toContain("- [ ] `package.json:2` `@fitzzero/quickdraw-core@5.1.2`, with");
    patch(`@fitzzero/quickdraw-core@${tarballOf(root)}`);
    expect(runUpgrade(root, ["--from", folder]).code).toBe(0);
  });

  it("refuses a folder that hasn't one tarball of one version for each package", () => {
    const { root, folder } = packedApp("from-refused");
    const refusal = (from = folder): string => {
      const { code, err } = runUpgrade(root, ["--from", from]);
      expect(code).toBe(1);
      return err;
    };
    writeFileSync(join(folder, "fitzzero-quickdraw-lint-5.1.4.tgz"), "");
    expect(refusal()).toContain(
      `the app needs @fitzzero/quickdraw-lint, and ${folder} has 2 tarballs of it`,
    );
    rmSync(join(folder, "fitzzero-quickdraw-lint-5.1.2.tgz"));
    expect(refusal()).toContain(`the tarballs in ${folder} are of several versions (5.1.2, 5.1.4)`);
    rmSync(join(folder, "fitzzero-quickdraw-lint-5.1.4.tgz"));
    expect(refusal()).toContain(`${folder} has 0 tarballs of it`);
    expect(refusal(join(folder, "nowhere"))).toContain("has 0 tarballs of it");
    expect(existsSync(join(root, "node_modules"))).toBe(false);
  });
});
