// How much does a page download of the client? Run it after `bun run build`:
//
//   node packages/core/scripts/page-size.mjs
//
// It bundles nine small pages with esbuild, as an app would: eight of one app, each with other functions of
// `./client/core`, and the React client. It adds up what each page loads before it runs, compressed with gzip, and fails
// when one is over its limit. A limit is a little above what the page needs today: whoever goes over it looks at what came
// along, and raises the limit when the page is worth it.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { forPages } from "@fitzzero/quickdraw-core/bundler";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Real files, since the plugin reads what a page imports. Inside the package, which finds itself by its name. */
const pagesDir = join(packageDir, "node_modules/.cache/page-size");

/** What a page uses, and the most bytes that it may load. */
const PAGES = {
  row: [["holdEntity"], 37_000],
  list: [["holdCollection", "callData"], 39_500],
  feed: [["holdStream", "callData"], 38_000],
  writes: [["holdCollection", "mutationOf"], 43_500],
  asks: [["holdQuery"], 41_000],
  room: [["holdJoin", "channelOf", "onEvent", "holdPresence"], 39_500],
  host: [["defineHost", "hostOf", "onHostChange", "createPeerLink"], 46_000],
  door: [["signInUrl", "authProviders", "signOut"], 36_000],
};
const REACT = [["createQuickdrawClient", "QuickdrawProvider"], 56_000];
/** Words that only stand in the code of one function: no other page may load it. */
const ONLY = { patchEntity: "writes", RTCPeerConnection: "host", "holdQuery:": "asks" };

/** What each of `pages` loads: its bytes with gzip, and its text. */
async function load(pages, entry) {
  const entryPoints = Object.entries(pages).map(([name, [uses]]) => {
    const file = join(pagesDir, `${name}.js`);
    const always = entry === "client/core" ? ["createQuickdrawConnection", "liveStoreOf"] : [];
    const names = [...always, ...uses].join(", ");
    writeFileSync(
      file,
      `import { ${names} } from "@fitzzero/quickdraw-core/${entry}";\nconsole.log(${names});\n`,
    );
    return file;
  });
  const { metafile, outputFiles } = await build({
    absWorkingDir: packageDir,
    entryPoints,
    outdir: join(pagesDir, "out"),
    bundle: true,
    splitting: true,
    minify: true,
    format: "esm",
    target: "es2022",
    write: false,
    metafile: true,
    logLevel: "error",
    external: ["react", "react-dom", "@tanstack/react-query"],
    plugins: [forPages.esbuild()],
  });
  const files = new Map(outputFiles.map((file) => [relative(packageDir, file.path), file]));
  return Object.keys(pages).map((name) => {
    const seen = new Set([relative(packageDir, join(pagesDir, "out", `${name}.js`))]);
    for (const file of seen) {
      for (const { path, kind, external } of metafile.outputs[file].imports) {
        // What a page imports later (`import()`) isn't what it waits for
        if (kind === "import-statement" && external !== true) {
          seen.add(path);
        }
      }
    }
    const loaded = [...seen].map((file) => files.get(file));
    return {
      name,
      bytes: loaded.reduce((sum, { contents }) => sum + gzipSync(contents, { level: 9 }).length, 0),
      text: loaded.map(({ text }) => text).join("\n"),
    };
  });
}

rmSync(pagesDir, { recursive: true, force: true });
mkdirSync(pagesDir, { recursive: true });
const made = [...(await load(PAGES, "client/core")), ...(await load({ react: REACT }, "client"))];
const problems = [];
for (const { name, bytes, text } of made) {
  const [, limit] = name === "react" ? REACT : PAGES[name];
  console.log(`${name.padEnd(8)}${String(bytes).padStart(8)} bytes of ${limit}`);
  if (bytes > limit) {
    problems.push(`${name} is ${bytes - limit} bytes over its limit`);
  }
  for (const [word, page] of name === "react" ? [] : Object.entries(ONLY)) {
    if (text.includes(word) !== (page === name)) {
      problems.push(
        `${name} ${page === name ? "has no" : "has"} "${word}", which only ${page} uses`,
      );
    }
  }
}
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
}
