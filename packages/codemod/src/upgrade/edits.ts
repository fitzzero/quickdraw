// Finds the notes that touch the app, and makes the edits of those that have one.

import { join } from "node:path";
import { findFormatter } from "../format";
import { type OpenApp, openApp } from "./app";
import type { Finding } from "./notes";
import type { DatedNote } from "./plan";

/** A note that touches the app. */
export interface Hit extends DatedNote {
  readonly findings: readonly Finding[];
}

/** A note whose edit the command made, and the files it changed. */
export interface Edit {
  readonly hit: Hit;
  readonly files: readonly string[];
}

/** A command that failed after the new version was installed, so somebody has to run it again. */
export interface Failure {
  readonly command: string;
  readonly output: string;
}

/** The notes of `notes` that touch the app as it is now. */
export function detect(app: OpenApp, notes: readonly DatedNote[]): Hit[] {
  return notes
    .map((dated) => ({ ...dated, findings: dated.note.detect(app) }))
    .filter(({ findings }) => findings.length > 0);
}

/** Makes the edits in memory, one note after another, and lets `keep` have each app that has one. */
function makeEdits(
  app: OpenApp,
  hits: readonly Hit[],
  keep: (app: OpenApp) => string[],
): { app: OpenApp; edits: Edit[] } {
  let current = app;
  const edits: Edit[] = [];
  for (const hit of hits) {
    try {
      // Found again, because the edits before it can have moved the lines.
      hit.note.fix?.(current, hit.note.detect(current));
      const files = keep(current);
      if (files.length > 0) {
        edits.push({ hit, files });
      }
    } catch {
      // The note stays on the list, and what it changed so far was only in memory.
      current = openApp(app.root);
    }
  }
  return { app: current, edits };
}

/** What the edits would be, and the notes that they would leave. Writes nothing. */
export function previewEdits(
  app: OpenApp,
  hits: readonly Hit[],
): { edits: Edit[]; left: readonly Hit[] } {
  const seen = new Set<string>();
  const made = makeEdits(app, hits, (edited) => edited.changed().filter((file) => !seen.has(file)));
  const leaves = new Set(detect(made.app, hits).map(({ note }) => note.id));
  return { edits: made.edits, left: hits.filter(({ note }) => leaves.has(note.id)) };
}

/** Makes the edits and formats them, and finds the notes that are left where they stand now. */
export function applyEdits(
  app: OpenApp,
  hits: readonly Hit[],
): { edits: Edit[]; left: readonly Hit[]; failures: Failure[] } {
  const { edits } = makeEdits(app, hits, (edited) => edited.save());
  if (edits.length === 0) {
    return { edits, left: hits, failures: [] };
  }
  const files = [...new Set(edits.flatMap((edit) => edit.files))];
  const formatter = findFormatter(app.root);
  const formatted = formatter?.format(files.map((file) => join(app.root, file)));
  return {
    edits,
    left: detect(openApp(app.root), hits),
    failures:
      formatter === undefined || formatted === undefined || formatted.ok
        ? []
        : [
            {
              command: `${formatter.name} ${formatted.unformatted.join(" ")}`,
              output: formatted.output,
            },
          ],
  };
}
