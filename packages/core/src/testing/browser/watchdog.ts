// `browserTests` loads this into the web server's process, and into every one
// of Node's that it starts (`NODE_OPTIONS`). It ends with the run of the tests,
// at most a second later: when Playwright is killed, nobody is left to end it,
// and it would keep its port and its memory.
//
// `QD_BROWSER_PARENT_PID` is Playwright's process. It stays set, so that
// whatever this one starts looks at the same.

import { readFileSync } from "node:fs";

const parent = Number(process.env.QD_BROWSER_PARENT_PID ?? process.ppid);
// Another process than Playwright may end while the tests go on, a launcher for example
const isItsChild = process.ppid === parent;

/**
 * Whether it has ended, and nobody has asked how. Signal 0 finds it all the same, and in many
 * a container it stays like that, since the first process there never asks.
 */
function isZombie(pid: number): boolean {
  try {
    return /^State:\s+Z/mu.test(readFileSync(`/proc/${String(pid)}/status`, "utf8"));
  } catch {
    // Only Linux has this file
    return false;
  }
}

function isGone(pid: number): boolean {
  // The system gives an orphan another parent at once
  if (isItsChild && process.ppid !== pid) {
    return true;
  }
  try {
    process.kill(pid, 0);
  } catch (error) {
    // A process of somebody else's is there as well
    if ((error as NodeJS.ErrnoException).code === "ESRCH") {
      return true;
    }
  }
  return isZombie(pid);
}

function look(): void {
  if (isGone(parent)) {
    process.exit(1);
  }
}

// 0 and less are whole groups of processes
if (Number.isInteger(parent) && parent > 0) {
  look();
  setInterval(look, 1000).unref();
}

export {};
