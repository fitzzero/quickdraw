// Runs a command that ends with the script that started it: `keeper.ts` is the
// process between the two.

import { spawn } from "node:child_process";
import { constants } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pathFrom } from "./buildConfig";
import type { BrowserEnv } from "./types";

/** Options of `runWatched`. */
export interface RunWatchedOptions {
  /** Where the command runs. Default: the script's own folder of work, `process.cwd()`. */
  readonly cwd?: string;
  /** Settings over the script's own. `undefined` takes one away. */
  readonly env?: BrowserEnv;
}

const HANDED_ON = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** Runs `command` under the `keeper`, and resolves with its exit code. */
export async function runKept(
  keeper: URL,
  command: string,
  args: readonly string[],
  options: RunWatchedOptions,
): Promise<number> {
  const cwd = resolve(options.cwd ?? ".");
  const child = spawn(process.execPath, [fileURLToPath(keeper), command, ...args], {
    cwd,
    env: { ...process.env, PATH: pathFrom(cwd), ...options.env },
    detached: true,
    stdio: ["inherit", "inherit", "inherit", "ipc"],
  });
  const handOn = (signal: NodeJS.Signals): void => {
    child.kill(signal);
  };
  for (const signal of HANDED_ON) {
    process.on(signal, handOn);
  }
  try {
    return await new Promise<number>((done, fail) => {
      child.once("error", fail);
      child.once("exit", (code, signal) => {
        done(code ?? 128 + (signal === null ? 0 : constants.signals[signal]));
      });
    });
  } finally {
    for (const signal of HANDED_ON) {
      process.off(signal, handOn);
    }
  }
}
