// Where the modules are that `browserTests` names, and what it takes from
// them. The config only says where: they load in the worker, once its settings
// are there.

import { existsSync, readFileSync, statSync } from "node:fs";
import nodeModule, { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { definedBy } from "../../server/app/app";
import type { AnyBrowserApp, BrowserDatabase, BrowserTestsOptions } from "./types";

const isFile = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isFile() === true;

/** The file that an import of `path` means: its TypeScript, or its index, when there is no other. */
function fileAt(path: string): string | undefined {
  const plain = path.replace(/\.[cm]?js$/, "");
  return [
    path,
    path.replace(/\.([cm]?)js$/, ".$1ts"),
    ...[".ts", ".js", ".mjs", "/index.ts", "/index.js"].map((end) => plain + end),
  ].find(isFile);
}

/** What an `import` asks a package's `exports` for. An app's packages often have nothing else. */
const IMPORT = ["node", "import", "module-sync"];

/**
 * Runs `find` with the conditions of an `import`. As soon as anybody has a hook, as Playwright
 * does, Node no longer hears the `conditions` of `require.resolve`: only a hook can say them.
 * Bun has no such hooks, so they aren't imported by their name.
 */
function asImport(find: () => string): string {
  const hook = nodeModule.registerHooks?.({
    resolve: (specifier, context, next) => next(specifier, { ...context, conditions: IMPORT }),
  });
  try {
    return find();
  } finally {
    hook?.deregister();
  }
}

/** The file of a package's export, as a module in `folder` would import it. */
function exportAt(name: string, folder: string): string | undefined {
  const { resolve: find } = createRequire(join(folder, "package.json")) as unknown as {
    resolve(name: string, options?: { readonly conditions: ReadonlySet<string> }): string;
  };
  const ways = [
    () => asImport(() => find(name, { conditions: new Set(IMPORT) })),
    // A package that has a file for `require` alone, or a name that a tsconfig maps
    () => find(name),
  ];
  for (const way of ways) {
    try {
      return way();
    } catch {
      // The next one may find it
    }
  }
  return undefined;
}

/** The address of the module that `option` names, from the config's `folder`. */
export function moduleUrl(name: string, folder: string, option: string): string {
  const path = name.startsWith("file:") ? fileURLToPath(name) : resolve(folder, name);
  const file = fileAt(path) ?? (/^(?:\.|\/|file:)/.test(name) ? undefined : exportAt(name, folder));
  if (file === undefined) {
    throw new Error(
      `browserTests: \`${option}\` is "${name}", and nothing is there from ${folder}`,
    );
  }
  return pathToFileURL(file).href;
}

function isWorkspace(folder: string): boolean {
  const file = join(folder, "package.json");
  return existsSync(file) && "workspaces" in (JSON.parse(readFileSync(file, "utf8")) as object);
}

/** The module with the tests' database where an app of the template's layout has it. */
export function findDatabase(folder: string): string {
  for (let at = folder; ; at = dirname(at)) {
    const file = fileAt(join(at, "packages/db/src/testing.ts"));
    if (file !== undefined) {
      return pathToFileURL(file).href;
    }
    if (isWorkspace(at) || dirname(at) === at) {
      break;
    }
  }
  const beside = fileAt(join(folder, "testing.ts"));
  if (beside === undefined) {
    throw new Error(
      "browserTests: say in `database` which module exports the tests' database, which " +
        `testDatabase makes: there is no packages/db/src/testing.ts above ${folder}, and no testing.ts in it`,
    );
  }
  return pathToFileURL(beside).href;
}

type Module = Readonly<Record<string, unknown>>;

/** Loads a module of the app's. Playwright reads its TypeScript. */
export async function load(url: string): Promise<Module> {
  return (await import(url)) as Module;
}

const shown = (url: string): string => fileURLToPath(url);

/** The app that the module at `url` exports. */
export function appIn(module: Module, url: string): AnyBrowserApp {
  const app = module.app ?? module.default;
  definedBy(app, `browserTests: ${shown(url)} has to export \`app\``);
  return app as AnyBrowserApp;
}

function isDatabase(value: unknown): value is BrowserDatabase {
  return (
    typeof value === "object" &&
    value !== null &&
    "db" in value &&
    typeof (value as Partial<BrowserDatabase>).close === "function"
  );
}

/** The tests' database that the module at `url` exports. */
export function databaseIn(module: Module, url: string): BrowserDatabase {
  const database = [module.database, module.testDatabase, module.default].find(isDatabase);
  if (database === undefined) {
    throw new TypeError(
      `browserTests: ${shown(url)} has to export \`database\`, all of what testDatabase gives`,
    );
  }
  return database;
}

type Seed = Exclude<BrowserTestsOptions["seed"], string | undefined>;

const isSeed = (value: unknown): value is Seed => typeof value === "function";

/** A string names an export of the `database` module, unless it reads as a path or a package. */
export const isSeedModule = (seed: string): boolean => /[./@]/.test(seed);

/** The function that `seed` names, if there is one. */
export async function seedFrom(
  seed: BrowserTestsOptions["seed"] | URL,
  databaseModule: Module,
): Promise<Seed | undefined> {
  if (seed === undefined || typeof seed === "function") {
    return seed;
  }
  const found =
    typeof seed === "string"
      ? databaseModule[seed]
      : await load(seed.href).then((module) => module.seed ?? module.default);
  if (!isSeed(found)) {
    throw new TypeError(
      typeof seed === "string"
        ? `browserTests: \`seed\` is "${seed}", and the database's module exports no such function`
        : `browserTests: ${shown(seed.href)} has to export the function \`seed\``,
    );
  }
  return found;
}
