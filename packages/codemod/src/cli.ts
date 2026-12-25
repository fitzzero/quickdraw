// `quickdraw-codemod upgrade <repo>` moves a quickdraw app from one 5.x version to
// another, and `quickdraw-codemod v5 <repo>` a 4.x app to 5.0.

import { spawnSync } from "node:child_process";
import { constants, totalmem } from "node:os";
import { getHeapStatistics } from "node:v8";
import { type Command, parse, USAGE, UsageError } from "./args";
import { exitCode, exitNote, heapToUse, namesHeap, RELAUNCHED_ENV } from "./heap";
import { runCodemod, type RunResult } from "./index";
import { findLayout } from "./layout";
import { countSourceFiles } from "./project";
import { REPORT_FILE } from "./report";
import { countUpgradeFiles, type NoteBook, runUpgrade, SHIPPED } from "./upgrade/command";

/** Where the command writes, so tests can read it. */
export interface Output {
  out(text: string): void;
  err(text: string): void;
}

/** What the run's formatting did, as lines of the summary. */
function formatterLines({ formatter }: RunResult): string[] {
  if (formatter === undefined) {
    return [];
  }
  if (formatter.ok) {
    return [`  formatted with ${formatter.name}`];
  }
  const files = formatter.unformatted ?? [];
  const said = (formatter.output ?? "").split("\n").filter((line) => line.trim() !== "");
  return [
    `  ${formatter.name} failed on the files written (exit code ${String(formatter.status ?? 1)}): format them with the app's format script, then run the codemod again (it refreshes the report's lines)`,
    ...said.slice(0, 20).map((line) => `    ${line}`),
    ...(said.length > 20 ? [`    ... ${String(said.length - 20)} more lines`] : []),
    `  ${String(files.length)} files left unformatted:`,
    ...files.slice(0, 20).map((file) => `    ${file}`),
    ...(files.length > 20 ? [`    ... ${String(files.length - 20)} more`] : []),
  ];
}

function runV5(command: Extract<Command, { transform: "v5" }>, output: Output): void {
  const { dryRun } = command;
  const result = runCodemod({ root: command.root, dryRun, ...command.layout });
  const { stats } = result;
  const lines = [
    `quickdraw-codemod v5${dryRun ? " (dry run: nothing written)" : ""}`,
    `  ${String(stats.services)} services, ${String(stats.methods)} methods (${String(stats.aggregatorsRemoved)} aggregator functions removed), ${String(stats.contracts)} contracts (${String(stats.schemasMoved)} schemas moved, ${String(stats.schemasMerged)} same-named copies merged, ${String(stats.schemasRenamed)} renamed, ${String(stats.todoSchemas)} todoSchema placeholders)`,
    `  ${String(stats.clientCalls)} web files rewritten, ${String(stats.wrappersDeleted)} wrapper hooks deleted, ${String(stats.writersTyped)} writers typed to take the tracked client`,
    `  ${dryRun ? "would change" : "changed"} ${String(result.changed.length)} files, ${dryRun ? "create" : "created"} ${String(result.created.length)}, ${dryRun ? "delete" : "deleted"} ${String(result.deleted.length)}`,
    `  ${String(result.items)} items to review${dryRun ? "" : `: see ${REPORT_FILE}`}`,
  ];
  lines.push(...formatterLines(result));
  if (dryRun) {
    lines.push(
      ...result.changed.map((file) => `  M ${file}`),
      ...result.created.map((file) => `  A ${file}`),
      ...result.deleted.map((file) => `  D ${file}`),
    );
  }
  output.out(`${lines.join("\n")}\n`);
  warn(output, result.warnings);
}

function warn(output: Output, warnings: readonly string[]): void {
  for (const warning of warnings) {
    output.err(`quickdraw-codemod: ${warning}\n`);
  }
}

/**
 * Runs the command; returns its exit code (0, 1 on failure, 2 on a usage error,
 * and 3 for an upgrade that leaves something to do by hand). The tests give it
 * upgrade notes of their own.
 */
export function main(
  argv: readonly string[],
  output: Output = {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  },
  book: NoteBook = SHIPPED,
): number {
  try {
    const command = parse(argv);
    if (command.transform === "upgrade") {
      return runUpgrade(command, output, book);
    }
    if (command.transform === "v5") {
      runV5(command, output);
    } else {
      output.out(USAGE);
    }
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      output.err(`quickdraw-codemod: ${error.message}\n\n${USAGE}`);
      return 2;
    }
    output.err(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

/** The heap (MiB) to start the command again with, and the app's source files; `undefined` runs it here. */
export function relaunchHeap(argv: readonly string[]): { heap: number; files: number } | undefined {
  let command: Command;
  let files: number;
  try {
    command = parse(argv);
    if (command.transform === "help") {
      return undefined;
    }
    files =
      command.transform === "upgrade"
        ? countUpgradeFiles(command.root)
        : countSourceFiles(findLayout(command.root, command.layout));
  } catch {
    // main reports the usage error, or the app it cannot find
    return undefined;
  }
  const heap = heapToUse({
    files,
    limit: Math.floor(getHeapStatistics().heap_size_limit / (1024 * 1024)),
    constrained: process.constrainedMemory(),
    total: totalmem(),
    requested: command.heap,
    explicit: namesHeap([...process.execArgv, ...(process.env.NODE_OPTIONS ?? "").split(/\s+/u)]),
    bun: process.versions.bun !== undefined,
    relaunched: process.env[RELAUNCHED_ENV] !== undefined,
  });
  return heap === undefined ? undefined : { heap, files };
}

/**
 * Runs the command from `bin`: here, or, on a large app or with `--heap`, in
 * a Node started again with that heap (see heap.ts). Returns its exit code.
 */
export function start(argv: readonly string[], bin: string): number {
  const relaunch = relaunchHeap(argv);
  if (relaunch === undefined) {
    return main(argv);
  }
  const { heap, files } = relaunch;
  process.stderr.write(
    `quickdraw-codemod: ${String(files)} source files: running with a ${String(heap)} MiB heap (--heap to change)\n`,
  );
  const child = spawnSync(
    process.execPath,
    [...process.execArgv, `--max-old-space-size=${String(heap)}`, bin, ...argv],
    { stdio: "inherit", env: { ...process.env, [RELAUNCHED_ENV]: "1" } },
  );
  if (child.error !== undefined) {
    process.stderr.write(
      `quickdraw-codemod: could not start node again (${child.error.message}): running with this heap\n`,
    );
    return main(argv);
  }
  const note = exitNote(heap, child.status, child.signal);
  if (note !== undefined) {
    process.stderr.write(`${note}\n`);
  }
  return exitCode(
    child.status,
    child.signal === null ? undefined : constants.signals[child.signal],
  );
}
