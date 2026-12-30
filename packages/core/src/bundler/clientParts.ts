// A page gets the functions of `./client` and `./client/core` that it uses, and none that only another page uses
// (`forPages.esbuild`). Both entries are lists of names, and what `./client/core` names has files of its own
// (`tsup.config.ts`). Vite, webpack and Next.js go past such a list by themselves. esbuild doesn't: whoever reads the list
// needs, for esbuild, every file in it, so all pages of an app got what any one of them used.
//
// So a module that imports from one of the two gets a list of its own, with the names that it asks for. In every doubt the
// import stays as it is: the page is larger then, and never wrong.

import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { EsbuildPlugin } from "./esbuild";

const ENTRY = /^@fitzzero\/quickdraw-core\/client(?:\/core)?$/;
/** Each import and export with a list of names: in an app's TypeScript, and in a file that was minified. */
const NAMED =
  /\b(?:import|export)\s*(?<type>type\b)?\s*(?<list>[^;"'()]*?)\s*\bfrom\s*["'](?<from>[^"']+)["']/gu;
/** The one list of what an entry exports, at its end. */
const EXPORTED = /\bexport\s*\{(?<list>[^}]*)\}(?!\s*from)/gu;
/** What stands between `import type` and `from`. Anything else began earlier, in a comment or in a type without a `;`. */
const ONE_CLAUSE = /^(?:\{[^{}]*\}|(?:\*\s*as\s+)?[\w$]+)$/u;
const COMMENT = /\/\/.*|\/\*[\s\S]*?\*\//gu;
const NAMESPACE = "quickdraw-core";

/** Where a name of an entry is: the file that has it, and what it's called in there. */
interface Part {
  readonly file: string;
  readonly name: string;
}

/** The names between two braces, each as [what the file calls it, what it's called here]. */
function pairsOf(list: string): (readonly [string, string])[] {
  return list
    .replace(COMMENT, "")
    .replace(/[{}]/gu, "")
    .split(",")
    .map((one) => one.trim())
    .filter((one) => one !== "" && !/^type\s/u.test(one))
    .map((one) => {
      const [name = "", as = name] = one.split(/\s+as\s+/u);
      return [name, as] as const;
    });
}

/** Every name of an entry, or none when its text says something that this doesn't know. */
export function partsOf(text: string): ReadonlyMap<string, Part | undefined> {
  if (/\bexport\s*\*/u.test(text)) {
    return new Map();
  }
  const from = new Map<string, Part>();
  for (const { groups } of text.matchAll(NAMED)) {
    for (const [name, as] of pairsOf(groups?.list ?? "")) {
      from.set(as, { file: groups?.from ?? "", name });
    }
  }
  const all = [...text.matchAll(EXPORTED)].at(-1)?.groups?.list ?? "";
  return new Map(pairsOf(all).map(([name, as]) => [as, from.get(name)]));
}

/** What a module takes from `entry` by name, or undefined when that can't be told from its text. */
export function namesIn(text: string, entry: string): ReadonlySet<string> | undefined {
  const names = new Set<string>();
  let found = 0;
  for (const { groups } of text.matchAll(NAMED)) {
    if (groups?.from !== entry) {
      continue;
    }
    found += 1;
    if (groups.type !== undefined) {
      if (!ONE_CLAUSE.test(groups.list ?? "")) {
        return undefined;
      }
      continue;
    }
    if (!/^\{[^}]*\}$/u.test(groups.list ?? "")) {
      return undefined;
    }
    for (const [name] of pairsOf(groups.list ?? "")) {
      names.add(name);
    }
  }
  // Each place that names the entry has to be one of those: `import("…")` takes all of it
  const places = text.split(/["']/u).filter((part) => part === entry).length;
  return found > 0 && found === places ? names : undefined;
}

/** What a module says, or nothing when it isn't a file, such as the `stdin` of a build. */
function textOf(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** The plugin that `forPages.esbuild` gives. */
export function clientParts(): EsbuildPlugin {
  const again = Symbol("resolved by this plugin");
  return {
    name: "quickdraw-core: what a page uses",
    setup(build) {
      build.onResolve({ filter: ENTRY }, async (args) => {
        const { path, importer, namespace, kind, resolveDir, pluginData } = args;
        if (pluginData === again || kind !== "import-statement" || namespace !== "file") {
          return undefined;
        }
        const entry = await build.resolve(path, { importer, kind, resolveDir, pluginData: again });
        const names = namesIn(textOf(importer), path);
        // A library's own build leaves quickdraw-core out
        if (entry.external === true || entry.errors.length > 0 || names === undefined) {
          return entry;
        }
        // Read each time: a build that watches may see the package built again, with other files
        const parts = partsOf(textOf(entry.path));
        // A name that isn't there is a type, or a mistake, and then esbuild says so
        const asked = [...names].filter((name) => parts.has(name)).sort();
        if (parts.size === 0 || asked.some((name) => parts.get(name) === undefined)) {
          return entry;
        }
        const lines = asked.map((name) => {
          const part = parts.get(name);
          return `export { ${part?.name} as ${name} } from ${JSON.stringify(part?.file)};`;
        });
        return {
          path: entry.path,
          suffix: `?${asked.join()}`,
          namespace: NAMESPACE,
          sideEffects: false,
          // Without `export {}`, a list of nothing counts as CommonJS, where a name that isn't there is only a warning
          pluginData: ["export {};", ...lines].join("\n"),
        };
      });
      build.onLoad({ filter: /./, namespace: NAMESPACE }, ({ path, pluginData }) => ({
        contents: String(pluginData),
        resolveDir: dirname(path),
      }));
    },
  };
}
