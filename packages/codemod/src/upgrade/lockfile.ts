// The quickdraw versions an app has, read from its bun.lock: what `bun install`
// installs, whatever the ranges in the manifests allow.

import { ts } from "ts-morph";
import { isVersion } from "./versions";

export const LOCKFILE = "bun.lock";

/** A quickdraw package as one workspace of the app gets it. */
export interface Installed {
  /** The workspace's folder from the app's root, "" for the root itself. */
  readonly workspace: string;
  readonly name: string;
  /** What bun installs: a version, or the path or address of something else. */
  readonly resolved: string;
  /** Its version; `undefined` when it is no release and no packed package. */
  readonly version: string | undefined;
}

interface Lockfile {
  readonly workspaces?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly packages?: Readonly<Record<string, readonly unknown[]>>;
}

const FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

/** The version of what bun resolved a package to: itself, or that in a tarball's name. */
function versionOf(resolved: string): string | undefined {
  const version = /-(\d+\.\d+\.\d+[^/]*)\.tgz$/u.exec(resolved)?.[1] ?? resolved;
  return isVersion(version) ? version : undefined;
}

/** Each of `names` that a workspace asks for, with what the lockfile `text` gives it. */
export function installedPackages(text: string, names: readonly string[]): Installed[] {
  // JSON with trailing commas, as TypeScript reads a tsconfig.json
  const { config } = ts.parseConfigFileTextToJson("bun.lock", text) as { config?: Lockfile };
  const packages = config?.packages ?? {};
  return Object.entries(config?.workspaces ?? {}).flatMap(([workspace, manifest]) => {
    const asked = new Set(FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})));
    return names
      .filter((name) => asked.has(name))
      .flatMap((name) => {
        // A workspace that gets another version than the others has a key of its own.
        const own = workspace === "" ? undefined : packages[`${String(manifest.name)}/${name}`];
        const found = own ?? packages[name];
        if (typeof found?.[0] !== "string") {
          return [];
        }
        const resolved = found[0].slice(name.length + 1);
        return [{ workspace, name, resolved, version: versionOf(resolved) }];
      });
  });
}
