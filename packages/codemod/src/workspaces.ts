// The packages of an app: its root and every workspace the root's package.json
// names, wherever they are.

import { existsSync, globSync, readFileSync } from "node:fs";
import { join, posix, sep } from "node:path";

/** A directory's `package.json`, parsed, or `undefined` without one. */
export function manifestOf(dir: string): Record<string, unknown> | undefined {
  const manifest = join(dir, "package.json");
  if (!existsSync(manifest)) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifest, "utf8"));
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(`quickdraw-codemod: ${manifest} is no valid JSON: ${why}`, { cause: error });
  }
  return typeof parsed === "object" && parsed !== null
    ? (parsed as Record<string, unknown>)
    : undefined;
}

/** The workspace patterns of the root `package.json` (`workspaces`, or `workspaces.packages`). */
function workspacePatterns(root: string): string[] {
  const workspaces = manifestOf(root)?.workspaces;
  const patterns =
    typeof workspaces === "object" && workspaces !== null && "packages" in workspaces
      ? workspaces.packages
      : workspaces;
  return Array.isArray(patterns)
    ? patterns.filter((pattern): pattern is string => typeof pattern === "string")
    : [];
}

/**
 * Every package.json of the app, from its root and with forward slashes: the
 * root's own first, then one for each workspace, by their paths. A pattern is a
 * glob (`apps/*`), and one that starts with `!` takes folders out again.
 */
export function manifestFiles(root: string): string[] {
  const files = (pattern: string): string[] =>
    globSync(posix.join(pattern, "package.json"), {
      cwd: root,
      exclude: (path) => path.split(/[\\/]/u).includes("node_modules"),
    }).map((path) => posix.normalize(path.split(sep).join("/")));
  const patterns = workspacePatterns(root);
  const found = new Set(patterns.filter((pattern) => !pattern.startsWith("!")).flatMap(files));
  const taken = patterns.filter((pattern) => pattern.startsWith("!"));
  for (const file of ["package.json", ...taken.flatMap((pattern) => files(pattern.slice(1)))]) {
    found.delete(file);
  }
  return ["package.json", ...[...found].toSorted()];
}
