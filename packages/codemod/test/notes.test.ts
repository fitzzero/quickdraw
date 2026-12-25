// The upgrade notes that ship: each one is in the changelog, and each change for apps
// there has one or says why not. And what `upgrade` tells an app with one place of
// each (fixtures/v5-app), and the same app once somebody did the work, which is the
// fixture with the files of fixtures/v5-app.done over it. What each note finds beyond
// that is in detectors.test.ts.

import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { plain, read } from "../../../scripts/read-changelog.mjs";
import { NOTES } from "../src/upgrade/notes";
import type { NoteBook } from "../src/upgrade/plan";
import { compareVersions, isVersion, noteVersions, UNRELEASED } from "../src/upgrade/versions";
import { DONE_V5, readTree, removeCopies, REPO } from "./helpers";
import { appTree, formattedApp, git, runUpgrade, upgradeApp } from "./upgradeApp";

afterAll(() => {
  removeCopies();
});

const CHANGELOG = readFileSync(join(REPO, "CHANGELOG.md"), "utf8");
const IDS = NOTES.map(({ id }) => id);

/** The last version whose changes were looked through by hand, when the notes began. */
const SINCE = "5.1.6";

/** The changes for apps that name no note of `ids` and give no reason, with their lines. */
function withoutNote(changelog: string, ids: readonly string[]): string[] {
  const missing: string[] = [];
  for (const { name, items } of read(changelog).sections) {
    const isNew = name === UNRELEASED || (isVersion(name) && compareVersions(name, SINCE) > 0);
    let heading = "";
    for (const item of items) {
      if (item.type === "heading" && (item.level ?? 0) <= 3) {
        heading = item.text;
      }
      const isForApps = /^(?:behaviou?r|breaking) changes/iu.test(heading);
      if (!isNew || !isForApps || item.type !== "entry") {
        continue;
      }
      const text = plain(item.text);
      const id = /\(note: ([a-z0-9-]+)\)$/u.exec(text)?.[1];
      if (!ids.includes(id ?? "") && !/\(note: none, \w.*\)$/u.test(text)) {
        missing.push(`CHANGELOG.md:${String(item.line)}: ${text.slice(2, 60)}`);
      }
    }
  }
  return missing;
}

describe("the changelog", () => {
  it("names every note that ships, and no other one", () => {
    expect(new Set(IDS).size).toBe(IDS.length);
    expect(Object.keys(noteVersions(CHANGELOG)).toSorted()).toEqual(IDS.toSorted());
  });

  it("ends each change for apps with its note, or with why there is none", () => {
    const how = 'docs/releasing.md, "An upgrade note", says how to write one';
    expect(withoutNote(CHANGELOG, IDS), how).toEqual([]);
  });

  it("is not taken at its word: the note has to exist, and a reason has to be given", () => {
    const changelog = `
## [Unreleased]

### Behavior changes

- **One.** It has a note, over
  two lines. (note: one)
- Two says why. (note: none, only a log shows it)
- Three has nothing.
- Four has a note that nobody wrote. (note: four)
- Five gives no reason. (note: none)
- Six neither. (note: none, )
- Seven says it (note: one) in the middle.

#### In the client

- Eight has nothing.

### Fixed

- Nine is no change for apps.

## [6.0.0] - 2027-01-01

### Breaking changes

- Ten has nothing.

## [5.1.6] - 2026-12-02

### Behavior changes

- Eleven is from before the notes.
`;
    const names = withoutNote(changelog, ["one"]).map((line) => /: (\w+)/u.exec(line)?.[1]);
    expect(names).toEqual(["Three", "Four", "Five", "Six", "Seven", "Eight", "Ten"]);
    expect(withoutNote(changelog, ["one"])[0]).toBe("CHANGELOG.md:9: Three has nothing.");
  });
});

describe("docs/releasing.md", () => {
  it("shows a note as it is", () => {
    const [guide, note] = [
      "docs/releasing.md",
      "packages/codemod/src/upgrade/notes/resolver-reads.ts",
    ].map((file) => readFileSync(join(REPO, file), "utf8"));
    expect(guide).toContain(`\n\`\`\`ts\n${note ?? ""}\`\`\`\n`);
  });
});

/** The notes that ship, all from one version, so that a release changes nothing here. */
const SHIPPED: NoteBook = {
  version: "5.1.6",
  notes: NOTES,
  versions: () => Object.fromEntries(IDS.map((id) => [id, "5.1.6"])),
};

describe("an app with one place of each note", () => {
  it("hears of all of them, with file and line", async () => {
    const { code, out } = runUpgrade(upgradeApp("ships"), ["--check"], SHIPPED);
    expect(code).toBe(3);
    await expect(out).toMatchFileSnapshot("fixtures/v5-app.notes.md");
    expect(IDS.filter((id) => !out.includes(`\`${id}\``))).toEqual([]);
  });

  it("gets the two edits that can't change who may do what, and no other one", () => {
    // Before another one goes in here: the command never writes `rowless`, `requires`,
    // `reads` or `editable`.
    const editing = NOTES.filter(({ fix }) => fix !== undefined).map(({ id }) => id);
    expect(editing).toEqual(["connection-recovery", "kit-share-all"]);
    const root = formattedApp("ships-edits");
    const { code, out } = runUpgrade(root, [], SHIPPED);
    expect(code).toBe(3);
    const [tree, done] = [appTree(root), readTree(DONE_V5)];
    for (const file of ["apps/api/src/index.ts", "apps/api/test/task.test.ts"]) {
      expect(tree.get(file)).toBe(done.get(file));
    }
    const added = git(root, "diff", "--unified=0", "--", "*.ts", "*.tsx").match(/^\+(?!\+).*$/gmu);
    expect(added).toEqual([
      '+    list: { ...kit.list, share: "caller" },',
      "+const app = await createTestApp({ services: { taskService } });",
    ]);
    expect(editing.filter((id) => out.includes(`(\`${id}\`, `))).toEqual([]);
  });

  it("hears that nothing is left once the work is done", () => {
    const root = upgradeApp("ships-done", (app) => {
      cpSync(DONE_V5, app, { recursive: true });
    });
    // These only ask to look at a list and at a loader, and no code can show that somebody did.
    const looks = ["self-list-policy", "loader-reads-primary"];
    const notes = NOTES.filter(({ id }) => !looks.includes(id));
    const { code, out } = runUpgrade(root, ["--check"], { ...SHIPPED, notes });
    expect(out).toContain("Nothing in the app's code is left to do by hand.");
    expect(code).toBe(0);
    const all = runUpgrade(root, ["--check"], SHIPPED).out;
    expect(all.match(/^### .*$/gmu)).toEqual(
      looks.map((id) => expect.stringContaining(`(\`${id}\`, `)),
    );
  });
});
