// The process between a script and the command that it runs with `runWatched`.
// It's outside the script's group of processes, and its command leads a group
// of its own. The system closes the channel to the script however that ends,
// also by a `SIGKILL`, and then the whole group ends: builds start programs
// that aren't Node's, so nothing inside them could look (as `watchdog.ts` does).

import { spawn } from "node:child_process";
import { constants } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

/** How long the group has to end by itself. */
const GRACE_MS = 3000;

const [command = "", ...args] = process.argv.slice(2);
let isEnding = false;

/** Tells the command and all that it started. False once nobody is left. */
function toGroup(signal: NodeJS.Signals | 0): boolean {
  try {
    return child.pid !== undefined && process.kill(-child.pid, signal);
  } catch {
    return false;
  }
}

async function end(): Promise<void> {
  isEnding = true;
  toGroup("SIGTERM");
  for (let waited = 0; waited < GRACE_MS && toGroup(0); waited += 50) {
    await sleep(50);
  }
  toGroup("SIGKILL");
  process.exit(1);
}

// Before the command starts, or a signal in between would end this process alone
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    toGroup(signal);
  });
}
process.once("disconnect", () => void end());

const child = spawn(command, args, { stdio: "inherit", detached: true });
child.once("error", (error) => {
  process.stderr.write(`runWatched: ${command} doesn't start: ${error.message}\n`);
  process.exit(127);
});
child.once("exit", (code, signal) => {
  if (!isEnding) {
    process.exit(code ?? 128 + (signal === null ? 0 : constants.signals[signal]));
  }
});

// The script can be gone before this module runs
if (process.connected === false) {
  void end();
}

export {};
