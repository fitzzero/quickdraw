import { build } from "esbuild";
import { forPages } from "@fitzzero/quickdraw-core/bundler";
import { factsOf } from "@fitzzero/quickdraw-core/testing";
import { writeFileSync } from "node:fs";
import assert from "node:assert";
const common = { absWorkingDir: import.meta.dirname, bundle: true, format: "esm", entryPoints: ["src/a.ts"] };
await build({ ...common, outfile: "out/cut.mjs", platform: "browser", plugins: [forPages.esbuild({ contracts: "src" })] });
await build({ ...common, outfile: "out/whole.mjs", platform: "node", external: ["@fitzzero/*", "zod"] });
await build({ ...common, outfile: "out/browser.mjs", platform: "browser" });
const [c, w, b] = await Promise.all(["cut", "whole", "browser"].map((n) => import(`./out/${n}.mjs`).catch(e => { console.log(n, e.message); return {}; })));
for (const k of ["viaShape", "normal", "generic"]) for (const [n, m] of [["cut", c], ["browser", b]]) {
  if (!w[k]) { console.log("no whole", k); continue; }
  try { assert.deepEqual(factsOf(m[k]), factsOf(w[k])); console.log("same", k, n); }
  catch (e) { console.log("DIFF", k, n, e.message.slice(0, 700)); }
}
