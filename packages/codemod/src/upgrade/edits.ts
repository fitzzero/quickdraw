// Finds the notes that touch the app, and makes the edits of those that have one.

import { join } from "node:path";
import { findFormatter } from "../format";
import { type OpenApp, openApp } from "./app";
import type { Finding } from "./notes";
import { type DatedNote, refuse } from "./plan";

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
    .map(({ note, version }) => {
      try {
        return { note, version, findings: note.detect(app) };
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        return refuse(`the note "${note.id}" could not look at the app: ${why}`);
      }
    })
    .filter(({ findings }) => findings.length > 0);
}

/** The hits that are still there. One whose note can't look at the app any more stays as it was. */
function remaining(app: OpenApp, hits: readonly Hit[]): Hit[] {
  return hits.flatMap((hit) => {
    try {
      return detect(app, [hit]);
    } catch {
      return [hit];
    }
  });
}

/** Makes the edits in memory, one note after another. With `save` each one is written too. */
function makeEdits(app: OpenApp, hits: readonly Hit[], save: boolean): Edit[] {
  const edits: Edit[] = [];
  for (const hit of hits) {
    const before = app.unsaved();
    try {
      // Found again, because the edits before it can have moved the lines.
      hit.note.fix?.(app, hit.note.detect(app));
    } catch {
      // Then the note stays on the list, and nothing of a half-made edit in the code.
      app.restore(before);
    }
    const files = [...app.unsaved()]
      .filter(([file, text]) => before.get(file) !== text)
      .map(([file]) => file);
    if (files.length > 0) {
      edits.push({ hit, files });
    }
    if (save) {
      app.save();
    }
  }
  return edits;
}

/** What the edits would be, and the notes that they would leave. Writes nothing. */
export function previewEdits(
  app: OpenApp,
  hits: readonly Hit[],
): { edits: Edit[]; left: readonly Hit[] } {
  const edits = makeEdits(app, hits, false);
  const leaves = new Set(remaining(app, hits).map(({ note }) => note.id));
  // With the lines the places have now, before any edit.
  return { edits, left: hits.filter(({ note }) => leaves.has(note.id)) };
}

/** Makes the edits and formats them, and finds the notes that are left where they stand now. */
export function applyEdits(
  app: OpenApp,
  hits: readonly Hit[],
): { edits: Edit[]; left: readonly Hit[]; failures: Failure[] } {
  const edits = makeEdits(app, hits, true);
  if (edits.length === 0) {
    return { edits, left: hits, failures: [] };
  }
  const files = [...new Set(edits.flatMap((edit) => edit.files))];
  const formatter = findFormatter(app.root);
  const formatted = formatter?.format(files.map((file) => join(app.root, file)));
  return {
    edits,
    left: remaining(openApp(app.root), hits),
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
