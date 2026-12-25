// The command line: its usage, and what its arguments ask for.

import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import { LARGE_APP, MAX_HEAP } from "./heap";
import type { LayoutOptions } from "./layout";
import { REPORT_FILE } from "./report";
import type { UpgradeOptions } from "./upgrade/plan";
import { isVersion } from "./upgrade/versions";

export const USAGE = `Usage: quickdraw-codemod upgrade <repo> [options]
       quickdraw-codemod v5 <repo> [options]

upgrade moves an app from one 5.x version to another. It sets the version in
every package.json, installs it with bun, links the skills, makes the edits that
can't change who may do what, and runs the app's docs:generate. Then it prints
what is left to do by hand, with file and line. Run it on a clean working tree.
  --to <version>        the version, latest or next (default latest)
  --from <folder>       take the packed packages in this folder instead of npm's
  --check               change nothing; print the upgrade notes that touch the app
  --dry-run             change nothing; print them, and what would change
  It exits with 0 when nothing is left to do, 3 when something is left by hand,
  1 when it refused or failed, and 2 for wrong usage.

v5 moves a quickdraw 4.x app to 5.0: contracts in the shared package, services
as qd.defineService, the web app's hooks on the typed client. It formats what it
writes with the app's formatter (oxfmt, prettier or Biome, when installed),
then writes ${REPORT_FILE} at <repo> with every item left to decide.
Run it on a clean working tree.
  --dry-run             change nothing; print what would change
  --shared <dir>        the shared package (default packages/shared)
  --api <dir>           the api app (default apps/api)
  --web <dir>           the web app (default apps/web)
  --db-package <name>   the package prisma is imported from (default: packages/db's name)

Both:
  --heap <MiB>          the heap to run with (default: on an app of more than
                        ${LARGE_APP.toLocaleString("en")} files, 75% of the memory, at most ${String(MAX_HEAP)} MiB)
  -h, --help            show this help
`;

/** Arguments that ask for nothing the command does: it prints its usage. */
export class UsageError extends Error {}

function fail(message: string): never {
  throw new UsageError(message);
}

interface V5Command {
  readonly transform: "v5";
  readonly root: string;
  readonly layout: LayoutOptions;
  readonly dryRun: boolean;
  /** MiB. */
  readonly heap: number | undefined;
}

/** What `upgrade`'s arguments ask for. */
export interface UpgradeCommand extends Pick<UpgradeOptions, "root" | "to" | "from" | "mode"> {
  readonly transform: "upgrade";
  readonly heap: number | undefined;
}

export type Command = { readonly transform: "help" } | V5Command | UpgradeCommand;

const BOTH = { heap: { type: "string" }, help: { type: "boolean", short: "h" } } as const;

const V5 = {
  "dry-run": { type: "boolean" },
  shared: { type: "string" },
  api: { type: "string" },
  web: { type: "string" },
  "db-package": { type: "string" },
  ...BOTH,
} as const;

const UPGRADE = {
  to: { type: "string" },
  from: { type: "string" },
  check: { type: "boolean" },
  "dry-run": { type: "boolean" },
  ...BOTH,
} as const;

/** The arguments of one transform. It refuses an option of the other one. */
function read<T extends ParseArgsOptionsConfig>(argv: readonly string[], options: T) {
  try {
    return parseArgs({ args: [...argv], allowPositionals: true, options });
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

function rootOf([, root, ...more]: readonly string[]): string {
  return root === undefined || more.length > 0 ? fail("name the app's repository root") : root;
}

function heapOf(value: string | undefined): number | undefined {
  const heap = value === undefined ? undefined : Number(value);
  if (heap !== undefined && (!Number.isInteger(heap) || heap < 256)) {
    fail("--heap takes a whole number of MiB, 256 or more");
  }
  return heap;
}

function parseV5(argv: readonly string[]): V5Command {
  const { values, positionals } = read(argv, V5);
  return {
    transform: "v5",
    root: rootOf(positionals),
    layout: {
      ...(values.shared === undefined ? {} : { shared: values.shared }),
      ...(values.api === undefined ? {} : { api: values.api }),
      ...(values.web === undefined ? {} : { web: values.web }),
      ...(values["db-package"] === undefined ? {} : { dbPackage: values["db-package"] }),
    },
    dryRun: values["dry-run"] === true,
    heap: heapOf(values.heap),
  };
}

function parseUpgrade(argv: readonly string[]): UpgradeCommand {
  const { values, positionals } = read(argv, UPGRADE);
  const { to = "latest", from } = values;
  if (from !== undefined && values.to !== undefined) {
    fail("--from takes the version of the packages in the folder: leave --to out");
  }
  if (!isVersion(to) && to !== "latest" && to !== "next") {
    fail(`--to takes a version (5.1.6), latest or next, not "${to}"`);
  }
  const dry = values["dry-run"] === true ? "dry-run" : "run";
  return {
    transform: "upgrade",
    root: rootOf(positionals),
    to,
    ...(from === undefined ? {} : { from }),
    mode: values.check === true ? "check" : dry,
    heap: heapOf(values.heap),
  };
}

/** What `argv` asks for. Throws a `UsageError`. */
export function parse(argv: readonly string[]): Command {
  // Which transform comes first, and the options can stand before its name.
  const loose = parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: false,
    options: { ...V5, ...UPGRADE },
  });
  if (loose.values.help === true) {
    return { transform: "help" };
  }
  const [transform] = loose.positionals;
  if (transform === "upgrade") {
    return parseUpgrade(argv);
  }
  return transform === "v5"
    ? parseV5(argv)
    : fail(
        `the first argument is upgrade or v5${transform === undefined ? "" : `, not "${transform}"`}`,
      );
}
