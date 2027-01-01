// The process between a script and the command that it runs with `runWatched`.
// It's outside the script's group of processes, and its command leads a group
// of its own. The system closes the channel to the script however that ends,
// also by a `SIGKILL`, and then the whole group ends: builds start programs
// that aren't Node's, so nothing inside them could look (as `watchdog.ts` does).
// What is left of the group once the command has ended by itself ends as well.

import { spawn } from "node:child_process";
import { constants } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

/** How long the group has to end by itself. */
const GRACE_MS = 3000;

const [command = "", ...args] = process.argv.slice(2);
let ending: Promise<void> | undefined;

/** Tells the command and all that it started. False once nobody is left. */
function toGroup(signal: NodeJS.Signals | 0): boolean {
  try {
    return child.pid !== undefined && process.kill(-child.pid, signal);
  } catch {
    return false;
  }
}

async function endGroup(): Promise<void> {
  // Without a wait when nobody is there
  let isThere = toGroup("SIGTERM");
  for (let waited = 0; waited < GRACE_MS && isThere; waited += 50) {
    await sleep(50);
    isThere = toGroup(0);
  }
  toGroup("SIGKILL");
}

/** Ends the group, once for all who ask, and then this process with `code`. */
async function end(code: number): Promise<void> {
  ending ??= endGroup();
  await ending;
  process.exit(code);
}

// Before the command starts, or a signal in between would end this process alone
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    toGroup(signal);
  });
}
process.once("disconnect", () => void end(1));

const child = spawn(command, args, { stdio: "inherit", detached: true });
child.once("error", (error) => {
  process.stderr.write(`runWatched: ${command} doesn't start: ${error.message}\n`);
  process.exit(127);
});
child.once("exit", (code, signal) => {
  void end(code ?? 128 + (signal === null ? 0 : constants.signals[signal]));
});

// The script can be gone before this module runs
if (process.connected === false) {
  void end(1);
}

export {};
