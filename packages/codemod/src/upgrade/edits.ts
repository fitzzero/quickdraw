// Finds the notes that touch the app, and makes the edits of those that have one.

import { join } from "node:path";
import { findFormatter } from "../format";
import { listText } from "../text";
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

function whyOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Each place once: a note can come to it in two ways, through two services that share a method, say. */
function eachOnce(findings: readonly Finding[]): Finding[] {
  const places = findings.map((it) => [`${it.file}:${String(it.line)} ${it.detail ?? ""}`, it]);
  return [...new Map(places as [string, Finding][]).values()];
}

/**
 * `hits` with one guess for a call that several notes ask about, the first one's. Whether it
 * makes quickdraw's server is one question, so it names the other notes instead.
 */
export function guessedOnce(hits: readonly Hit[]): Hit[] {
  const placeOf = ({ file, line }: Finding): string => `${file}:${String(line)}`;
  const guesses = new Map<string, string[]>();
  for (const { note, findings } of hits) {
    for (const place of new Set(findings.filter((it) => it.isGuess === true).map(placeOf))) {
      guesses.set(place, [...(guesses.get(place) ?? []), note.id]);
    }
  }
  return hits
    .map((hit) => ({
      ...hit,
      findings: hit.findings.flatMap((it) => {
        const [first, ...others] = it.isGuess === true ? (guesses.get(placeOf(it)) ?? []) : [];
        if (first === undefined || (first === hit.note.id && others.length === 0)) {
          return [it];
        }
        const more = listText(others.map((id) => `\`${id}\``));
        const detail = `${it.detail ?? ""}; if it makes quickdraw's server, ${more} can be about it too`;
        return first === hit.note.id ? [{ ...it, detail }] : [];
      }),
    }))
    .filter(({ findings }) => findings.length > 0);
}

/** The notes of `notes` that touch the app as it is now, each with every guess (`guessedOnce`). */
export function detect(app: OpenApp, notes: readonly DatedNote[]): Hit[] {
  return notes
    .map(({ note, version }) => {
      try {
        return { note, version, findings: eachOnce(note.detect(app)) };
      } catch (error) {
        return refuse(`the note "${note.id}" could not look at the app: ${whyOf(error)}`);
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

/** Hears why an edit wasn't made. */
type Tell = (what: string) => void;

/** Makes the edits in memory, one note after another. With `save` each one is written too. */
function makeEdits(app: OpenApp, hits: readonly Hit[], save: boolean, tell: Tell): Edit[] {
  const edits: Edit[] = [];
  for (const hit of hits) {
    const before = app.unsaved();
    try {
      // Found again, because the edits before it can have moved the lines.
      hit.note.fix?.(app, hit.note.detect(app));
    } catch (error) {
      // Then the note stays on the list, and nothing of a half-made edit in the code.
      app.restore(before);
      tell(`the edit of the note "${hit.note.id}" failed, so do it by hand: ${whyOf(error)}`);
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
  tell: Tell,
): { edits: Edit[]; left: readonly Hit[] } {
  const edits = makeEdits(app, hits, false, tell);
  const leaves = new Set(remaining(app, hits).map(({ note }) => note.id));
  // With the lines the places have now, before any edit.
  return { edits, left: guessedOnce(hits.filter(({ note }) => leaves.has(note.id))) };
}

/** Makes the edits and formats them, and finds the notes that are left where they stand now. */
export function applyEdits(
  app: OpenApp,
  hits: readonly Hit[],
  tell: Tell,
): { edits: Edit[]; left: readonly Hit[]; failures: Failure[] } {
  const edits = makeEdits(app, hits, true, tell);
  if (edits.length === 0) {
    return { edits, left: guessedOnce(hits), failures: [] };
  }
  const files = [...new Set(edits.flatMap((edit) => edit.files))];
  const formatter = findFormatter(app.root);
  const formatted = formatter?.format(files.map((file) => join(app.root, file)));
  return {
    edits,
    left: guessedOnce(remaining(openApp(app.root), hits)),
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
