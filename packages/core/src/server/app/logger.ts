// The log of a server that `defineApp` starts, on stdout: in production a JSON
// line for each entry, with the `severity` that Google Cloud Logging sorts by,
// and everywhere else one line that a person can read. The template had
// winston for this, which has to be set up again once the files with settings
// are read. This one reads its settings with each line, so it can be made as
// a module is loaded.
//
// JSON has no words for an error: winston wrote `{}` for one among an entry's
// fields. Here it becomes its name, text, code and stack, and one of Prisma's
// only what shows no values (`describeError`).

import { styleText } from "node:util";
import type { Logger, LogLevel } from "../../contract/logger";
import { describeError } from "../pipeline/metrics";

type Fields = Readonly<Record<string, unknown>>;

const LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

/** Google Cloud Logging's words for the levels. */
const SEVERITY = { debug: "DEBUG", info: "INFO", warn: "WARNING", error: "ERROR" } as const;
const COLOR = { debug: "blue", info: "green", warn: "yellow", error: "red" } as const;

/** Whether `LOG_LEVEL` lets `level` through. Without it, or with a word that is none, that's `info` and up. */
function isWritten(level: LogLevel): boolean {
  const set = (process.env.LOG_LEVEL ?? "").trim().toLowerCase();
  const lowest = LEVELS.find((known) => known === set) ?? "info";
  return LEVELS.indexOf(level) >= LEVELS.indexOf(lowest);
}

/** `2026-12-30 09:05:07`, in this computer's own time. */
function timeOf(now: Date): string {
  const two = (value: number): string => String(value).padStart(2, "0");
  const date = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join("-");
  return `${date} ${[now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join(":")}`;
}

/** `value` as JSON, with what is worth knowing of an error, a bigint as text, and `[Circular]` for a ring. */
function stringify(value: object): string {
  /** The objects around the one that is written now, each as it came and as it is written. */
  const around: { readonly own: unknown; readonly written: unknown }[] = [];
  return JSON.stringify(value, function replace(this: Fields, key: string, inner: unknown) {
    const own = this[key];
    if (typeof own === "bigint") {
      return String(own);
    }
    const written = own instanceof Error ? describeError(own) : inner;
    if (typeof written !== "object" || written === null) {
      return written;
    }
    while (around.length > 0 && around.at(-1)?.written !== this) {
      around.pop();
    }
    if (around.some((outer) => outer.own === own)) {
      return "[Circular]";
    }
    around.push({ own, written });
    return written;
  });
}

/** `value` as text: anything that isn't a primitive or a function as JSON. */
function textOf(value: unknown): string {
  return typeof value === "object" && value !== null ? stringify(value) : String(value);
}

/** What `error` says. Anything can be thrown, also what can't be made text. */
function reasonOf(error: unknown): string {
  try {
    return String(error);
  } catch {
    return "an error without a text";
  }
}

/** An error in the place of the fields, as `.catch((error) => logger.error("Failed", error))` has it, is one of them. */
function fieldsOf(given: Fields | undefined): Fields | undefined {
  return given instanceof Error ? { error: given } : given;
}

/** One entry of the log, in the form that `NODE_ENV` asks for. */
function entryOf(level: LogLevel, message: string, rest: Fields, stream: NodeJS.WriteStream) {
  const timestamp = timeOf(new Date());
  if (process.env.NODE_ENV === "production") {
    const own = { severity: SEVERITY[level], timestamp, level, message };
    // First, so they stand in front, and last, so no field takes their place
    return stringify(Object.assign({}, own, rest, own));
  }
  const shown = styleText(COLOR[level], level, { stream });
  const extras = Object.keys(rest).length === 0 ? "" : ` ${stringify(rest)}`;
  return `${timestamp} [${shown}]: ${message}${extras}`;
}

/** The line of an entry. What can't be written is said in its place: whoever logs must never hear of it. */
function lineOf(
  level: LogLevel,
  message: string,
  { always, given }: { readonly always: Fields | undefined; readonly given: Fields | undefined },
  stream: NodeJS.WriteStream,
): string {
  let text = "";
  try {
    text = textOf(message);
    // Reading a field can throw as well
    const { message: more, ...rest } = { ...always, ...fieldsOf(given) };
    if (more !== undefined) {
      // A field of that name stands behind the text, as winston has it, so nothing is lost
      text = `${text} ${textOf(more)}`;
    }
    return entryOf(level, text, rest, stream);
  } catch (error) {
    return entryOf(level, text, { unwritten: reasonOf(error) }, stream);
  }
}

/** Where a logger keeps what it puts into each of its lines. */
const FIELDS = Symbol("fields");

interface ServerLogger extends Logger {
  readonly [FIELDS]: Fields;
}

/** Writes at `level`, with the fields of the logger it is called on, and with none when it's called on its own. */
function at(level: LogLevel) {
  return function write(this: ServerLogger | undefined, message: string, fields?: Fields): void {
    if (!isWritten(level)) {
      return;
    }
    // An MCP server speaks its protocol on stdout
    const stream = process.env.MCP_MODE === "true" ? process.stderr : process.stdout;
    stream.write(`${lineOf(level, message, { always: this?.[FIELDS], given: fields }, stream)}\n`);
  };
}

/**
 * The log of a server: JSON lines with `severity` under
 * `NODE_ENV=production`, else one readable line for each entry, on stdout.
 * With `MCP_MODE=true` all of it goes to stderr. `LOG_LEVEL` (`debug`,
 * `info`, `warn`, `error`; default `info`) says what is written. All three are
 * read with each line. `child({ service })` puts its fields into each line.
 *
 * An `Error` among the fields becomes its name, text, code and stack, and one
 * of Prisma's only what shows no values. One in the place of the fields is
 * their `error`. No line throws: one that can't be written has its text, and
 * says why in `unwritten`. `quickdraw-stats` reads both forms.
 *
 * @example
 * export const logger = createServerLogger();
 * logger.error("The mail didn't go out", { userId, error });
 */
export function createServerLogger(): Logger {
  const logger: ServerLogger = {
    [FIELDS]: {},
    debug: at("debug"),
    info: at("info"),
    warn: at("warn"),
    error: at("error"),
    // A child has its parent's own functions, as winston's has: a test that
    // listens in on the app's logger (`vi.spyOn(logger, "error")`) hears the
    // loggers of its services too
    child(more) {
      const fields = { value: { ...this[FIELDS], ...fieldsOf(more) } };
      return Object.create(this, { [FIELDS]: fields }) as ServerLogger;
    },
  };
  return logger;
}
