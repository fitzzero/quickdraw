// `forPages.esbuild`: what each page of an app gets of a client's functions, however it writes its imports. The package here
// is a small one of the same shape as ours; `scripts/page-size.mjs` does it with the built one.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, context, type BuildResult } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forPages } from "./index";

const CORE = "@fitzzero/quickdraw-core/client/core";
const CLIENT = "@fitzzero/quickdraw-core/client";
let folder = "";

/** The files of a package that has `row`, `list` and `ask`, each in a file of its own, and `own` in the entry itself. */
const PACKAGE: Readonly<Record<string, string>> = {
  "package.json": JSON.stringify({
    name: "@fitzzero/quickdraw-core",
    type: "module",
    sideEffects: false,
    exports: { "./client/core": "./client/core.js", "./client": "./client/index.js" },
  }),
  "base.js": `const base = "the base";\nexport { base };\n`,
  "row.js": `import { base } from "./base.js";\nfunction row() { return ["a row", base]; }\nexport { row };\n`,
  "chunk-LIST.js": `import { base } from "./base.js";\nfunction list() { return ["a list", base]; }\nexport { list as l };\n`,
  "ask.js": `import { base } from "./base.js";\nfunction ask() { return ["a query", base]; }\nexport { ask };\n`,
  "client/core.js": `import {\n  row\n} from "../row.js";\nimport { l } from "../chunk-LIST.js";\nimport { ask } from "../ask.js";\nvar own = "its own";\nexport {\n  ask,\n  l as list,\n  own,\n  row\n};\n//# sourceMappingURL=core.js.map\n`,
  "client/index.js": `"use client";\nimport { row } from "../row.js";\nimport { l } from "../chunk-LIST.js";\nexport { l as list, row };\n`,
};

/** Builds the app whose pages these are, and gives the text that each one loads, or what esbuild says is wrong. */
async function pages(
  sources: Readonly<Record<string, string>>,
  external: string[] = [],
): Promise<Readonly<Record<string, string>>> {
  const entryPoints = Object.entries(sources).map(([name, text]) => {
    const file = join(folder, `${name}.ts`);
    writeFileSync(file, text);
    return file;
  });
  const made: BuildResult<{ write: false; metafile: true }> = await build({
    absWorkingDir: folder,
    entryPoints,
    external,
    outdir: join(folder, "out"),
    bundle: true,
    splitting: true,
    format: "esm",
    write: false,
    metafile: true,
    logLevel: "silent",
    plugins: [forPages.esbuild()],
  });
  const text = new Map(
    made.outputFiles.map((file) => [file.path.slice(folder.length + 1), file.text]),
  );
  const loads = (file: string, seen = new Set<string>()): string => {
    if (seen.has(file)) {
      return "";
    }
    seen.add(file);
    const imports = made.metafile.outputs[file]?.imports ?? [];
    return [text.get(file) ?? "", ...imports.map(({ path }) => loads(path, seen))].join("\n");
  };
  return Object.fromEntries(Object.keys(sources).map((name) => [name, loads(`out/${name}.js`)]));
}

const has = (text = ""): string[] =>
  ["a row", "a list", "a query"].filter((one) => text.includes(`"${one}"`));

describe("forPages.esbuild", () => {
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "for-pages-"));
    for (const [file, text] of Object.entries(PACKAGE)) {
      const at = join(folder, "node_modules/@fitzzero/quickdraw-core", file);
      mkdirSync(join(at, ".."), { recursive: true });
      writeFileSync(at, text);
    }
  });
  afterAll(() => {
    rmSync(folder, { recursive: true });
  });

  it("gives each page what it uses, and nothing that only another page uses", async () => {
    const made = await pages({
      one: `import { row } from "${CORE}"; console.log(row());`,
      two: `import { list } from "${CLIENT}"; console.log(list());`,
      three: `import { list, ask } from "${CORE}"; console.log(list(), ask());`,
    });
    expect(has(made.one)).toEqual(["a row"]);
    expect(has(made.two)).toEqual(["a list"]);
    expect(has(made.three)).toEqual(["a list", "a query"]);
  });

  it.each([
    [
      "another name, over several lines",
      `import {\n  // the row\n  row as shown, /* and */\n} from "${CORE}"; console.log(shown());`,
    ],
    ["minified", `import{row as r}from"${CORE}";console.log(r());`],
    ["single quotes", `import { row } from '${CORE}'; console.log(row());`],
    ["sent on", `export { row } from "${CORE}";`],
    [
      "beside a type",
      `import { type Row, row } from "${CORE}"; export const shown = (): Row => row();`,
    ],
    [
      "beside a type without the word",
      `import { Row, row } from "${CORE}"; export const shown = (): Row => row();`,
    ],
    [
      "beside an import of types",
      `import type { Row } from "${CORE}"; import { row } from "${CORE}"; export const shown = (): Row => row();`,
    ],
  ])("reads a list of names: %s", async (_way, text) => {
    const made = await pages({
      one: text,
      two: `import { ask } from "${CORE}"; console.log(ask());`,
    });
    expect(has(made.one)).toEqual(["a row"]);
  });

  it.each([
    ["all of it", `import * as core from "${CORE}"; console.log(core.row());`],
    ["later", `const core = await import("${CORE}"); console.log(core.row());`],
    [
      "a name that the entry has itself",
      `import { own, row } from "${CORE}"; console.log(own, row());`,
    ],
    [
      "after a comment that says import type",
      `// Pages import type names from here\nimport { row } from "${CORE}"; console.log(row());`,
    ],
    [
      "after a type without a semicolon",
      `export type Name = string\nimport { row } from "${CORE}"\nconsole.log(row())`,
    ],
    ["sent on after a type", `export type Name = string\nexport { row } from "${CORE}"`],
  ])("leaves an import as it is when it can't tell: %s", async (_way, text) => {
    const made = await pages({ one: text });
    expect(has(made.one)).toContain("a row");
  });

  it("leaves an import as it is in a module that isn't a file", async () => {
    const made = await build({
      stdin: {
        contents: `import { row } from "${CORE}"; console.log(row());`,
        resolveDir: folder,
        sourcefile: "made.js",
      },
      bundle: true,
      format: "esm",
      write: false,
      logLevel: "silent",
      plugins: [forPages.esbuild()],
    });
    expect(has(made.outputFiles[0]?.text)).toEqual(["a row"]);
  });

  it("finds the files of a package that was built again since the last build", async () => {
    const file = join(folder, "one.ts");
    const core = join(folder, "node_modules/@fitzzero/quickdraw-core/client/core.js");
    writeFileSync(file, `import { list } from "${CORE}"; console.log(list());`);
    const app = await context({
      entryPoints: [file],
      bundle: true,
      format: "esm",
      write: false,
      logLevel: "silent",
      plugins: [forPages.esbuild()],
    });
    try {
      expect(has((await app.rebuild()).outputFiles[0]?.text)).toEqual(["a list"]);
      const again = join(core, "../../chunk-AGAIN.js");
      writeFileSync(
        again,
        `function list() { return ["a list", "again"]; }\nexport { list as l };\n`,
      );
      writeFileSync(core, `import { l } from "../chunk-AGAIN.js";\nexport { l as list };\n`);
      expect((await app.rebuild()).outputFiles[0]?.text).toContain('"again"');
    } finally {
      await app.dispose();
      writeFileSync(core, PACKAGE["client/core.js"] ?? "");
    }
  });

  it("says that a name isn't there, as esbuild does", async () => {
    await expect(
      pages({ one: `import { rwo } from "${CORE}"; console.log(rwo());` }),
    ).rejects.toThrow(/No matching export in .* for import "rwo"/u);
  });

  it("leaves the import in a library that leaves quickdraw-core out", async () => {
    const made = await pages({ one: `import { row } from "${CORE}"; console.log(row());` }, [
      "@fitzzero/quickdraw-core",
    ]);
    expect(made.one).toContain(`from "${CORE}"`);
  });
});
