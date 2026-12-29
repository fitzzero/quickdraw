// The app's logger, which may throw at whoever logs: Winston does when a
// `printf` format stumbles over one entry, pino when its transport is gone.
// The server logs in timers, in promises nobody waits for and halfway through
// a change of its own state, where an error ends the process or leaves the
// state half changed. So the logger is wrapped once, where it enters
// (`createServer({ logger })` and every other option that takes one), and no
// line that logs has to think of it.
//
// `ctx.log` is a child of the app's logger, and an app may call more on it
// than the five methods of `Logger`: Winston's `http`, pino's `level`. Those
// five are guarded; everything else is the logger's own, passed on as it is.
// That takes a proxy, whose target is not the logger itself: a proxy has to
// show a read-only member of its target unchanged, so a frozen logger could
// not be guarded, nor the `write` of a Winston child called.
//
// Cost: none that shows on a call over a socket (`bench/micro/dispatch.mts`),
// because the framework's own lines, one for each call, go past the proxy
// (`guardOwn`). With it they took 5 microseconds a call. A line that an app
// logs through `ctx.log` takes some 2 microseconds more than its logger does.

import { consoleLogger, type Logger } from "../../contract/logger";
import { describeError } from "../pipeline/metrics";

// Whoever takes an app's logger needs both, and some have no import to spare.
export type { Logger };

/** How often the console says that a logger throws: it may throw at every entry. */
const TELL_EVERY_MS = 60_000;

/** Told of what a logger threw, and of the entry's message (the first argument). */
type Fault = (error: unknown, entry: unknown) => void;

/**
 * Says on the console that the app's logger threw, at most once a minute:
 * there is nowhere else to say it. It names the entry by its message alone,
 * since the logger may hide some of the entry's fields.
 */
function createFault(): Fault {
  let toldAt = -Infinity;
  return (error, entry) => {
    const now = performance.now();
    if (now - toldAt < TELL_EVERY_MS) {
      return;
    }
    toldAt = now;
    try {
      consoleLogger.error(
        "The app's logger threw, so its log may lack this entry and others; the server goes on",
        {
          category: "quickdraw.logger",
          ...(typeof entry === "string" ? { entry } : {}),
          error: describeError(error),
        },
      );
    } catch {
      // The console threw too.
    }
  };
}

/** What stands behind a guarded logger. */
interface Held {
  readonly logger: Logger;
  readonly fault: Fault;
}

/** One of the four levels' methods: it returns what the logger's own does, and never throws. */
function guardedLevel(
  { logger, fault }: Held,
  level: "debug" | "info" | "warn" | "error",
  guarded: unknown,
): (...entry: unknown[]) => unknown {
  return (...entry) => {
    try {
      const done: unknown = Reflect.apply(logger[level], logger, entry);
      // A rejection nobody hears ends the process too. Only a real promise is asked: a database
      // client's query would run once somebody calls its `then`.
      if (done instanceof Promise) {
        done.catch((error: unknown) => fault(error, entry[0]));
      }
      // Winston's returns the logger, for the next call.
      return done === logger ? guarded : done;
    } catch (error) {
      fault(error, entry[0]);
      return undefined;
    }
  };
}

/** `child`: a guarded child, or the guarded logger itself when the app's cannot make one. */
function guardedChild({ logger, fault }: Held, guarded: Logger): (...options: unknown[]) => Logger {
  return (...options) => {
    try {
      const child = (Reflect.apply(logger.child, logger, options) as Logger | undefined) ?? logger;
      return child === logger ? guarded : guard({ logger: child, fault });
    } catch (error) {
      fault(error, "child");
      return guarded;
    }
  };
}

const TRAPS: ProxyHandler<Held> = {
  get(held, key, guarded: Logger) {
    switch (key) {
      case "debug":
      case "info":
      case "warn":
      case "error":
        return guardedLevel(held, key, guarded);
      case "child":
        return guardedChild(held, guarded);
      default: {
        // Read and called on the logger itself: its private fields are not the proxy's.
        const member: unknown = Reflect.get(held.logger, key);
        return typeof member === "function" ? member.bind(held.logger) : member;
      }
    }
  },
  set: ({ logger }, key, value) => Reflect.set(logger, key, value),
  has: ({ logger }, key) => Reflect.has(logger, key),
  getPrototypeOf: ({ logger }) => Reflect.getPrototypeOf(logger),
  ownKeys: ({ logger }) => Reflect.ownKeys(logger),
  getOwnPropertyDescriptor({ logger }, key) {
    const own = Reflect.getOwnPropertyDescriptor(logger, key);
    // A proxy may not call a member read-only for good that its target lacks.
    return own === undefined ? undefined : { ...own, configurable: true };
  },
};

function guard(held: Held): Logger {
  return new Proxy(held, TRAPS) as unknown as Logger;
}

const METHODS = ["debug", "info", "warn", "error", "child"] as const;

/**
 * The guarded logger that the framework itself calls: its five methods are
 * members of it, and only what else an app asks of it goes to the proxy
 * behind them.
 */
function guardOwn(held: Held): Logger {
  const proxy = guard(held);
  const own = Object.create(proxy) as Logger;
  for (const method of METHODS) {
    const value: unknown = Reflect.get(proxy, method, own);
    Object.defineProperty(own, method, { value, enumerable: true });
  }
  return own;
}

/** Each logger's guarded one, so that one given in several places is told of once a minute, not once for each. */
const GUARDED = new WeakMap<Logger, Logger>();

/**
 * `logger` (default: the console) as the framework calls it, and hands it to
 * the app as `ctx.log`: `debug`, `info`, `warn`, `error` and `child` never
 * throw, nor does a promise they return go unheard. What they throw is said
 * on the console, at most once a minute. Every other member is the logger's
 * own.
 */
export function guardLogger(logger: Logger | undefined): Logger {
  const given = logger ?? consoleLogger;
  let guarded = GUARDED.get(given);
  if (guarded === undefined) {
    guarded = guardOwn({ logger: given, fault: createFault() });
    GUARDED.set(given, guarded);
    // One that is guarded already stays as it is.
    GUARDED.set(guarded, guarded);
  }
  return guarded;
}
