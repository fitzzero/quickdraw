// What an app does to its own process, and nobody else in quickdraw may do:
// read the files with settings, take a port or stdout, hear that it has to
// stop, and end. `start` and `startMcp` do it, and `build` never does.

import { once } from "node:events";
import type { Server } from "node:http";
import { Writable } from "node:stream";
import { errorText, type Logger } from "../../contract/logger";
import { describeError } from "../pipeline/metrics";
import { Refusal } from "./problems";

/** How long the end waits for the last lines to leave, and before them for what a refusal ends. */
const FLUSH_MS = 1_000;

/**
 * Reads the files with settings, the first one first. What is set already
 * stays, and a file that isn't there is no mistake. `DOTENV_CONFIG_PATH` takes
 * the place of all of them.
 */
export function readEnvFiles(files: readonly URL[] = []): void {
  const own = process.env.DOTENV_CONFIG_PATH ?? "";
  for (const file of own === "" ? files : [own]) {
    try {
      process.loadEnvFile(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }
}

/** Resolves with `work`, or after {@link FLUSH_MS} without it. */
async function forAMoment(work: Promise<unknown>): Promise<void> {
  const timeout = new Promise((resolve) => {
    setTimeout(resolve, FLUSH_MS);
  });
  await Promise.race([work, timeout]);
}

/** What has to end, by the name that the log has for it. */
type Ends = Readonly<Record<string, () => Promise<unknown>>>;

/**
 * Says why this process doesn't start, a line for each reason, and ends it.
 * What nobody saw coming has its stack beside it. What is open by then is in
 * `ends`. It has only a moment for its end: it may be what is broken.
 */
export async function refuse(logger: Logger, error: unknown, ends: Ends = {}): Promise<never> {
  if (error instanceof Refusal) {
    for (const reason of error.reasons) {
      logger.error(`${reason} — refusing to start`);
    }
  } else {
    logger.error(`${errorText(error)} — refusing to start`, { error: describeError(error) });
  }
  await forAMoment(endAll(logger, ends));
  return await exit(1);
}

/** Opens `port` on every address of this machine. Resolves with it, or with the one it got for 0. */
export async function listen(server: Server, port: number): Promise<number> {
  server.listen(port, "0.0.0.0");
  try {
    await once(server, "listening");
  } catch (error) {
    // Somebody else has it, or this user may not
    throw new Refusal([errorText(error)], { cause: error });
  }
  const address = server.address();
  return typeof address === "object" ? (address?.port ?? port) : port;
}

/**
 * Ends the process once the log is out, and what was written to `others`: a
 * pipe that is full takes the rest in the background.
 */
export async function exit(code: number, ...others: readonly Writable[]): Promise<never> {
  const written = [process.stdout, process.stderr, ...others].map(
    (stream) =>
      new Promise((resolve) => {
        stream.write("", resolve);
      }),
  );
  await forAMoment(Promise.all(written));
  process.exit(code);
}

/**
 * Resolves once a signal tells this process to stop. It hears only one: the
 * next does what it always did, and ends the process at once.
 */
export function toldToStop(logger: Logger): Promise<void> {
  return new Promise((resolve) => {
    const hear = (signal: NodeJS.Signals): void => {
      process.off("SIGTERM", hear);
      process.off("SIGINT", hear);
      logger.info(`${signal}: shutting down`);
      resolve();
    };
    process.on("SIGTERM", hear);
    process.on("SIGINT", hear);
  });
}

/** Ends one after the other, also when one of them fails. Resolves with whether none did. */
export async function endAll(logger: Logger, ends: Ends): Promise<boolean> {
  let isClean = true;
  for (const [what, end] of Object.entries(ends)) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- in this order, or something gets lost
      await end();
    } catch (error) {
      isClean = false;
      logger.error(`Closing ${what} failed`, { error: describeError(error) });
    }
  }
  return isClean;
}

/**
 * Takes stdout from everybody: what they write goes to stderr from now on.
 * The stream it gives back leads to where stdout did.
 */
export function takeStdout(): Writable {
  const { stdout, stderr } = process;
  const write = stdout.write.bind(stdout) as (text: string, done: () => void) => unknown;
  stdout.write = stderr.write.bind(stderr) as typeof stdout.write;
  // A client that is gone fails the stream below too, and that's where the session hears of it
  stdout.on("error", () => undefined);
  return new Writable({
    decodeStrings: false,
    write: (text: string, _encoding, done) => {
      write(text, done);
    },
  });
}
