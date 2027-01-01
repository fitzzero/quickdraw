// How much does a page download of the client? Run it after `bun run build`:
//
//   node packages/core/scripts/page-size.mjs
//
// It bundles sixteen small pages with esbuild, as an app would: ten of one app, two of another, one of a third and two of a fourth, each with other
// functions of `./client/core`, and the React client. It adds up what each page loads before it runs, compressed with gzip, and fails
// when one is over its limit. Then it adds all contracts of the README's app to a page, which have every kit: once as
// `forPages` cuts them, and once in an app that does nothing about them, without zod. A limit is a little above what the page needs today: whoever goes over it looks at what came
// along, and raises the limit when the page is worth it.

import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { forPages } from "@fitzzero/quickdraw-core/bundler";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Real files, since the plugin reads what a page imports. Inside the package, which finds itself by its name. */
const pagesDir = join(packageDir, "node_modules/.cache/page-size");

/**
 * What a page uses, and the most bytes that it may load. Leave some 30 bytes free: the package's version is in the
 * client, and another one alone moves a page by a dozen, so a release could break the check.
 */
const PAGES = {
  row: [["holdEntity"], 37_500],
  people: [["holdEntities"], 37_600],
  list: [["holdCollection", "callData"], 40_000],
  feed: [["holdStream", "callData"], 38_100],
  writes: [["holdCollection", "mutationOf"], 44_500],
  form: [["holdEntity", "editsOf"], 50_500],
  asks: [["holdQuery"], 41_500],
  room: [["holdJoin", "channelOf", "onEvent", "holdPresence"], 40_000],
  host: [["defineHost", "hostOf", "onHostChange", "createPeerLink"], 46_500],
  door: [["signInUrl", "authProviders", "signOut"], 36_000],
};
/** The pages of another app: a page's bytes also depend on what the app's other pages share with it. */
const OFFICE = {
  finds: [["holdSearch"], 40_500],
  admin: [["holdAdminServices", "adminScreenOf"], 40_500],
};
/** The one page of a third app. */
const HOME = { gate: [["whoIsHere", "waysToSignIn", "signInUrl"], 36_000] };
/** The pages of a fourth app: one has the switch for notifications, and the others only the app's service worker. */
const BELL = { bell: [["pushOf"], 38_500], shell: [["registerServiceWorker"], 35_000] };
const REACT = [["createQuickdrawClient", "QuickdrawProvider"], 50_000];
/** The contracts of the README's app, and the most bytes that all of them may add to a page with a client. */
const CONTRACTS = "test/readme/packages/shared/src";
const CUT = 2_600;
const WHOLE = 3_800;
/** Words that only stand in the code of some functions, and the pages that use those: no other page may load it. */
const ONLY = {
  patchEntity: ["writes", "form"],
  "Not a number": ["form"],
  RTCPeerConnection: ["host"],
  "holdQuery:": ["asks"],
  "holdSearch:": ["finds"],
  "which an admin screen reads": ["admin"],
  "whoIsHere:": ["gate"],
  "Notifications not switched on": ["bell"],
  applicationServerKey: ["bell", "shell"],
};

const gzipped = (contents) => gzipSync(contents, { level: 9 }).length;

/** What all contracts of the README's app add to a page: cut, or whole and without zod, which is the app's own. */
async function contracts(isCut) {
  const bundle = async (name, text) => {
    const file = join(pagesDir, `${name}.js`);
    writeFileSync(file, text);
    const { outputFiles } = await build({
      absWorkingDir: packageDir,
      entryPoints: [file],
      bundle: true,
      minify: true,
      format: "esm",
      target: "es2022",
      write: false,
      logLevel: "error",
      external: isCut ? [] : ["zod"],
      // Without it, esbuild would go by the app's tsconfig.json, which leads to our sources
      tsconfigRaw: {},
      plugins: [forPages.esbuild(isCut ? { contracts: CONTRACTS } : {})],
    });
    return outputFiles[0];
  };
  const files = ["contracts", "kits"].flatMap((folder) =>
    readdirSync(join(packageDir, CONTRACTS, folder)).map((file) =>
      JSON.stringify(join(packageDir, CONTRACTS, folder, file)),
    ),
  );
  const client = `import { createQuickdrawConnection } from "@fitzzero/quickdraw-core/client/core";\nconsole.log(createQuickdrawConnection);\n`;
  const all = files.map((file, n) => `import * as all${n} from ${file};\nconsole.log(all${n});\n`);
  const [without, page] = [
    await bundle("client", client),
    await bundle("all", client + all.join("")),
  ];
  return { bytes: gzipped(page.contents) - gzipped(without.contents), text: page.text };
}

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
      bytes: loaded.reduce((sum, { contents }) => sum + gzipped(contents), 0),
      text: loaded.map(({ text }) => text).join("\n"),
    };
  });
}

rmSync(pagesDir, { recursive: true, force: true });
mkdirSync(pagesDir, { recursive: true });
const made = [
  ...(await load(PAGES, "client/core")),
  ...(await load(OFFICE, "client/core")),
  ...(await load(HOME, "client/core")),
  ...(await load(BELL, "client/core")),
  ...(await load({ react: REACT }, "client")),
];
const problems = [];
for (const { name, bytes, text } of made) {
  const [, limit] = name === "react" ? REACT : { ...PAGES, ...OFFICE, ...HOME, ...BELL }[name];
  console.log(`${name.padEnd(8)}${String(bytes).padStart(8)} bytes of ${limit}`);
  if (bytes > limit) {
    problems.push(`${name} is ${bytes - limit} bytes over its limit`);
  }
  for (const [word, pages] of name === "react" ? [] : Object.entries(ONLY)) {
    if (text.includes(word) !== pages.includes(name)) {
      problems.push(
        `${name} ${pages.includes(name) ? "has no" : "has"} "${word}", which only ${pages.join(" and ")} uses`,
      );
    }
  }
}
const [cut, whole] = [await contracts(true), await contracts(false)];
for (const [name, { bytes }, limit] of [
  ["cut", cut, CUT],
  ["whole", whole, WHOLE],
]) {
  console.log(`${name.padEnd(8)}${String(bytes).padStart(8)} bytes of ${limit}, for all contracts`);
  if (bytes > limit) {
    problems.push(`the contracts are ${bytes - limit} bytes over their limit (${name})`);
  }
}
// Words of a description, of a kit's own one, of a schema and of a kit's schemas
for (const word of ["Tasks on a project", "Lists the rows", "ZodObject", "$schema"]) {
  if (cut.text.includes(word)) {
    problems.push(`a page has "${word}" of a contract that was cut`);
  }
}
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
}
