// What `upgrade` prints: what it did, and what is left. It's Markdown that also
// reads well in a terminal, so that a pull request can have it as it is.

import type { Hit } from "./edits";
import type { UpgradeResult } from "./index";
import { UNRELEASED } from "./versions";

const CHANGELOG = "https://github.com/fitzzero/quickdraw/blob/main/CHANGELOG.md";

function list(items: readonly string[], conjunction = ", "): string {
  return items.map((item) => `\`${item}\``).join(conjunction);
}

/** What the command changed or, in a dry run, would change; in a check, only the edits. */
function changes({ mode, version, manifests, ran, edits }: UpgradeResult): string[] {
  const did = mode === "run";
  const inManifests = `${version} in ${list(manifests)}`;
  const andRan = ran.length === 0 ? "" : ` and ${did ? "ran" : "run"} ${list(ran, " and ")}`;
  return [
    ...(mode === "check" || manifests.length === 0
      ? []
      : [did ? `Set ${inManifests}` : `Would set ${inManifests}`]),
    ...(mode === "check" ? [] : [did ? `Installed it${andRan}` : `Would install it${andRan}`]),
    ...edits.map(({ hit, files }) =>
      did
        ? `Edited ${list(files)} (note \`${hit.note.id}\`)`
        : `Would edit ${list(files)} (note \`${hit.note.id}\`)`,
    ),
  ].map((line) => `- ${line}`);
}

/** A note, with every place it's about. */
function noteLines({ note, version, findings }: Hit): string[] {
  return [
    `### ${note.title} (\`${note.id}\`, ${version === UNRELEASED ? "not released yet" : version})`,
    "",
    note.todo,
    "",
    ...findings.map(({ file, line, detail }) =>
      `- [ ] \`${file}:${String(line)}\` ${detail ?? ""}`.trimEnd(),
    ),
    "",
  ];
}

/** The app's own patches of quickdraw, which bun leaves out from now on. */
function patchLines({ version, patches }: UpgradeResult): string[] {
  return patches.length === 0
    ? []
    : [
        "### A patch of the app's own no longer applies",
        "",
        `bun binds a patch to one version of a package. With any other one it leaves the patch out, often without a word. When ${version} doesn't have the repair, make it again: \`bun patch <package>\`. Take the old entry and its file out either way, because bun keeps them. Don't only change the version in the entry: bun 1.3 then puts the lines in by their numbers, whatever stands there now.`,
        "",
        ...patches.map(({ file, line, name, resolved, path }) => {
          const entry = resolved === "" ? name : `${name}@${resolved}`;
          return `- [ ] \`${file}:${String(line)}\` \`${entry}\`, with its changes in \`${path}\``;
        }),
        "",
      ];
}

function left(result: UpgradeResult): string[] {
  const { version, left: notes, patches, failures } = result;
  if (notes.length + patches.length + failures.length === 0) {
    return ["Nothing in the app's code is left to do by hand."];
  }
  return [
    "## Left to do by hand",
    "",
    // First, because the app may not work without what they repaired.
    ...patchLines(result),
    ...notes.flatMap(noteLines),
    ...failures.flatMap(({ command }) => [
      `### \`${command}\` failed`,
      "",
      `Run it again once the app works with quickdraw ${version}.`,
      "",
    ]),
  ].slice(0, -1);
}

/** The text of the command's stdout. */
export function reportText(result: UpgradeResult): string {
  const { mode, had, version, folder, nothing } = result;
  if (nothing !== undefined) {
    return `${nothing} Nothing to do.\n`;
  }
  const notes = [
    folder === undefined ? undefined : `packed in ${folder}`,
    mode === "run" ? undefined : `${mode === "check" ? "check" : "dry run"}: nothing written`,
  ].filter((note) => note !== undefined);
  const did = changes(result);
  return [
    `## quickdraw ${had} to ${version}${notes.length === 0 ? "" : ` (${notes.join(", ")})`}`,
    "",
    ...(did.length === 0 ? [] : [...did, ""]),
    ...left(result),
    "",
    `Everything that changed, also what no code can show: ${CHANGELOG}`,
    "",
  ].join("\n");
}
