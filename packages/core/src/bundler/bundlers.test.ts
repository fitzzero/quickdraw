// `forPages` with contracts, in real builds of esbuild and Vite: what a page downloads of an app's contracts, and what the
// build says. `cut.test.ts` has the cut by itself; `scripts/page-size.mjs` measures it with the built package.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild, type Plugin as EsbuildPlugin } from "esbuild";
import { build as vite, createLogger, createServer, type Plugin, type Rolldown } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forPages } from "./index";

const CORE = "@fitzzero/quickdraw-core";
const local = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
/** Our sources in the place of the built package, as a page gets it. */
const ALIAS = { [`${CORE}/page`]: local("../page.ts"), [CORE]: local("../index.browser.ts") };

const APP: Readonly<Record<string, string>> = {
  "src/contracts/schemas.ts": `import { z } from "zod";
export const row = z.object({ id: z.string(), title: z.string().min(1, "words of a schema") });
export type Row = z.infer<typeof row>;`,
  "src/contracts/index.ts": `import { crud, defineContract, query } from "${CORE}";
import { z } from "zod";
import { row, type Row } from "./schemas";
const PREFIX = "party:";
export const partyRoom = (id: string): string => PREFIX + id;
export function parseLevel(text: string): number { return Number(text) || 0; }
export const task = defineContract("taskService", {
  describe: "Words of a description.",
  entity: row,
  methods: {
    ...crud.contract({ entity: row, get: { describe: "Words of a kit's description." } }),
    count: query({ input: z.object({ id: z.string() }), output: z.number(), describe: "Counts." }),
  },
  channels: { move: { payload: row, requires: { room: (move) => partyRoom(move.id) }, serve: "host" } },
});
export const other = defineContract("otherService", { entity: row, methods: {} });
export const titleOf = (value: Row): string => value.title;`,
  "src/contracts/types.ts": `export interface Later { readonly zod: "no import" }\nexport const LATER = "later";`,
  "src/contracts/board.tsx": `export const Board = "a component";`,
  "src/page.ts": `import { task } from "./contracts";\nconsole.log(task);`,
  "src/room.ts": `import { parseLevel, partyRoom } from "./contracts";\nconsole.log(parseLevel, partyRoom);`,
  "src/elsewhere.ts": `import { defineContract } from "${CORE}";
import { z } from "zod";
console.log(defineContract("elsewhereService", { entity: z.object({ id: z.string() }) }));`,
  "src/comment.ts": `import { QuickdrawError } from "${CORE}";
// Whoever calls defineContract() does it in src/contracts
console.log(QuickdrawError);`,
  "all/contracts.ts": `import * as qd from "${CORE}";\nexport const task = qd.defineContract("allService", {});`,
  "all/page.ts": `import { task } from "./contracts";\nconsole.log(task);`,
  "none/helpers.ts": `// defineContract() is somewhere else\nexport const helper = 1;`,
};

let root = "";

interface Built {
  readonly text: string;
  readonly warnings: readonly string[];
}

/** One page of the app, through each bundler; `contracts` is what `forPages` gets. */
const BUNDLERS: Readonly<Record<string, (page: string, contracts: string) => Promise<Built>>> = {
  async esbuild(page, contracts) {
    // What we write out of esbuild's interface is what esbuild takes
    const plugin: EsbuildPlugin = forPages.esbuild({ contracts });
    const { outputFiles, warnings } = await esbuild({
      absWorkingDir: root,
      entryPoints: [page],
      bundle: true,
      format: "esm",
      // tsup says so by itself, also for a page
      platform: "node",
      write: false,
      logLevel: "silent",
      alias: ALIAS,
      plugins: [plugin],
    });
    return { text: outputFiles[0]?.text ?? "", warnings: warnings.map(({ text }) => text) };
  },
  async vite(page, contracts) {
    const plugin: Plugin = forPages.vite({ contracts });
    const warnings: string[] = [];
    const logger = { ...createLogger("silent"), warn: (text: string) => void warnings.push(text) };
    const made = (await vite({
      root,
      configFile: false,
      logLevel: "silent",
      customLogger: logger,
      resolve: { alias: ALIAS },
      plugins: [plugin],
      build: { write: false, minify: false, rolldownOptions: { input: join(root, page) } },
    })) as Rolldown.RolldownOutput;
    const text = made.output.map((one) => (one.type === "chunk" ? one.code : "")).join("\n");
    return { text, warnings };
  },
};

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "contracts-")));
  for (const [file, text] of Object.entries({ ...APP, "package.json": `{"type":"module"}` })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  mkdirSync(join(root, "node_modules"));
  symlinkSync(local("../../node_modules/zod"), join(root, "node_modules/zod"));
  symlinkSync(join(root, "src/contracts"), join(root, "linked"));
});
afterAll(() => {
  rmSync(root, { recursive: true });
});

describe.each(Object.keys(BUNDLERS))("forPages with contracts, in %s", (name) => {
  const build = async (page: string, contracts = "src/contracts"): Promise<Built> =>
    await (BUNDLERS[name] as (typeof BUNDLERS)[string])(page, contracts);

  it("sends a page no schema and no description", async () => {
    const { text, warnings } = await build("src/page.ts");
    expect(text).toContain("taskService");
    expect(text).toContain(`partyRoom(move.id)`);
    expect(text).not.toMatch(/ords of a (?:schema|description|kit)/u);
    expect(text).not.toContain("ZodObject");
    expect(warnings).toEqual([]);
  });

  it("leaves out a contract that no page uses", async () => {
    expect((await build("src/page.ts")).text).not.toContain("otherService");
  });

  it("keeps what else a module has, and nothing of its contracts for that", async () => {
    const { text } = await build("src/room.ts");
    expect(text).toContain(`"party:"`);
    expect(text).toContain("Number(text) || 0");
    expect(text).not.toContain("Service");
    expect(text).not.toContain("not sent to the browser");
  });

  it("takes a file for the folder, and a link to it", async () => {
    expect((await build("src/page.ts", "src/contracts/index.ts")).text).not.toContain(
      "Words of a description",
    );
    expect((await build("src/page.ts", "linked")).text).not.toContain("Words of a description");
  });

  it("says when there's no contract", async () => {
    await expect(build("src/page.ts", "none")).rejects.toThrow(
      `forPages: there is no contract in "none"`,
    );
    await expect(build("src/page.ts", "src/contract")).rejects.toThrow(
      `forPages: there is no contract in "src/contract"`,
    );
  });

  it("names one outside the folder", async () => {
    const { text, warnings } = await build("src/elsewhere.ts");
    expect(text).toContain("ZodObject");
    expect(warnings).toEqual([
      expect.stringMatching(/elsewhere\.ts makes a contract outside of the folder.*all of it/su),
    ]);
    expect((await build("src/comment.ts")).warnings).toEqual([]);
  });

  it("names a file that takes all of quickdraw-core under one name", async () => {
    const { text, warnings } = await build("all/page.ts", "all");
    expect(text).toContain("allService");
    expect(warnings).toEqual([expect.stringContaining("under one name (import * as)")]);
  });
});

it("esbuild's source map still finds a line of a contract", async () => {
  const { outputFiles } = await esbuild({
    absWorkingDir: root,
    entryPoints: ["src/page.ts"],
    outdir: "out",
    bundle: true,
    format: "esm",
    write: false,
    sourcemap: "external",
    alias: ALIAS,
    plugins: [forPages.esbuild({ contracts: "src/contracts" })],
  });
  const map = outputFiles.find(({ path }) => path.endsWith(".map"))?.text ?? "{}";
  const { sources, sourcesContent } = JSON.parse(map) as {
    readonly sources: readonly string[];
    readonly sourcesContent: readonly string[];
  };
  const at = sources.indexOf("../src/contracts/index.ts");
  expect(sources).toContain("../src/contracts/index.ts");
  expect(sourcesContent[at]).toBe(APP["src/contracts/index.ts"]);
});

it("Vite's server, and a test in Vitest, keep the whole contract", async () => {
  const load = async (ssr: boolean, plugins: Plugin[] = []): Promise<string> => {
    const server = await createServer({
      root,
      configFile: false,
      logLevel: "silent",
      resolve: { alias: ALIAS },
      optimizeDeps: { noDiscovery: true },
      server: { middlewareMode: true, ws: false },
      plugins: [forPages.vite({ contracts: "src/contracts" }), ...plugins],
    });
    try {
      return (await server.transformRequest("/src/contracts/index.ts", { ssr }))?.code ?? "";
    } finally {
      await server.close();
    }
  };
  expect(await load(false)).not.toContain("Words of a description");
  expect(await load(true)).toContain("Words of a description");
  expect(await load(false, [{ name: "vitest" }])).toContain("Words of a description");
});
