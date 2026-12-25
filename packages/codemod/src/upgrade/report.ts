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

function left({ version, left: notes, failures, known }: UpgradeResult): string[] {
  if (notes.length === 0 && failures.length === 0) {
    return [
      known
        ? "Nothing in the app's code is left to do by hand."
        : "This version of the command has no upgrade notes, so only the changelog says what is left to do.",
    ];
  }
  return [
    "## Left to do by hand",
    "",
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
