import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Core from its sources, today's or another commit's, for a script that runs
 * the two by turns in one process. That is the only way a difference of a
 * microsecond shows: two separate runs of the same code differ by more.
 *
 * Another commit's `packages/core/src` is unpacked with `git archive` into
 * `packages/core/.base/<commit>/src` (gitignored). It lies inside the
 * package, so its imports resolve to the dependencies installed now, as
 * today's do.
 */

const ROOT_DIR = fileURLToPath(new URL("../..", import.meta.url));
const CORE_DIR = join(ROOT_DIR, "packages/core");

/** The modules of core the scripts use. Another commit's are typed as today's. */
export interface Core {
  readonly contract: typeof import("../../packages/core/src/index");
  readonly server: typeof import("../../packages/core/src/server/index");
  readonly parser: typeof import("../../packages/core/src/protocol/parser");
  readonly registry: typeof import("../../packages/core/src/server/registry");
  readonly bind: typeof import("../../packages/core/src/server/collections/bind");
  readonly moves: typeof import("../../packages/core/src/server/collections/moves");
}

async function coreFrom(sources: string): Promise<Core> {
  const load = async (path: string): Promise<unknown> =>
    await import(pathToFileURL(join(sources, path)).href);
  const [contract, server, parser, registry, bind, moves] = await Promise.all([
    load("index.ts"),
    load("server/index.ts"),
    load("protocol/parser.ts"),
    load("server/registry.ts"),
    load("server/collections/bind.ts"),
    load("server/collections/moves.ts"),
  ]);
  return { contract, server, parser, registry, bind, moves } as Core;
}

/** Core as the checkout has it. */
export async function todaysCore(): Promise<Core> {
  return await coreFrom(join(CORE_DIR, "src"));
}

function git(...args: string[]): string {
  return execFileSync("git", ["-C", ROOT_DIR, ...args], { encoding: "utf8" }).trim();
}

/** Unpacks `commit`'s sources, once per commit, and returns where they are. */
function unpack(commit: string): string {
  const sha = git("rev-parse", "--verify", "--end-of-options", `${commit}^{commit}`);
  const base = join(CORE_DIR, ".base");
  const unpacked = join(base, sha);
  if (!existsSync(unpacked)) {
    mkdirSync(base, { recursive: true });
    // Unpacked beside its place and moved there whole, so an interrupted run leaves no half of it.
    const partial = mkdtempSync(join(base, "partial-"));
    try {
      const archive = join(partial, "src.tar");
      git("archive", "--format=tar", `--output=${archive}`, `${sha}:packages/core`, "src");
      execFileSync("tar", ["-xf", archive, "-C", partial]);
      rmSync(archive);
      renameSync(partial, unpacked);
    } catch (error) {
      rmSync(partial, { recursive: true, force: true });
      // Another script may have unpacked the same commit meanwhile: its copy is as good.
      if (!existsSync(unpacked)) {
        throw error;
      }
    }
  }
  return join(unpacked, "src");
}

/** Core as it was at `commit`: a hash, a branch, a tag or `HEAD~1`. */
export async function coreAt(commit: string): Promise<Core> {
  return await coreFrom(unpack(commit));
}
