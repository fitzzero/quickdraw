// What a test sees of the server's log.

import { inspect } from "node:util";
import type { Logger } from "../../contract/logger";

const silent = (): void => undefined;

/** Errors alone: what a test provokes on purpose is refused before a service runs. */
export const quietLogger: Logger = {
  debug: silent,
  info: silent,
  warn: silent,
  error: (message, meta) => {
    process.stderr.write(`[API] ${message}${meta === undefined ? "" : ` ${inspect(meta)}`}\n`);
  },
  child: () => quietLogger,
};
