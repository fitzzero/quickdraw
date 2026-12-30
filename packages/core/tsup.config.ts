import { readFileSync, writeFileSync } from "node:fs";
import { defineConfig } from "tsup";

// One entry per export in package.json. `splitting` puts code that several
// entries import into shared chunks, so each export does not carry its own
// copy. Every dependency and peer dependency in package.json stays external.
// esbuild keeps an entry point's directives, so the `"use client"` that opens
// `src/client/index.ts` also opens `dist/client/index.js`; `tsup`'s rollup
// `treeshake` pass would strip it, so it stays off. The directive of any other
// module is dropped when it is bundled, which is why `./utils` and
// `./client/core` (no directive) may share chunks with `./client`, and
// `./testing/client` and `./testing/mock` (test helpers, no directive) too:
// the mock's provider fills the very context `./client`'s hooks read, so
// they must share it.
// `scripts/dist-smoke.mjs` checks the built output.
/** The exports of package.json. */
const named = {
  index: "src/index.ts",
  "server/index": "src/server/index.ts",
  "server/auth/index": "src/server/auth/index.ts",
  "server/express/index": "src/server/express/index.ts",
  "server/mcp/index": "src/server/mcp/index.ts",
  "server/otel": "src/server/observability/otel.ts",
  "client/index": "src/client/index.ts",
  // React-free: nothing it reaches imports React or TanStack Query, and
  // splitting puts the modules that do in chunks it never imports
  // (dist-smoke checks its code and declarations).
  "client/core": "src/client/core.ts",
  "utils/index": "src/utils/index.ts",
  // For an app's build, in Node.
  "bundler/index": "src/bundler/index.ts",
  parser: "src/protocol/parser.ts",
  "prisma/index": "src/prisma/index.ts",
  "testing/index": "src/testing/index.ts",
  "testing/prisma": "src/testing/prisma.ts",
  "testing/client": "src/testing/client.tsx",
  "testing/mock": "src/testing/mock.ts",
};

/**
 * Entries whose declarations nobody has to make: the root's file for a page has those of `index`, `./page` takes its own
 * from there too (`PAGE_TYPES`), and nobody can import the bins (`bin` in package.json).
 */
const untyped = {
  "index.browser": "src/index.browser.ts",
  page: "src/page.ts",
  "cli/quickdraw-docs": "src/cli/quickdraw-docs.ts",
  "cli/quickdraw-stats": "src/cli/quickdraw-stats.ts",
};

/**
 * The files that `./client/core` takes its functions from, each as an entry of its own: a bundler can only split an app
 * between files. They're read from there, so a new function has its file without anybody thinking of it.
 */
const parts = [
  ...readFileSync("src/client/core.ts", "utf8").matchAll(/ from "\.\/(?<name>.+)";/gu),
].map(({ groups }) => `client/${groups?.name}`);

/** Only `forPages` writes an import of `./page`, and into JavaScript. These are for whoever looks at the package. */
const PAGE_TYPES = `export { admin, crud, defineContract, listOf, mutation, nullable, query, search, sharing, via } from "./index.js";
export declare const notHere: unknown;
export declare const refuse: unknown;
`;

export default defineConfig({
  entry: {
    ...Object.fromEntries(parts.map((name) => [name, `src/${name}.ts`])),
    ...named,
    ...untyped,
  },
  format: ["esm"],
  // Only what an app can import: each entry more takes memory, and a pod builds with a heap of 2.2 GB.
  dts: { entry: named },
  sourcemap: true,
  clean: true,
  splitting: true,
  onSuccess: async () => {
    writeFileSync("dist/page.d.ts", PAGE_TYPES);
  },
});
