// Runs `upgrade --check` on an app's own past, and compares what it finds with what
// that upgrade cost: the public template (fitzzero/quickdraw-starter) as it was at
// quickdraw 5.0.0, the commit before it went to 5.1.2. Run it by hand after a change to
// a note or to what the notes read the code with. It needs the build and the network.
//
//   node scripts/try-history.mjs
//   node scripts/try-history.mjs <repository> <commit> [<version>]
//
// The second form takes any other app, a folder or a URL. There is no list to compare
// it with, so it prints how often each note came up, and nothing of the app.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TEMPLATE = "https://github.com/fitzzero/quickdraw-starter";
/** The parent of e7d1b9f, "Adopt quickdraw 5.1.2". */
const COMMIT = "f1b79855a469ec9a77385b46fb542ae365c2f7e8";
const VERSION = "5.1.6";

/**
 * What the notes have to find there. The first four are what the template had to
 * change by hand that day (the list needed one more statement than its budget had).
 * The types and the lists of fields followed with 5.1.4 and 5.1.6.
 */
const EXPECTED = {
  "rowless-methods": ["apps/api/src/services/message/index.ts:81"],
  "dev-sign-in-env": [".env.infra:21", ".env.infra.codespaces:17"],
  "session-ended-screen": [
    "apps/web/src/components/layout/AuthGate.tsx:48",
    "apps/web/src/components/layout/UserMenu.tsx:37",
    "apps/web/src/hooks/useFilteredNavigation.ts:53",
  ],
  "self-list-policy": ["apps/api/src/services/chat/index.ts:112"],
  "tracked-type": [
    "packages/db/src/testing.ts:47",
    "packages/db/src/index.ts:86",
    "apps/api/src/services/chat/membership.ts:137",
    "apps/api/src/services/chat/membership.ts:152",
    "apps/api/src/services/message/index.ts:14",
    "apps/api/src/services/message/index.ts:129",
  ],
  "mock-session": ["apps/web/src/components/chat/ChatWindow.stories.tsx:82"],
  "admin-editable": [
    "packages/shared/src/contracts/chat.ts:162",
    "packages/shared/src/contracts/definition.ts:46",
    "packages/shared/src/contracts/document.ts:54",
    "packages/shared/src/contracts/game.ts:185",
    "packages/shared/src/contracts/message.ts:78",
    "packages/shared/src/contracts/push.ts:50",
    "packages/shared/src/contracts/user.ts:72",
  ],
};

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));

function say(line) {
  process.stdout.write(`${line}\n`);
}

/** The report's notes with their places: `{ "admin-editable": ["a.ts:1", ...] }`. */
function notesIn(report) {
  const notes = {};
  let places = [];
  for (const line of report.split("\n")) {
    const id = /^### .*\(`([a-z0-9-]+)`, [^)]+\)$/u.exec(line)?.[1];
    if (id !== undefined) {
      places = notes[id] = [];
    }
    const place = /^- \[ \] `([^`]+)`/u.exec(line)?.[1];
    if (place !== undefined) {
      places.push(place);
    }
  }
  return notes;
}

/** Checks `commit` of `repository` out in a folder of its own, and returns what `upgrade` says there. */
function check(repository, commit, version) {
  const app = mkdtempSync(join(tmpdir(), "quickdraw-history-"));
  const git = (...args) => {
    execFileSync("git", ["-C", app, ...args], { stdio: ["ignore", "ignore", "inherit"] });
  };
  try {
    git("init", "--quiet");
    git("fetch", "--quiet", "--depth", "1", repository, commit);
    git("checkout", "--quiet", "FETCH_HEAD");
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [join(PACKAGE, "bin/cli.mjs"), "upgrade", app, "--check", "--to", version],
      { encoding: "utf8" },
    );
    if (status !== 0 && status !== 3) {
      throw new Error(`upgrade failed (exit code ${status}):\n${stderr}`);
    }
    return stdout;
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
}

/** Compares what the notes find in the template's past with the list above. */
function compare() {
  const report = check(TEMPLATE, COMMIT, VERSION);
  const found = notesIn(report);
  say(`${report.split("\n")[0]}, the template at ${COMMIT.slice(0, 7)}\n`);
  let wrong = 0;
  for (const id of new Set([...Object.keys(EXPECTED), ...Object.keys(found)])) {
    const [expected, places] = [EXPECTED[id] ?? [], found[id] ?? []];
    say(`${id}: ${places.length}`);
    const missing = expected.filter((place) => !places.includes(place));
    wrong += missing.length;
    for (const place of places) {
      const isNew = !expected.includes(place);
      wrong += isNew ? 1 : 0;
      say(`  ${isNew ? "NEW " : ""}${place}`);
    }
    for (const place of missing) {
      say(`  MISSING ${place}`);
    }
  }
  say(wrong === 0 ? "\nAs expected." : `\n${wrong} not as expected.`);
  return wrong === 0 ? 0 : 1;
}

/** Says how often each note comes up in another app, and nothing of the app. */
function count(repository, commit, version = VERSION) {
  let [source, at] = [repository, commit];
  // `git fetch` takes a whole hash or a branch, and a person types a short one.
  if (existsSync(repository)) {
    source = resolve(repository);
    at = execFileSync("git", ["-C", source, "rev-parse", `${commit}^{commit}`], {
      encoding: "utf8",
    });
  }
  const notes = Object.entries(notesIn(check(source, at.trim(), version)));
  say(notes.map(([id, places]) => `${id}: ${places.length}`).join("\n") || "no notes");
  return 0;
}

const [repository, commit, version] = process.argv.slice(2);
try {
  if (!existsSync(join(PACKAGE, "dist/cli.js"))) {
    throw new Error("there is no build: run `bun run build` in packages/codemod first");
  }
  if (repository !== undefined && commit === undefined) {
    throw new Error("name the commit too: node scripts/try-history.mjs <repository> <commit>");
  }
  process.exitCode = repository === undefined ? compare() : count(repository, commit, version);
} catch (error) {
  process.stderr.write(`try-history: ${error.message}\n`);
  process.exitCode = 1;
}
