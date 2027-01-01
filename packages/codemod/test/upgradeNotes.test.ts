// What `quickdraw-codemod upgrade` does with upgrade notes, on notes of its own:
// which ones it shows for which versions, the edits it makes and formats, and what
// it lists for a person, with file and line. The notes that ship have tests of their
// own (notes.test.ts, detectors.test.ts).

import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type PropertyAssignment, SyntaxKind } from "ts-morph";
import { afterAll, describe, expect, it } from "vitest";
import type { UpgradeApp } from "../src/upgrade/app";
import type { Finding, UpgradeNote } from "../src/upgrade/notes";
import type { NoteBook } from "../src/upgrade/plan";
import { noteVersions } from "../src/upgrade/versions";
import { removeCopies } from "./helpers";
import { appTree, formattedApp, git, rewrite, runUpgrade, upgradeApp } from "./upgradeApp";

afterAll(() => {
  removeCopies();
});

/** The properties called `name` in the app's sources. */
function properties(app: UpgradeApp, name: string): PropertyAssignment[] {
  return app.sources.flatMap((file) =>
    file
      .getDescendantsOfKind(SyntaxKind.PropertyAssignment)
      .filter((property) => property.getName() === name),
  );
}

const recovery: UpgradeNote = {
  id: "recovery",
  title: "`connectionStateRecovery` is gone",
  todo: "Take it out.",
  detect: (app) => properties(app, "connectionStateRecovery").map((node) => app.at(node)),
  fix: (app) => {
    for (const property of properties(app, "connectionStateRecovery")) {
      property.remove();
    }
  },
};

/** Whether a property stands in an object that is an argument of a call. */
function isInCall(property: PropertyAssignment): boolean {
  return property.getParent().getParent()?.isKind(SyntaxKind.CallExpression) === true;
}

const share: UpgradeNote = {
  id: "share",
  title: 'A kit\'s `share: "all"` is `"caller"` now',
  todo: 'Write `share: "caller"`.',
  detect: (app) =>
    properties(app, "share")
      .filter((property) => property.getInitializer()?.getText() === '"all"')
      .map((property) =>
        app.at(property, isInCall(property) ? undefined : "built outside of the call"),
      ),
  fix: (app) => {
    for (const property of properties(app, "share").filter(isInCall)) {
      property.setInitializer('"caller"');
    }
  },
};

const editable: UpgradeNote = {
  id: "editable",
  title: "The admin kit asks for `editable`",
  todo: "Name the fields an admin may change.",
  detect: (app) =>
    app.sources.flatMap((file) =>
      file
        .getDescendantsOfKind(SyntaxKind.CallExpression)
        .filter((call) => call.getExpression().getText() === "admin.contract")
        .map((call) => app.at(call, "`admin.contract` without `editable`")),
    ),
};

const nodeEnv: UpgradeNote = {
  id: "node-env",
  title: "Boot reads `NODE_ENV`",
  todo: "Set `NODE_ENV=development` for development.",
  detect: (app) =>
    app.files
      .filter((file) => file === "env.example" && app.read(file)?.includes("NODE_ENV=") === false)
      .map((file) => ({ file, line: 1 })),
};

const session: UpgradeNote = {
  id: "session",
  title: "A session can end",
  todo: "Show its `status`.",
  detect: (app) =>
    app.sources
      .filter((file) => file.getText().includes("useQuickdraw()"))
      .map((file) => app.at(file.getFunctions()[0] ?? file)),
};

const CHANGELOG = `
## [Unreleased]

- Env (note: node-env)

## [5.1.6] - 2026-12-02

- **Admin kit.** It asks
  for \`editable\` (note: editable)

## [5.1.5] - 2026-12-02

- Share (note: share)

## [5.1.4] - 2026-10-25

- Recovery (note: recovery)

## [5.1.2] - 2026-10-11

- Session (note: session)
`;

/** The notes of a test. */
function book(...notes: UpgradeNote[]): NoteBook {
  return { version: "5.1.6", notes, versions: () => noteVersions(CHANGELOG) };
}

/** The ids of the notes left by hand, in their order. */
function left(out: string): string[] {
  const list = out.split("## Left to do by hand")[1] ?? "";
  return [...list.matchAll(/^### .*\(`([a-z-]+)`, /gmu)].map((match) => match[1] ?? "");
}

describe("the notes an upgrade shows", () => {
  it("are those that came after the app's version, up to the target, the oldest first", () => {
    const root = upgradeApp("notes-range");
    const all = book(nodeEnv, editable, share, recovery, session);
    // 5.1.2 is what the app has, and what isn't released came with no version of npm's.
    const check = (...args: string[]): string => runUpgrade(root, ["--check", ...args], all).out;
    expect(left(check("--to", "5.1.6"))).toEqual(["share", "editable"]);
    expect(left(check("--to", "5.1.5"))).toEqual(["share"]);
    expect(check("--to", "5.1.4")).toContain("Nothing in the app's code is left to do by hand.");
    rewrite(root, "bun.lock", (text) =>
      text.replaceAll("quickdraw-core@5.1.2", "quickdraw-core@5.0.1"),
    );
    expect(left(check("--to", "5.1.4"))).toEqual(["session"]);
  });

  it("have a title, what to do, and each place with its file and line", () => {
    const root = upgradeApp("notes-print");
    const { code, out } = runUpgrade(root, [], book(editable));
    expect(code).toBe(3);
    expect(out).toContain(
      [
        "",
        "## Left to do by hand",
        "",
        "### The admin kit asks for `editable` (`editable`, 5.1.6)",
        "",
        "Name the fields an admin may change.",
        "",
        "- [ ] `packages/shared/src/contracts/task.ts:11` `admin.contract` without `editable`",
        "",
        "Everything that changed, ",
      ].join("\n"),
    );
  });

  it("are only those that touch the app, wherever it has quickdraw", () => {
    const root = upgradeApp("notes-where");
    const { out } = runUpgrade(root, ["--check"], {
      ...book(session, { ...recovery, fix: undefined } as UpgradeNote),
      versions: () => ({ session: "5.1.3", recovery: "5.1.3" }),
    });
    const places = [...out.matchAll(/^- \[ \] `([^`]+)`/gmu)].map((match) => match[1]);
    expect(places).toEqual([
      // A folder whose name would be a glob, and a test beside `src`. Not packages/ui, which has its own.
      "apps/web/src/app/[locale]/page.tsx:3",
      "apps/api/src/index.ts:7",
      "apps/api/test/task.test.ts:4",
    ]);
    rewrite(root, "packages/shared/src/contracts/task.ts", (text) =>
      text.replace("entity: task }),", "entity: task, editable: [] }),"),
    );
    expect(runUpgrade(root, ["--check"], book(recovery)).code).toBe(0);
  });

  it("look at the files as they are, with the ones that git doesn't have yet", () => {
    const root = upgradeApp("notes-files");
    rmSync(join(root, "apps/api/src/index.ts"));
    rewrite(root, "apps/api/test/task.test.ts", (text) => `\n\n${text}`);
    writeFileSync(
      join(root, "apps/web/src/new.ts"),
      "export const options = { connectionStateRecovery: {} };\n",
    );
    const { out } = runUpgrade(root, ["--check"], book({ ...recovery, fix: () => undefined }));
    const places = [...out.matchAll(/^- \[ \] `([^`]+)`/gmu)].map((match) => match[1]);
    expect(places.toSorted()).toEqual(["apps/api/test/task.test.ts:6", "apps/web/src/new.ts:1"]);
  });

  it("name a place once, also when a note comes to it in two ways", () => {
    const root = upgradeApp("notes-once");
    const detect = (app: UpgradeApp): Finding[] => [
      ...editable.detect(app),
      ...editable.detect(app),
    ];
    const { out } = runUpgrade(root, ["--check"], book({ ...editable, detect }));
    expect(out.match(/^- \[ \] .*$/gmu)).toHaveLength(1);
  });

  it("need an entry in the changelog, and never drop out in silence", () => {
    const root = upgradeApp("notes-unknown");
    const unknown = runUpgrade(root, [], book({ ...editable, id: "unknown" }));
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain('no entry of CHANGELOG.md ends with "(note: unknown)"');
    const detect = (): never => {
      throw new Error("no such node");
    };
    const failing = runUpgrade(root, [], book({ ...editable, detect }));
    expect(failing.code).toBe(1);
    expect(failing.err).toContain('the note "editable" could not look at the app: no such node');
    expect(git(root, "status", "--porcelain")).toBe("");
  });
});

describe("the edits of an upgrade", () => {
  it("are saved and formatted, the docs follow them, and what is left has its new line", () => {
    const root = formattedApp("edits");
    const { code, out } = runUpgrade(root, [], book(recovery, share, editable));
    const tree = appTree(root);
    expect(tree.get("apps/api/src/index.ts")).toBe(
      [
        'import { createServer } from "./quickdraw.js";',
        'import { taskService } from "./services/task.js";',
        "",
        "await createServer({",
        "  services: { taskService },",
        "  socket: {",
        "    pingInterval: 25_000,",
        "  },",
        "});",
        "",
      ].join("\n"),
    );
    // Fits on a line now, and the app's formatter puts it on one.
    expect(tree.get("apps/api/test/task.test.ts")).toContain(
      "createTestApp({ services: { taskService }, socket: {} });",
    );
    expect(tree.get("packages/shared/src/contracts/task.ts")).toContain('share: "caller"');
    expect(tree.get("docs/api/taskService.md")).toContain('share: "caller"');
    expect(out).toContain(
      "- Edited `apps/api/src/index.ts`, `apps/api/test/task.test.ts` (note `recovery`)\n",
    );
    expect(out).toContain("- Edited `packages/shared/src/contracts/task.ts` (note `share`)\n");
    // The edit of `share` can't do this one.
    expect(out).toContain("- [ ] `apps/api/src/services/task.ts:5` built outside of the call\n");
    expect(out).not.toContain("task.ts:10");
    expect(left(out)).toEqual(["share", "editable"]);
    expect(code).toBe(3);
  });

  it("get the places as they are after the edits before them", () => {
    const seen: (readonly Finding[])[] = [];
    const ping: UpgradeNote = {
      ...editable,
      detect: (app) => properties(app, "pingInterval").map((node) => app.at(node)),
      fix: (_, findings) => {
        seen.push(findings);
      },
    };
    const root = formattedApp("edits-places");
    // `connectionStateRecovery` is the line above, and a check leaves it there.
    const check = runUpgrade(root, ["--check"], book(recovery, ping));
    expect(check.out).toContain("- [ ] `apps/api/src/index.ts:8`\n");
    const { out } = runUpgrade(root, [], book(recovery, ping));
    expect(out).toContain("- [ ] `apps/api/src/index.ts:7`\n");
    const place = { file: "apps/api/src/index.ts", line: 7 };
    expect(seen).toEqual([[place], [place]]);
  });

  it("leave a guess of several notes as it was, with the names of the others", () => {
    const guess = (id: string): UpgradeNote => ({
      ...editable,
      id,
      detect: (app) => editable.detect(app).map((found) => ({ ...found, isGuess: true })),
    });
    const line =
      "without `editable`; if it makes quickdraw's server, `editable` can be about it too";
    // With an edit somewhere else, which has the notes look again, and without one
    for (const edits of [[recovery], []]) {
      for (const mode of [["--check"], []]) {
        const root = formattedApp(`guess-${String(edits.length)}${mode.join("")}`);
        const { out } = runUpgrade(root, mode, book(...edits, guess("share"), guess("editable")));
        expect(out.split("\n").filter((text) => text.includes("`admin.contract`"))).toEqual([
          expect.stringContaining(line),
        ]);
        expect(left(out)).toEqual(["share"]);
      }
    }
  });

  it("can move the lines of what is left, once they are formatted", () => {
    const root = formattedApp("edits-lines");
    const long: UpgradeNote = {
      ...share,
      fix: (app) => {
        const values = Array.from({ length: 12 }, (_, index) => `"value ${String(index)}"`);
        app.sources
          .find((file) => file.getBaseName() === "task.ts" && file.getText().includes("admin."))
          ?.insertStatements(2, `export const values = [${values.join(", ")}];`);
      },
    };
    const { out } = runUpgrade(root, [], book(long, editable));
    const line = Number(/contracts\/task\.ts:(\d+)` `admin\.contract`/u.exec(out)?.[1]);
    const text = appTree(root).get("packages/shared/src/contracts/task.ts") ?? "";
    expect(text.split("\n")[line - 1]).toContain("...admin.contract({");
    // Its own line, one for the statement and the ones the formatter made of it.
    expect(line).toBeGreaterThan(20);
  });

  it("are what a check and a dry run say, which write none of them", () => {
    const root = formattedApp("edits-dry");
    const notes = book(recovery, share);
    const check = runUpgrade(root, ["--check"], notes);
    const dry = runUpgrade(root, ["--dry-run"], notes);
    expect(git(root, "status", "--porcelain")).toBe("");
    for (const { code, out } of [check, dry]) {
      expect(code).toBe(3);
      expect(out).toContain(
        "- Would edit `apps/api/src/index.ts`, `apps/api/test/task.test.ts` (note `recovery`)\n",
      );
      expect(out).toContain(
        "- Would edit `packages/shared/src/contracts/task.ts` (note `share`)\n",
      );
      expect(left(out)).toEqual(["share"]);
    }
    expect(runUpgrade(root, ["--check"], book(recovery)).code).toBe(0);
    expect(runUpgrade(root, [], notes).code).toBe(3);
  });

  it("leave a note to a person when its edit fails, and keep the others", () => {
    const root = formattedApp("edits-broken");
    const broken: UpgradeNote = {
      ...share,
      fix: (app) => {
        // In a file that the edit before it changed, and in another one.
        for (const file of app.sources) {
          file.addStatements("half();");
        }
        throw new Error("no");
      },
    };
    const notes = book(recovery, broken);
    const edited =
      "Would edit `apps/api/src/index.ts`, `apps/api/test/task.test.ts` (note `recovery`)";
    const why = 'quickdraw-codemod: the edit of the note "share" failed, so do it by hand: no\n';
    const dry = runUpgrade(root, ["--dry-run"], notes);
    expect(left(dry.out)).toEqual(["share"]);
    expect(dry.out.match(/^- Would edit .*$/gmu)).toEqual([`- ${edited}`]);
    expect(dry.err).toBe(why);
    const { code, out, err } = runUpgrade(root, [], notes);
    expect(code).toBe(3);
    expect(err).toContain(why);
    expect(left(out)).toEqual(["share"]);
    expect(out.match(/^- Edited .*$/gmu)).toEqual([`- ${edited.replace("Would edit", "Edited")}`]);
    expect([...appTree(root).values()].join("\n")).not.toContain("half()");
    expect(appTree(root).get("apps/api/src/index.ts")).not.toContain("connectionStateRecovery");
  });

  it("keep a note that can't look at the edited app on the list", () => {
    const root = formattedApp("edits-blind");
    const once: UpgradeNote = {
      ...editable,
      detect: (app) => {
        if (properties(app, "connectionStateRecovery").length === 0) {
          throw new Error("lost");
        }
        return editable.detect(app);
      },
    };
    const { code, out } = runUpgrade(root, [], book(recovery, once));
    expect(code).toBe(3);
    expect(left(out)).toEqual(["editable"]);
  });

  it("say so when the app's formatter fails on them", () => {
    const root = formattedApp("edits-format", "{bad\n");
    const { code, out, err } = runUpgrade(root, [], book(recovery));
    expect(code).toBe(3);
    expect(out).toContain("### `oxfmt apps/api/src/index.ts apps/api/test/task.test.ts` failed");
    expect(err).toContain("oxfmt apps/api/src/index.ts apps/api/test/task.test.ts failed:\n");
  });
});
