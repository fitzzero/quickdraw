// The `quickdraw-audit` command (../../bin/quickdraw-audit.mjs): which advisories a
// change answers for, on recorded output of `bun audit --json`, and the command itself
// in temporary repositories with a `bun` that prints what their bun.lock says. So
// nothing here needs a network.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  AuditError,
  judge,
  parseAudit,
  readIgnores,
  toMarkdown,
  toText,
} from "../../bin/quickdraw-audit.mjs";

const BIN = path.resolve(import.meta.dirname, "../../bin/quickdraw-audit.mjs");
const ESBUILD = {
  id: 1120680,
  url: "https://github.com/advisories/GHSA-g7r4-m6w7-qqqr",
  title: "esbuild allows arbitrary file read when running the development server on Windows",
  severity: "low",
};
const ZOD = {
  id: 1243066,
  url: "https://github.com/advisories/GHSA-mrhx-c7xc-m3w5",
  title: "Zod can exhaust memory while validating oversized constrained collections",
  severity: "high",
};
const esbuild = { package: "esbuild", id: "GHSA-g7r4-m6w7-qqqr" };
const zod = { package: "zod", id: "GHSA-mrhx-c7xc-m3w5" };
const why = { copy: "the only copy", reason: "never reached", until: "its parent moves" };

const none = parseAudit("{}\n");
const onlyEsbuild = parseAudit(JSON.stringify({ esbuild: [ESBUILD] }));
const both = parseAudit(JSON.stringify({ esbuild: [ESBUILD], zod: [ZOD] }));

const base = realpathSync(mkdtempSync(path.join(tmpdir(), "quickdraw-audit-test-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** A folder with these files. A value that is no text is written as JSON. */
function folder(files) {
  const root = mkdtempSync(path.join(base, "app-"));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(
      path.join(root, file),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
  return root;
}

describe("parseAudit", () => {
  it("reads one advisory for each package and GHSA id", () => {
    expect(none).toEqual([]);
    expect(both).toMatchObject([esbuild, zod]);
    // the same advisory listed for two ranges of one package
    expect(parseAudit(JSON.stringify({ zod: [ZOD, { ...ZOD, id: 1 }] }))).toHaveLength(1);
    // one without a GHSA id goes by its number
    expect(parseAudit(JSON.stringify({ zod: [{ id: 7 }] }))).toMatchObject([{ id: "7" }]);
  });

  it("refuses output that is no report: bun prints nothing without a network", () => {
    for (const output of ["", "ConnectionRefused: audit request failed", "null", "[]"]) {
      expect(() => parseAudit(output)).toThrow(AuditError);
    }
    expect(() => parseAudit('{"zod":{}}')).toThrow(/no list of advisories for zod/);
  });
});

describe("judge", () => {
  it("without a base, fails on every advisory that is not ignored", () => {
    expect(judge({ head: both, ignores: [] })).toMatchObject({ open: [esbuild, zod], stale: [] });
    expect(judge({ head: both, ignores: [esbuild] })).toMatchObject({ open: [zod], stale: [] });
    // the id alone is not enough: the entry names its package
    expect(judge({ head: onlyEsbuild, ignores: [{ ...esbuild, package: "vite" }] }).open).toEqual(
      onlyEsbuild,
    );
  });

  it("with a base, fails only on the advisories the change adds", () => {
    expect(judge({ head: both, base: onlyEsbuild, ignores: [] })).toMatchObject({
      open: [zod],
      known: 1,
    });
    // a second copy of the package has the same package and id, so it's not new
    expect(judge({ head: both, base: both, ignores: [] })).toMatchObject({ open: [], known: 2 });
    expect(judge({ head: both, base: none, ignores: [esbuild, zod] }).open).toEqual([]);
  });

  it("reports a stale entry, with a base only to the change that cleared it", () => {
    const ignores = [esbuild, zod];
    expect(judge({ head: onlyEsbuild, ignores }).stale).toEqual([zod]);
    expect(judge({ head: onlyEsbuild, base: both, ignores }).stale).toEqual([zod]);
    expect(judge({ head: onlyEsbuild, base: onlyEsbuild, ignores }).stale).toEqual([]);
  });
});

describe("the report", () => {
  it("is Markdown that mentions nobody, and nothing without findings", () => {
    expect(toMarkdown(judge({ head: none, ignores: [] }))).toBe("");
    const head = parseAudit(JSON.stringify({ zod: [{ ...ZOD, title: "a | b `@someone`" }] }));
    const report = toMarkdown(judge({ head, ignores: [esbuild] }));
    expect(report).toContain(
      `| \`zod\` | high | [GHSA-mrhx-c7xc-m3w5](${ZOD.url}) | \`a \\| b '@someone'\` |`,
    );
    expect(report).toContain("- `esbuild` GHSA-g7r4-m6w7-qqqr");
    expect(report).toContain("`auditIgnore` in `package.json`");
  });

  it("is text for a terminal, also without findings", () => {
    expect(toText(judge({ head: none, ignores: [] }))).toBe("No open advisories.");
    expect(toText(judge({ head: both, base: both, ignores: [] }), "dev")).toBe(
      "No advisories added to dev.\n2 open already on dev: the daily check reports those.",
    );
    const report = toText(judge({ head: onlyEsbuild, ignores: [zod] }));
    expect(report).toContain("esbuild (low) GHSA-g7r4-m6w7-qqqr: esbuild allows");
    expect(report).toContain("  zod GHSA-mrhx-c7xc-m3w5");
  });
});

describe("readIgnores", () => {
  const ignores = (auditIgnore) => readIgnores(folder({ "package.json": { auditIgnore } }));

  it("reads `auditIgnore` of the app's package.json, which it can leave out", () => {
    expect(readIgnores(folder({ "package.json": {} }))).toEqual([]);
    expect(ignores([])).toEqual([]);
    expect(ignores([{ ...zod, ...why }])).toEqual([{ ...zod, ...why }]);
  });

  it("refuses an entry that lacks a field, and says which", () => {
    for (const field of ["id", "package", "copy", "reason", "until"]) {
      for (const value of [undefined, "", "  ", 7]) {
        expect(() =>
          ignores([
            { ...zod, ...why },
            { ...zod, ...why, [field]: value },
          ]),
        ).toThrow(`entry 2 of "auditIgnore" in package.json needs a text for "${field}"`);
      }
    }
    expect(() => ignores([null])).toThrow(AuditError);
    expect(() => ignores(["GHSA-mrhx-c7xc-m3w5"])).toThrow(AuditError);
  });

  it("refuses anything but a list, and a package.json that it can't read", () => {
    for (const value of [{}, "zod", null]) {
      expect(() => ignores(value)).toThrow('"auditIgnore" in package.json has to be a list');
    }
    expect(() => readIgnores(folder({}))).toThrow(AuditError);
    expect(() => readIgnores(folder({ "package.json": "{" }))).toThrow(AuditError);
    expect(() => readIgnores(folder({ "package.json": "[]" }))).toThrow(AuditError);
  });
});

// A `bun` whose audit is what the bun.lock beside it says, as the real one goes by
// the folder that it's started in.
const tools = folder({
  bun: '#!/bin/sh\n[ "$*" = "audit --json" ] || exit 9\ncat bun.lock\n[ "$(cat bun.lock)" = "{}" ]\n',
});
chmodSync(path.join(tools, "bun"), 0o755);

function audit(cwd, ...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, PATH: `${tools}${path.delimiter}${process.env.PATH}` },
  });
  return { status, stdout, stderr };
}
const git = (cwd, ...args) => {
  const identity = ["-c", "user.name=test", "-c", "user.email=test@example.com"];
  const { status, stderr } = spawnSync("git", [...identity, ...args], { cwd, encoding: "utf8" });
  expect(status, stderr).toBe(0);
};
const commit = (cwd) => {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "--no-verify", "-m", "a commit");
};

describe("the command", () => {
  it("audits the folder it's in, or the one of --dir, and never its own", () => {
    const clean = folder({ "package.json": {}, "bun.lock": "{}" });
    const open = folder({ "package.json": {}, "bun.lock": { zod: [ZOD] } });
    expect(audit(clean)).toMatchObject({ status: 0, stdout: "No open advisories.\n" });
    expect(audit(open)).toMatchObject({ status: 1 });
    expect(audit(clean, "--dir", open).stdout).toContain("GHSA-mrhx-c7xc-m3w5");
    expect(audit(path.dirname(open), "--dir", path.basename(open))).toMatchObject({ status: 1 });
    expect(audit(open, "--dir", clean, "--markdown")).toMatchObject({ status: 0, stdout: "" });
  });

  it("goes by the app's `auditIgnore`, and fails on an entry that matches nothing", () => {
    const ignoring = { auditIgnore: [{ ...zod, ...why }] };
    expect(audit(folder({ "package.json": ignoring, "bun.lock": { zod: [ZOD] } })).status).toBe(0);
    const stale = audit(folder({ "package.json": ignoring, "bun.lock": "{}" }));
    expect(stale).toMatchObject({ status: 1 });
    expect(stale.stdout).toContain("nothing matches any more");
  });

  it("compares with a commit of the app's repository, from another folder too", () => {
    const app = folder({ "package.json": {}, "bun.lock": { esbuild: [ESBUILD] } });
    git(app, "init", "-q");
    commit(app);
    writeFileSync(path.join(app, "bun.lock"), JSON.stringify({ esbuild: [ESBUILD], zod: [ZOD] }));
    const elsewhere = folder({});
    const added = audit(elsewhere, "--dir", app, "--new-since", "HEAD");
    expect(added.status).toBe(1);
    expect(added.stdout).toContain("GHSA-mrhx-c7xc-m3w5");
    expect(added.stdout).not.toContain("GHSA-g7r4-m6w7-qqqr");
    commit(app);
    expect(audit(elsewhere, "--dir", app, "--new-since", "HEAD").status).toBe(0);
    expect(audit(elsewhere, "--dir", app, "--new-since", "HEAD^").status).toBe(1);
  });

  it("finds the lockfile of an app in a folder of its repository", () => {
    const root = folder({
      "bun.lock": "{}",
      "package.json": {},
      "app/package.json": {},
      "app/bun.lock": { zod: [ZOD] },
    });
    git(root, "init", "-q");
    commit(root);
    expect(audit(root, "--dir", "app", "--new-since", "HEAD").status).toBe(0);
  });

  it("counts every advisory as new to a commit without a lockfile", () => {
    const app = folder({ "package.json": {} });
    git(app, "init", "-q");
    commit(app);
    writeFileSync(path.join(app, "bun.lock"), JSON.stringify({ zod: [ZOD] }));
    expect(audit(app, "--new-since", "HEAD").status).toBe(1);
  });
});

describe("the command, asked for something it can't do or for help", () => {
  it("exits 2 when it can't audit, which is no finding", () => {
    const app = folder({ "package.json": {}, "bun.lock": "{}" });
    git(app, "init", "-q");
    const refused = [
      [audit(app, "--new-since", "nowhere"), "no commit nowhere"],
      [audit(app, "--new-since", ""), "need a value"],
      [audit(app, "--dir", ""), "need a value"],
      [audit(app, "--what"), "Usage: quickdraw-audit"],
      [audit(app, "--dir", path.join(app, "nowhere")), "cannot read"],
      [audit(folder({ "package.json": {} })), "no bun.lock in"],
      [audit(folder({ "package.json": {}, "bun.lock": "no network" })), "printed no JSON"],
      [audit(folder({ "package.json": { auditIgnore: [zod] }, "bun.lock": "{}" })), '"copy"'],
    ];
    for (const [{ status, stdout, stderr }, message] of refused) {
      expect(stderr).toContain(message);
      expect(status).toBe(2);
      expect(stdout).toBe("");
    }
  });

  it("runs through the link that an install makes, and says how it's used", () => {
    const link = path.join(folder({}), "quickdraw-audit");
    symlinkSync(BIN, link);
    const { status, stdout } = spawnSync(process.execPath, [link, "--help"], { encoding: "utf8" });
    expect(status).toBe(0);
    expect(stdout).toContain("Usage: quickdraw-audit");
  });
});
