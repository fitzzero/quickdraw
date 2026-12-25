// This package's version. It's read from package.json, which a release writes
// before it builds. This file is one folder below it, and so is dist/cli.js.

import { readFileSync } from "node:fs";

export function ownVersion(): string {
  const manifest = readFileSync(new URL("../package.json", import.meta.url), "utf8");
  return (JSON.parse(manifest) as { version: string }).version;
}
