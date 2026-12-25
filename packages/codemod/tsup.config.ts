import { readFile, writeFile } from "node:fs/promises";
import { defineConfig } from "tsup";
import { noteVersions } from "./src/upgrade/versions";

// The package ships one command, `quickdraw-codemod` (`bin/cli.mjs` loads
// `dist/cli.js`), and no library entry. ts-morph, the only dependency, stays
// external.
export default defineConfig({
  entry: { cli: "src/cli.ts" },
  format: ["esm"],
  platform: "node",
  target: "node24",
  sourcemap: true,
  clean: true,
  // The version each upgrade note came with. Only the changelog knows it, and the
  // published package has none (src/upgrade/versions.ts reads this file).
  onSuccess: async () => {
    const changelog = await readFile(new URL("../../CHANGELOG.md", import.meta.url), "utf8");
    const versions = JSON.stringify(noteVersions(changelog), null, 2);
    await writeFile(new URL("dist/note-versions.json", import.meta.url), `${versions}\n`);
  },
});
