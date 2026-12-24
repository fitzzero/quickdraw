import { setTimeout as wait } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/** This process's memory, measured after a forced garbage collection, which needs no flag on the command line. */

setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;

/** The memory the process holds once what can be collected was, in bytes. */
export async function settledMemory(): Promise<number> {
  collectGarbage();
  await wait(50);
  collectGarbage();
  return process.memoryUsage.rss();
}

/** Watches the process's memory until the returned function reads its peak, in bytes. */
export function watchPeak(): () => number {
  let peak = process.memoryUsage.rss();
  const sample = (): void => {
    peak = Math.max(peak, process.memoryUsage.rss());
  };
  const timer = setInterval(sample, 5);
  return () => {
    clearInterval(timer);
    sample();
    return peak;
  };
}
