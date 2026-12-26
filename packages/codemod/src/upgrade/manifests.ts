// The quickdraw entries in the app's package.json files, and the patches that it made of
// quickdraw's packages. Only the text of a range is ever changed, at its place in the
// file, so the order of the keys and the formatting stay as they are.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ts } from "ts-morph";
import { manifestFiles } from "../workspaces";

/** The packages that share the framework's version. */
export const PACKAGES: readonly string[] = ["core", "lint", "skills", "codemod"].map(
  (name) => `@fitzzero/quickdraw-${name}`,
);

/** The fields of a manifest that hold ranges, themselves or in an object inside them. */
const FIELDS: ReadonlySet<string> = new Set([
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "overrides",
  "resolutions",
  "catalog",
  "catalogs",
  // bun also reads a `catalog` and `catalogs` in here
  "workspaces",
]);

/** A quickdraw entry of a manifest: `"@fitzzero/quickdraw-core": "^5.1.6"`. */
export interface Entry {
  readonly name: string;
  readonly range: string;
  /** 1-based. */
  readonly line: number;
  /** Where the range stands in the text, without its quotes. */
  readonly start: number;
  readonly end: number;
}

/** A manifest of the app that has a quickdraw entry. */
export interface Manifest {
  /** Its path from the app's root, with forward slashes. */
  readonly file: string;
  readonly text: string;
  readonly entries: readonly Entry[];
}

/** A patch that the app made of a quickdraw package for itself, with `bun patch`. */
export interface Patch {
  /** The manifest that names it. */
  readonly file: string;
  /** 1-based. */
  readonly line: number;
  readonly name: string;
  /**
   * What bun has to install for the patch to count: a version, or the path of a packed
   * package. Empty for an entry that names none, which bun never applies.
   */
  readonly resolved: string;
  /** The file that has the changes. */
  readonly path: string;
}

/** The quickdraw entries of a manifest, in their order. */
export function entriesOf(file: string, text: string): Entry[] {
  const source = ts.parseJsonText(file, text);
  const entries: Entry[] = [];
  const collect = (object: ts.Expression): void => {
    for (const [name, value] of propertiesOf(object)) {
      if (ts.isStringLiteral(value) && PACKAGES.includes(name)) {
        const start = value.getStart(source) + 1;
        const { line } = source.getLineAndCharacterOfPosition(start);
        entries.push({ name, range: value.text, line: line + 1, start, end: value.getEnd() - 1 });
      }
      collect(value);
    }
  };
  for (const [name, value] of propertiesOf(source.statements[0]?.expression)) {
    if (FIELDS.has(name)) {
      collect(value);
    }
  }
  return entries;
}

/** A manifest's patches of quickdraw packages: `"@fitzzero/quickdraw-core@5.1.5": "patches/core.patch"`. */
export function patchesOf(file: string, text: string): Patch[] {
  const source = ts.parseJsonText(file, text);
  return propertiesOf(source.statements[0]?.expression)
    .filter(([field]) => field === "patchedDependencies")
    .flatMap(([, patches]) => propertiesOf(patches))
    .flatMap(([key, value]) => {
      const name = PACKAGES.find((it) => key === it || key.startsWith(`${it}@`));
      if (name === undefined || !ts.isStringLiteral(value)) {
        return [];
      }
      const { line } = source.getLineAndCharacterOfPosition(value.getStart(source));
      const resolved = key.slice(name.length + 1);
      return [{ file, line: line + 1, name, resolved, path: value.text }];
    });
}

/** The keys and values of an object in a JSON file; nothing for any other value. */
function propertiesOf(node: ts.Expression | undefined): [string, ts.Expression][] {
  return node === undefined || !ts.isObjectLiteralExpression(node)
    ? []
    : node.properties.flatMap((property): [string, ts.Expression][] =>
        ts.isPropertyAssignment(property) && ts.isStringLiteral(property.name)
          ? [[property.name.text, property.initializer]]
          : [],
      );
}

/** The manifests of the app at `root` that have a quickdraw entry. */
export function findManifests(root: string): Manifest[] {
  return manifestFiles(root)
    .map((file) => {
      const text = readFileSync(join(root, file), "utf8");
      return { file, text, entries: entriesOf(file, text) };
    })
    .filter(({ entries }) => entries.length > 0);
}

/** The app's patches of quickdraw packages. `bun patch` writes them to the root's manifest, and bun 1.3 reads a workspace's too. */
export function findPatches(root: string): Patch[] {
  return manifestFiles(root).flatMap((file) =>
    patchesOf(file, readFileSync(join(root, file), "utf8")),
  );
}

/** A manifest's text with the ranges `rangeOf` gives; an entry it gives none for stays. */
export function withRanges(
  { text, entries }: Manifest,
  rangeOf: (entry: Entry) => string | undefined,
): string {
  // From the last to the first, so that the places of those before it stay right.
  return entries.toReversed().reduce((current, entry) => {
    const range = rangeOf(entry);
    return range === undefined
      ? current
      : `${current.slice(0, entry.start)}${JSON.stringify(range).slice(1, -1)}${current.slice(entry.end)}`;
  }, text);
}

/** Whether an entry only points at another one: a catalog's, or a workspace of the app. */
export function pointsElsewhere({ range }: Entry): boolean {
  return /^(?:catalog|workspace):/u.test(range);
}

/**
 * `range` moved to `version` in its own form: `^`, `~` or an exact version.
 * `undefined` for any other form (`>=5.1.0`, `5.x`, `latest`), which stays as the
 * app wrote it.
 */
export function movedRange(range: string, version: string): string | undefined {
  const form = /^(?:([~^])\d+(?:\.\d+){0,2}|=?\d+\.\d+\.\d+)(?:-[0-9a-z.-]+)?$/iu.exec(range);
  return form === null ? undefined : `${form[1] ?? ""}${version}`;
}
