// What an upgrade moves the app to: a version npm has, or the packed packages in
// a folder, which is how an app tries a version that isn't released yet.

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { call } from "../call";
import { PACKAGES } from "./manifests";
import { compareVersions, isVersion } from "./versions";

/** The packages an upgrade moves an app to. */
export interface Target {
  readonly version: string;
  /** Where they come from, when not from npm. */
  readonly folder?: string;
  /** What a manifest asks for to get exactly this one of `name`. */
  exactly(name: string): string;
  /** Whether bun resolved `name` to this one. */
  is(name: string, resolved: string): boolean;
  /** Puts the packages where `exactly` says they are. */
  provide(): void;
}

/** The version that npm has for `to`, a version or a dist-tag, asked from the app's folder. */
export function published(root: string, to: string): Target {
  // From there, because the app's .npmrc can name another registry.
  const asked = call("npm", ["view", `${PACKAGES[0] ?? ""}@${to}`, "version"], root);
  const version = asked.stdout.trim();
  if (asked.status !== 0 || !isVersion(version)) {
    throw new Error(
      `quickdraw-codemod: npm names no version for ${PACKAGES[0] ?? ""}@${to}.\n${asked.output}`,
    );
  }
  return {
    version,
    exactly: () => version,
    is: (_, resolved) => resolved === version,
    provide: () => undefined,
  };
}

/** The packed packages in `folder`, one tarball for each of `names`, named as `npm pack` does. */
export function packed(folder: string, names: readonly string[]): Target {
  const from = resolve(folder);
  const files = existsSync(from) ? readdirSync(from) : [];
  const tarballs = new Map<string, { file: string; version: string }>();
  for (const name of names) {
    const prefix = `${name.slice(1).replace("/", "-")}-`;
    const found = files.flatMap((file) => {
      const version = file.slice(prefix.length, -".tgz".length);
      return file === `${prefix}${version}.tgz` && isVersion(version) ? [{ file, version }] : [];
    });
    const [tarball] = found;
    if (tarball === undefined || found.length > 1) {
      throw new Error(
        `quickdraw-codemod: the app needs ${name}, and ${from} has ${String(found.length)} tarballs of it`,
      );
    }
    tarballs.set(name, tarball);
  }
  const versions = [...tarballs.values()].map(({ version }) => version).toSorted(compareVersions);
  const [version = ""] = versions;
  if (version !== versions.at(-1)) {
    throw new Error(
      `quickdraw-codemod: the tarballs in ${from} are of several versions (${[...new Set(versions)].join(", ")})`,
    );
  }
  // bun keeps what it unpacked from a path, also when another tarball is there
  // since. So they are installed from a folder that is named by what is in them.
  const hash = createHash("sha256");
  for (const { file } of tarballs.values()) {
    hash.update(readFileSync(join(from, file)));
  }
  const copies = join(from, `upgrade-${hash.digest("hex").slice(0, 12)}`);
  const pathOf = (name: string): string => join(copies, tarballs.get(name)?.file ?? "");
  return {
    version,
    folder: from,
    exactly: (name) => `file:${pathOf(name)}`,
    is: (name, resolved) => resolved.endsWith(pathOf(name)),
    provide: () => {
      mkdirSync(copies, { recursive: true });
      for (const { file } of tarballs.values()) {
        copyFileSync(join(from, file), join(copies, file));
      }
    },
  };
}
