// `quickdraw-codemod upgrade` on a 5.x app at 5.1.2 (test/upgradeApp.ts): the
// version it sets and where, what it runs, what it prints and its exit codes,
// what it refuses, and what it leaves as it was when something fails.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { relaunchHeap } from "../src/cli";
import { removeCopies } from "./helpers";
import { appTree, commit, git, NO_NOTES, rewrite, runUpgrade, upgradeApp } from "./upgradeApp";

const MANIFESTS = [
  "package.json",
  "apps/api/package.json",
  "apps/web/package.json",
  "packages/shared/package.json",
  "scripts/seed/package.json",
];

const INSTALL = "bun install --ignore-scripts";

afterAll(() => {
  removeCopies();
});

/** The quickdraw versions in the app's lockfile. */
function locked(root: string): string[] {
  const text = appTree(root).get("bun.lock") ?? "";
  return [
    ...new Set(
      [...text.matchAll(/"@fitzzero\/quickdraw-\w+@([^"]+)"/gu)].map((match) => match[1] ?? ""),
    ),
  ];
}

describe("an upgrade", () => {
  it("sets the version in every manifest, a workspace under scripts/ too, and changes nothing else in them", () => {
    const root = upgradeApp("upgrade");
    const before = appTree(root);
    const { code, out, err, calls } = runUpgrade(root);
    expect(code).toBe(0);
    const after = appTree(root);
    for (const file of MANIFESTS) {
      // Each entry keeps its form, and `"version": "5.1.2"` of apps/api is no entry.
      const expected = (before.get(file) ?? "").replaceAll(
        /("@fitzzero\/quickdraw-\w+": ?"[~^]?)5\.1\.2"/gu,
        '$15.1.6"',
      );
      expect(after.get(file), file).toBe(expected);
      expect(expected).not.toBe(before.get(file));
    }
    expect(after.get("apps/api/package.json")).toContain('"@fitzzero/quickdraw-core": "5.1.6"');
    expect(after.get("apps/web/package.json")).toContain('"@fitzzero/quickdraw-core":"~5.1.6"');
    expect(after.get("scripts/seed/package.json")).toContain(
      '"@fitzzero/quickdraw-core": "^5.1.6"',
    );
    expect([...after.keys()].filter((file) => after.get(file) !== before.get(file))).toEqual([
      ...MANIFESTS.slice(1, 3),
      "bun.lock",
      "docs/api/taskService.md",
      ...MANIFESTS.slice(0, 1),
      ...MANIFESTS.slice(3),
    ]);
    expect(locked(root)).toEqual(["5.1.6"]);
    expect(calls).toEqual([
      "npm view @fitzzero/quickdraw-core@latest version",
      INSTALL,
      INSTALL,
      "quickdraw-skills link",
      "bun run docs:generate",
    ]);
    expect(err).toBe(
      [
        "bun install, for quickdraw 5.1.6",
        "warn: patches/core.patch no longer applies",
        "quickdraw-skills link",
        "bun run docs:generate",
      ]
        .map((line) => `quickdraw-codemod: ${line}\n`)
        .join(""),
    );
    expect(out).toBe(
      [
        "## quickdraw 5.1.2 to 5.1.6",
        "",
        `- Set 5.1.6 in ${MANIFESTS.map((file) => `\`${file}\``).join(", ")}`,
        "- Installed it and ran `quickdraw-skills link` and `bun run docs:generate`",
        "",
        "Nothing in the app's code is left to do by hand.",
        "",
        "Everything that changed, also what no code can show: https://github.com/fitzzero/quickdraw/blob/main/CHANGELOG.md",
        "",
      ].join("\n"),
    );
  });

  it("changes nothing the second time", () => {
    const root = upgradeApp("upgrade-again");
    runUpgrade(root);
    commit(root);
    const { code, out, calls } = runUpgrade(root);
    expect(code).toBe(0);
    expect(out).toBe("The app has quickdraw 5.1.6 already. Nothing to do.\n");
    expect(calls).toEqual(["npm view @fitzzero/quickdraw-core@latest version"]);
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it("installs the version that --to names, although the ranges allow a newer one", () => {
    const root = upgradeApp("upgrade-to");
    expect(runUpgrade(root, ["--to", "5.1.5"]).code).toBe(0);
    expect(appTree(root).get("packages/shared/package.json")).toContain('"^5.1.5"');
    expect(locked(root)).toEqual(["5.1.5"]);
  });

  it("keeps a range of another form as the app wrote it", () => {
    const root = upgradeApp("upgrade-form", (app) => {
      rewrite(app, "packages/shared/package.json", (text) => text.replace("^5.1.2", ">=5.1.0"));
    });
    expect(runUpgrade(root, ["--to", "5.1.5"]).out).not.toContain("packages/shared/package.json");
    expect(appTree(root).get("packages/shared/package.json")).toContain('">=5.1.0"');
    expect(locked(root)).toEqual(["5.1.5"]);
  });

  it("moves the catalog's entry, and leaves the entries that point at it", () => {
    const root = upgradeApp("upgrade-catalog", (app) => {
      rewrite(app, "package.json", (text) =>
        text.replace(
          /"workspaces": (\[[^\]]+\])/u,
          '"workspaces": { "packages": $1, "catalog": { "@fitzzero/quickdraw-core": "^5.1.2" } }',
        ),
      );
      for (const file of ["packages/shared/package.json", "scripts/seed/package.json"]) {
        rewrite(app, file, (text) => text.replace("^5.1.2", "catalog:"));
      }
    });
    expect(runUpgrade(root, ["--to", "5.1.5"]).code).toBe(0);
    const tree = appTree(root);
    expect(tree.get("package.json")).toContain(
      '"catalog": { "@fitzzero/quickdraw-core": "^5.1.5" }',
    );
    expect(tree.get("packages/shared/package.json")).toContain('"catalog:"');
    expect(locked(root)).toEqual(["5.1.5"]);
  });

  it("moves an app from a prerelease, and to one", () => {
    const root = upgradeApp("upgrade-prerelease", (app) => {
      for (const file of [...MANIFESTS, "bun.lock"]) {
        rewrite(app, file, (text) =>
          text.replaceAll(/(quickdraw-\w+(?:@|": ?")[~^]?)5\.1\.2/gu, "$15.1.4-rc.10"),
        );
      }
    });
    const env = { FAKE_VERSIONS: "5.1.4-rc.9 5.1.4-rc.10 5.1.4 5.2.0-rc.1" };
    const book = { ...NO_NOTES, version: "5.2.0" };
    expect(runUpgrade(root, ["--to", "5.1.4-rc.9"], book, env).err).toContain(
      "the app has quickdraw 5.1.4-rc.10, and 5.1.4-rc.9 is older",
    );
    expect(runUpgrade(root, ["--to", "5.1.4"], book, env).out).toContain(
      "## quickdraw 5.1.4-rc.10 to 5.1.4\n",
    );
    expect(appTree(root).get("apps/web/package.json")).toContain('"~5.1.4"');
    commit(root);
    expect(runUpgrade(root, ["--to", "5.2.0-rc.1"], book, env).code).toBe(0);
    expect(appTree(root).get("apps/api/package.json")).toContain('"5.2.0-rc.1"');
    expect(locked(root)).toEqual(["5.2.0-rc.1"]);
  });

  it("starts from the lowest version when the packages are at several", () => {
    const root = upgradeApp("upgrade-mixed", (app) => {
      rewrite(app, "bun.lock", (text) =>
        text
          .replace("quickdraw-lint@5.1.2", "quickdraw-lint@5.1.5")
          .replace("quickdraw-core@5.1.2", "quickdraw-core@5.1.4")
          .replace(
            '    "@project/ui": [',
            '    "@project/seed/@fitzzero/quickdraw-core": ["@fitzzero/quickdraw-core@5.1.3", "", {}, ""],\n\n    "@project/ui": [',
          ),
      );
    });
    expect(runUpgrade(root, ["--dry-run"]).out).toMatch(/^## quickdraw 5\.1\.2 to 5\.1\.6 /u);
    rewrite(root, "bun.lock", (text) =>
      text.replace("quickdraw-skills@5.1.2", "quickdraw-skills@5.1.6"),
    );
    expect(runUpgrade(root, ["--dry-run"]).out).toMatch(/^## quickdraw 5\.1\.3 to 5\.1\.6 /u);
    expect(runUpgrade(root, ["--dry-run", "--to", "5.1.5"]).err).toContain(
      "the app has quickdraw 5.1.6, and 5.1.5 is older",
    );
  });

  it("does not count the quickdraw that another dependency brings", () => {
    const root = upgradeApp("upgrade-nested", (app) => {
      rewrite(app, "bun.lock", (text) =>
        text.replace(
          '    "zod": [',
          '    "tool/@fitzzero/quickdraw-core": ["@fitzzero/quickdraw-core@4.1.0", "", {}, ""],\n\n    "zod": [',
        ),
      );
    });
    expect(runUpgrade(root).code).toBe(0);
    expect(appTree(root).get("bun.lock")).toContain("@fitzzero/quickdraw-core@4.1.0");
  });

  it("brings manifests that lag behind the lockfile up to it", () => {
    const root = upgradeApp("upgrade-lag", (app) => {
      rewrite(app, "bun.lock", (text) => text.replaceAll(/(quickdraw-\w+@)5\.1\.2/gu, "$15.1.6"));
    });
    expect(runUpgrade(root).out).toContain("## quickdraw 5.1.6 to 5.1.6\n");
    expect(appTree(root).get("apps/api/package.json")).toContain('"5.1.6"');
    expect(locked(root)).toEqual(["5.1.6"]);
  });

  it("leaves an app alone that is newer than npm's latest", () => {
    const root = upgradeApp("upgrade-newer");
    const { code, out } = runUpgrade(root, [], NO_NOTES, { FAKE_VERSIONS: "5.0.1 5.1.1" });
    expect(code).toBe(0);
    expect(out).toBe(
      "The app has quickdraw 5.1.2, which is newer than latest (5.1.1). Nothing to do.\n",
    );
  });

  it("does without the skills and the docs in an app that has none", () => {
    const root = upgradeApp("upgrade-bare", (app) => {
      rewrite(app, "package.json", (text) =>
        text
          .replace('    "docs:generate": "node scripts/docs.mjs",\n', "")
          .replace('    "@fitzzero/quickdraw-skills": "^5.1.2",\n', ""),
      );
      rewrite(app, "bun.lock", (text) =>
        text.replace('        "@fitzzero/quickdraw-skills": "^5.1.2",\n', ""),
      );
    });
    const { code, out, calls } = runUpgrade(root);
    expect(code).toBe(0);
    expect(calls.slice(1)).toEqual([INSTALL, INSTALL]);
    expect(out).toContain("\n- Installed it\n");
  });
});

describe("a patch that the app made of a quickdraw package", () => {
  /** An app whose manifests get `patchedDependencies`, by the manifest and what the patch is for. */
  const patchedApp = (label: string, patches: Readonly<Record<string, string>>): string =>
    upgradeApp(label, (app) => {
      for (const [file, key] of Object.entries(patches)) {
        rewrite(app, file, (text) =>
          text.replace("{\n", `{\n  "patchedDependencies": { "${key}": "patches/own.patch" },\n`),
        );
      }
    });

  it("is left by hand once its version is gone, in whatever manifest it stands", () => {
    const root = patchedApp("patch", {
      "package.json": "@fitzzero/quickdraw-core@5.1.2",
      "apps/api/package.json": "@fitzzero/quickdraw-lint@5.1.4",
      "apps/web/package.json": "@fitzzero/quickdraw-core",
      "packages/shared/package.json": "socket.io@4.8.3",
    });
    const lines = [
      "- [ ] `package.json:2` `@fitzzero/quickdraw-core@5.1.2`, with its changes in `patches/own.patch`",
      "- [ ] `apps/api/package.json:2` `@fitzzero/quickdraw-lint@5.1.4`, with its changes in `patches/own.patch`",
      // An entry without a version never counted
      "- [ ] `apps/web/package.json:2` `@fitzzero/quickdraw-core`, with its changes in `patches/own.patch`",
    ];
    for (const args of [["--check"], ["--dry-run"], []]) {
      const { code, out } = runUpgrade(root, args);
      expect(code).toBe(3);
      expect(out).toContain(`
## Left to do by hand

### A patch of the app's own no longer applies

bun binds a patch to one version of a package. With any other one it leaves the patch out, often without a word. When 5.1.6 doesn't have the repair, make it again: `);
      expect(out).toContain(`\n\n${lines.join("\n")}\n\nEverything that changed`);
      expect(out).not.toContain("Nothing in the app's code is left");
    }
  });

  it("is no trouble when it's for the new version, or for something else", () => {
    const root = patchedApp("patch-new", {
      "package.json": "@fitzzero/quickdraw-core@5.1.6",
      "apps/api/package.json": "socket.io@4.8.3",
    });
    const { code, out } = runUpgrade(root);
    expect(code).toBe(0);
    expect(out).toContain("\nNothing in the app's code is left to do by hand.\n");
  });

  it("is found in a root that asks for no quickdraw package itself", () => {
    const root = patchedApp("patch-root", { "package.json": "@fitzzero/quickdraw-core@5.1.2" });
    for (const file of ["package.json", "bun.lock"]) {
      rewrite(root, file, (text) =>
        text.replaceAll(/ +"@fitzzero\/quickdraw-(?:lint|skills)": "\^5\.1\.2",\n/gu, ""),
      );
    }
    commit(root);
    const { code, out } = runUpgrade(root);
    expect(code).toBe(3);
    expect(out).not.toContain("in `package.json`");
    expect(out).toContain("- [ ] `package.json:2` `@fitzzero/quickdraw-core@5.1.2`");
  });
});

describe("--check and --dry-run", () => {
  it("write nothing, and run nothing but npm view", () => {
    const root = upgradeApp("dry");
    const before = appTree(root);
    const dry = runUpgrade(root, ["--dry-run"]);
    expect(dry.code).toBe(0);
    expect(dry.out).toContain("## quickdraw 5.1.2 to 5.1.6 (dry run: nothing written)");
    expect(dry.out).toContain("- Would set 5.1.6 in `package.json`, `apps/api/package.json`,");
    expect(dry.out).toContain(
      "- Would install it and run `quickdraw-skills link` and `bun run docs:generate`",
    );
    const check = runUpgrade(root, ["--check"]);
    expect(check.code).toBe(0);
    expect(check.out).toContain("## quickdraw 5.1.2 to 5.1.6 (check: nothing written)");
    expect(check.out).not.toContain("Would");
    for (const { calls } of [dry, check]) {
      expect(calls).toEqual(["npm view @fitzzero/quickdraw-core@latest version"]);
    }
    expect(appTree(root)).toEqual(before);
    expect(git(root, "status", "--porcelain", "--ignored")).toBe("");
  });

  it("also answer for a working tree with changes", () => {
    const root = upgradeApp("dry-dirty");
    rewrite(root, "env.example", (text) => `${text}MORE=1\n`);
    expect(runUpgrade(root, ["--dry-run"]).code).toBe(0);
    expect(runUpgrade(root, ["--check"]).code).toBe(0);
  });
});

describe("an upgrade refuses", () => {
  /** Runs it, and expects a refusal that wrote nothing and ran at most npm view. */
  function refusal(root: string, args: string[] = [], book = NO_NOTES): string {
    const before = appTree(root);
    const { code, out, err, calls } = runUpgrade(root, args, book);
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(calls.filter((command) => !command.startsWith("npm view "))).toEqual([]);
    expect(appTree(root)).toEqual(before);
    return err;
  }

  it("a working tree with changes, and names them", () => {
    const root = upgradeApp("refuse-dirty");
    writeFileSync(join(root, "notes.txt"), "a file git does not have is no change\n");
    expect(runUpgrade(root, ["--to", "5.1.4"]).code).toBe(0);
    expect(refusal(root)).toMatch(
      /^quickdraw-codemod: the working tree has changes, .* Commit or stash them first:\n M apps\/api\/package\.json\n/u,
    );
  });

  it("a folder without bun.lock, and says how bun.lockb becomes one", () => {
    const root = upgradeApp("refuse-lockless", (app) => {
      rmSync(join(app, "bun.lock"));
    });
    expect(refusal(root)).toMatch(
      /^quickdraw-codemod: there is no bun\.lock in .*repository\.\n$/u,
    );
    writeFileSync(join(root, "bun.lockb"), "");
    expect(refusal(root)).toContain("bun install --save-text-lockfile");
  });

  it("a 4.x app, which goes to 5.0 first", () => {
    const root = upgradeApp("refuse-v4", (app) => {
      rewrite(app, "bun.lock", (text) => text.replaceAll(/(quickdraw-\w+@)5\.1\.2/gu, "$14.1.1"));
    });
    expect(refusal(root)).toBe(
      'quickdraw-codemod: the app has quickdraw 4.1.1. Run "quickdraw-codemod v5" first, which moves a 4.x app to 5.0\n',
    );
  });

  it("an older version", () => {
    expect(refusal(upgradeApp("refuse-older"), ["--to", "5.1.1"])).toContain("No match found");
    const root = upgradeApp("refuse-older", (app) => {
      rewrite(app, "bun.lock", (text) => text.replaceAll(/(quickdraw-\w+@)5\.1\.2/gu, "$15.1.5"));
    });
    expect(refusal(root, ["--to", "5.1.4"])).toBe(
      "quickdraw-codemod: the app has quickdraw 5.1.5, and 5.1.4 is older. This command can't take an upgrade back: git can\n",
    );
  });

  it("a version that is newer than itself, whose notes it doesn't know", () => {
    const root = upgradeApp("refuse-newer");
    expect(refusal(root, [], { ...NO_NOTES, version: "5.1.5" })).toContain(
      "bunx @fitzzero/quickdraw-codemod@5.1.6 upgrade",
    );
    expect(runUpgrade(root, ["--to", "5.1.5"], { ...NO_NOTES, version: "5.1.5" }).code).toBe(0);
  });

  it("an app without quickdraw, or with one that is no release", () => {
    const bare = upgradeApp("refuse-bare", (app) => {
      rewrite(app, "bun.lock", (text) => text.replaceAll("@fitzzero/quickdraw-", "@other/"));
    });
    expect(refusal(bare)).toContain("depends on quickdraw");
    const linked = upgradeApp("refuse-linked", (app) => {
      rewrite(app, "bun.lock", (text) =>
        text.replace("quickdraw-core@5.1.2", "quickdraw-core@github:fitzzero/quickdraw#a1b2c3"),
      );
    });
    expect(refusal(linked)).toContain(
      "the app has @fitzzero/quickdraw-core from github:fitzzero/quickdraw#a1b2c3",
    );
  });

  it("a folder of the repository that has no package.json, and names the one to give", () => {
    const root = upgradeApp("refuse-folder");
    const folder = join(root, "apps");
    expect(runUpgrade(folder)).toMatchObject({
      code: 1,
      out: "",
      err: `quickdraw-codemod: there is no package.json in ${folder}. Name the root of the app's repository.\n`,
    });
  });

  it("a folder that is in no git repository, or not there", () => {
    const folder = join(tmpdir(), `quickdraw-upgrade-${String(process.pid)}`);
    expect(runUpgrade(folder).err).toBe(`quickdraw-codemod: there is no folder ${folder}\n`);
    mkdirSync(folder);
    try {
      const { code, err } = runUpgrade(folder);
      expect(code).toBe(1);
      expect(err).toContain(`${folder} is not in a git repository`);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});

describe("wrong usage", () => {
  it.each([
    [["--to", "5.1"], '--to takes a version (5.1.6), latest or next, not "5.1"'],
    [["--to", "5.1.6", "--from", "."], "leave --to out"],
    [["--shared", "packages/shared"], "Unknown option '--shared'"],
    [["again"], "name the app's repository root"],
    [["--heap", "1"], "--heap takes a whole number of MiB"],
  ])("%j ends with 2 and the usage", (args, message) => {
    const { code, err } = runUpgrade(".", args);
    expect(code).toBe(2);
    expect(err).toContain(message);
    expect(err).toContain("Usage: quickdraw-codemod upgrade <repo> [options]");
  });
});

describe("when something fails", () => {
  it("puts the manifests and the lockfile back after an install that failed", () => {
    const root = upgradeApp("fail-install");
    const before = appTree(root);
    const { code, out, err } = runUpgrade(root, [], NO_NOTES, {
      FAKE_FAILS: "install --ignore-scripts",
    });
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("the fake bun fails on purpose");
    expect(err).toContain("The manifests and bun.lock are as they were.");
    expect(appTree(root)).toEqual(before);
    expect(runUpgrade(root).code).toBe(0);
  });

  it("says that npm is still putting the version up, when that is why", () => {
    const root = upgradeApp("fail-gap");
    const before = appTree(root);
    const install = (says: string) =>
      runUpgrade(root, [], NO_NOTES, { FAKE_FAILS: "install --ignore-scripts", FAKE_SAYS: says });
    // bun's own words, 1.3.10's and 1.4.4's alike: a file that isn't there yet, and
    // a package that isn't.
    const gaps = [
      "error: GET https://registry.npmjs.org/@fitzzero/quickdraw-core/-/quickdraw-core-5.1.6.tgz - 404",
      'error: No version matching "5.1.6" found for specifier "@fitzzero/quickdraw-lint" (but package exists)',
    ];
    for (const line of gaps) {
      const { code, err } = install(`Resolving dependencies\n${line}\nerror: failed to resolve`);
      expect(code).toBe(1);
      expect(err).toBe(
        [
          "quickdraw-codemod: bun install, for quickdraw 5.1.6",
          "quickdraw-codemod: npm is still putting 5.1.6 up: it names the version and doesn't have all of its files yet. Try again in a few minutes.",
          line,
          "The manifests and bun.lock are as they were.",
          "",
        ].join("\n"),
      );
      expect(appTree(root)).toEqual(before);
    }
    // Not these, which a few minutes don't change.
    const others = [
      'error: No version matching "5.1.6" found for specifier "@fitzzero/quickdraw-lint" (blocked by minimum-release-age: 259200 seconds)',
      "error: GET https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz - 404",
    ];
    for (const line of others) {
      const { code, err } = install(line);
      expect(code).toBe(1);
      expect(err).toContain(`bun install failed (exit code 1)\n${line}\n`);
    }
  });

  it("puts them back too when bun installs another version, and names the entry", () => {
    const root = upgradeApp("fail-range", (app) => {
      rewrite(app, "apps/api/package.json", (text) =>
        text.replace('core": "5.1.2"', 'core": "latest"'),
      );
    });
    const before = appTree(root);
    const { code, err } = runUpgrade(root, ["--to", "5.1.5"]);
    expect(code).toBe(1);
    expect(err).toBe(
      [
        "quickdraw-codemod: bun install, for quickdraw 5.1.5",
        "quickdraw-codemod: bun did not install 5.1.5 everywhere. Give these entries `^`, `~` or an exact version first:",
        '  apps/api/package.json:7 asks for "latest" and gets @fitzzero/quickdraw-core 5.1.6',
        "The manifests and bun.lock are as they were.",
        "",
      ].join("\n"),
    );
    expect(appTree(root)).toEqual(before);
  });

  it("leaves a script of the app that failed to be run again, and still prints the rest", () => {
    const root = upgradeApp("fail-docs");
    const { code, out, err } = runUpgrade(root, [], NO_NOTES, { FAKE_FAILS: "run docs:generate" });
    expect(code).toBe(3);
    expect(out).toContain("- Installed it and ran `quickdraw-skills link`\n");
    expect(out).toContain(
      "## Left to do by hand\n\n### `bun run docs:generate` failed\n\nRun it again once the app works with quickdraw 5.1.6.\n",
    );
    expect(err).toContain("the fake bun fails on purpose: run docs:generate");
    expect(locked(root)).toEqual(["5.1.6"]);
  });
});

describe("the heap", () => {
  it("is sized by the sources of the packages that use quickdraw", () => {
    const root = upgradeApp("heap");
    expect(relaunchHeap(["upgrade", root])).toBeUndefined();
    // Without packages/ui, which has no quickdraw entry, declarations and generated code.
    expect(relaunchHeap(["upgrade", root, "--heap", "4096"])).toEqual({ heap: 4096, files: 19 });
    expect(relaunchHeap(["upgrade", join(root, "nowhere"), "--heap", "4096"])).toBeUndefined();
  });
});
