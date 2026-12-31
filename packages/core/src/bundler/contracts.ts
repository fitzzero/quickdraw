// A page gets from a contract only what the client reads: names, and a few facts (`forPages.esbuild` and `forPages.vite`,
// with `contracts`). Each module below the app's folder of contracts goes through `cut.ts`, after the build took its types
// away. A module elsewhere stays as it is, and is named when it makes a contract.

import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { CORE, cut } from "./cut";
import type { EsbuildLoaded, EsbuildPlugin } from "./esbuild";
import type { VitePlugin } from "./vite";

/** What `forPages` takes about the contracts of an app. */
export interface PageContracts {
  /**
   * The folder with the contracts, or a file, from where the build runs: `"src/contracts"`. In this build no schema in
   * there works, so a page that needs one gets it from another build, or from a file outside.
   */
  readonly contracts: string;
}

/** A file that can have JSX in it. */
const JSX = /\.[jt]sx$/u;
/** Without a flag: esbuild takes it for one of Go's. */
const ANY_MODULE = /\.[cm]?[jt]sx?$/;
/** A string, which can have the start of a comment in it (`"https://…"`), or a comment, and then it has a group. */
const STRING_OR_COMMENT =
  /\\.|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|(\/\/.*|\/\*[\s\S]*?\*\/)/gu;
/** Files that name none of these have nothing to cut. */
const IS_OURS = /["'](?:zod(?:\/[^"']*)?|@fitzzero\/quickdraw-core)["']/u;
/** A call, or another name for it, as in a file that was minified. */
const DEFINES = /\bdefineContract(?:\s*[(<]|\s+as\b)/u;

const definesContract = (text: string): boolean =>
  DEFINES.test(
    text.replaceAll(STRING_OR_COMMENT, (all, comment?: string) =>
      comment === undefined ? all : "",
    ),
  );
/** The same for a file that nobody named to us: a function with that name, or a sentence about it, is no contract. */
const callsIt = (text: string): boolean =>
  definesContract(
    text.replaceAll(STRING_OR_COMMENT, `""`).replaceAll(/\bfunction\s+defineContract\b/gu, ""),
  );
const isWhole = (path: string, why: string): string =>
  `forPages: ${path} ${why}, so a page gets all of it`;
const OUTSIDE = "makes a contract outside of the folder for them";

/** The app's folder of contracts, or its file. */
class Folder {
  readonly #name: string;
  readonly #paths: readonly string[];

  constructor(name: string, root: string) {
    this.#name = name;
    const path = resolve(root, name);
    // A build names a file by where it really is
    this.#paths = [path, statSync(path, { throwIfNoEntry: false }) ? realpathSync(path) : path];
  }

  has(file: string): boolean {
    const path = resolve(file);
    return this.#paths.some((own) => path === own || path.startsWith(own + sep));
  }

  /** What's wrong with it: a folder without a contract is a name that nobody checked. */
  problem(): string | undefined {
    const look = (path: string): boolean => {
      const found = statSync(path, { throwIfNoEntry: false });
      if (found?.isDirectory() === true) {
        return readdirSync(path).some(
          (name) => name !== "node_modules" && !name.startsWith(".") && look(join(path, name)),
        );
      }
      return found !== undefined && ANY_MODULE.test(path) && definesContract(textOf(path));
    };
    return look(this.#paths[0] ?? "")
      ? undefined
      : `forPages: there is no contract in "${this.#name}"`;
  }
}

function textOf(file: string): string {
  return readFileSync(file, "utf8");
}

/** Whether a module outside of the folder makes a contract, so that somebody should hear of it. */
function isMissed(path: string, text: string): boolean {
  // Most modules of an app don't have the word, and a long string in one (a picture, wasm) is too much for the pattern
  return !isInstalled(path) && text.includes("defineContract") && callsIt(text);
}
/** Whether a file is there for something else than a contract, such as a form: its schemas are for the page. */
const isComponent = (path: string, text: string): boolean =>
  JSX.test(path) && !definesContract(text);
const isInstalled = (path: string): boolean => /[\\/]node_modules[\\/]/u.test(path);

/** `code` cut, or the sentence that says why it wasn't. */
function cutOrWhy(path: string, code: string): { readonly code: string } | { why: string } {
  try {
    const less = cut(code);
    return less === undefined
      ? { why: isWhole(path, `takes all of ${CORE} under one name (import * as)`) }
      : { code: less };
  } catch (error) {
    const why = JSX.test(path) ? "makes a contract beside JSX" : `can't be read (${String(error)})`;
    return { why: isWhole(path, why) };
  }
}

/** The part of `forPages.esbuild` that cuts contracts. */
export function esbuildContracts({ contracts }: PageContracts): EsbuildPlugin["setup"] {
  return (build) => {
    const { absWorkingDir = process.cwd() } = build.initialOptions;
    const folder = new Folder(contracts, absWorkingDir);
    build.onStart(() => {
      const text = folder.problem();
      return text === undefined ? {} : { errors: [{ text }] };
    });
    build.onLoad(
      { filter: ANY_MODULE, namespace: "file" },
      async ({ path }): Promise<EsbuildLoaded | undefined> => {
        if (!folder.has(path) && isInstalled(path)) {
          return undefined;
        }
        const text = textOf(path);
        const warning = (what: string): EsbuildLoaded => ({ warnings: [{ text: what }] });
        if (!folder.has(path)) {
          return isMissed(path, text) ? warning(isWhole(path, OUTSIDE)) : undefined;
        }
        if (!IS_OURS.test(text) || isComponent(path, text)) {
          return undefined;
        }
        let code: string;
        try {
          ({ code } = await build.esbuild.transform(text, {
            // Only the app's own build knows what JSX becomes. A file that has some can't be read then, and stays whole
            ...(JSX.test(path)
              ? { loader: path.endsWith(".tsx") ? "tsx" : "jsx", jsx: "preserve" }
              : { loader: "ts" }),
            target: "es2022",
            sourcemap: "inline",
            sourcefile: basename(path),
          }));
        } catch {
          // esbuild says itself what's wrong with the file
          return undefined;
        }
        const result = cutOrWhy(path, code);
        return "why" in result ? warning(result.why) : { contents: result.code, loader: "js" };
      },
    );
  };
}

/** The plugin that `forPages.vite` gives. */
export function viteContracts({ contracts }: PageContracts): VitePlugin {
  let folder = new Folder(contracts, process.cwd());
  let isTest = false;
  return {
    name: "quickdraw-core: what a page reads of a contract",
    // Vite's dev server would find it only once it runs, and then load each page twice
    config: () => ({ optimizeDeps: { include: [`${CORE}/page`] } }),
    configResolved({ root, plugins }) {
      folder = new Folder(contracts, root);
      // Vitest takes an app's Vite config, and a test may run the server and the page in one process
      isTest = plugins.some(({ name }) => name.startsWith("vitest"));
    },
    buildStart() {
      const problem = folder.problem();
      if (problem !== undefined) {
        this.error(problem);
      }
    },
    transform(code, id, options) {
      const [path = ""] = id.split("?");
      if (isTest || options?.ssr === true || id.startsWith("\0") || !ANY_MODULE.test(path)) {
        return undefined;
      }
      if (!folder.has(path)) {
        if (isMissed(path, code)) {
          this.warn(isWhole(path, OUTSIDE));
        }
        return undefined;
      }
      if (!IS_OURS.test(code) || isComponent(path, code)) {
        return undefined;
      }
      const result = cutOrWhy(path, code);
      if ("why" in result) {
        this.warn(result.why);
        return undefined;
      }
      // Each line is where it was, so the map that Vite has stays right
      return { code: result.code, map: null };
    },
  };
}
