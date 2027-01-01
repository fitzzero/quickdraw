// `browserTests` loads this into the web server's process, and into every one
// of Node's that it starts (`NODE_OPTIONS`). It ends with the run of the tests,
// at most a second later: when Playwright is killed, nobody is left to end it,
// and it would keep its port and its memory.
//
// `QD_BROWSER_PARENT_PID` is Playwright's process. It stays set, so that
// whatever this one starts looks at the same.

const parent = Number(process.env.QD_BROWSER_PARENT_PID ?? process.ppid);

function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // A process of somebody else's is there as well
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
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
