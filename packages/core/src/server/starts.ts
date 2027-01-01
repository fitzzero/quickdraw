// What the services of a server hold in memory (RFC 0003 section 3): each
// service's `onStart` opens it once per server and gives back the function
// that ends it, so whoever starts a server has nothing to remember.
//
// - `begin` runs every start at once, each in a unit of work of its own, a
//   microtask later: `createServer` has returned by then, so `qd.stream`,
//   `qd.rooms` and `qd.run` lead to this server and not to the one before;
// - until all have started, `ready` holds both transports back where they ask
//   who a caller is (`createServer`'s principal resolver);
// - `stop` ends each service that did start, once its start is done, also
//   when another one could not start;
// - what needs another service's start waits for it (`startOf`): all begin at
//   once, so the first of them runs before the last one has begun.
//
// And what they hear of a user who was thrown out (`disconnectListener`).

import { errorText, type Logger } from "../contract/logger";
import type { ServiceStart, ServiceStop, UserDisconnect } from "./context";
import type { Dispatcher } from "./dispatcher";
import { liveOf } from "./emit/live";
import { describeError } from "./pipeline/metrics";
import type { AnyService } from "./service";

/** The starts of one server's services. */
export interface Starts {
  /** Starts every service, a microtask later: once nothing in `createServer` can fail any more. */
  begin(): void;
  /**
   * Resolves once every service has started; rejects with the first one that
   * could not, by name. Never an unhandled rejection: the log has it.
   */
  readonly ready: Promise<void>;
  /** Ends every service that started, all at once; resolves when they are done, and never rejects. */
  stop(): Promise<void>;
}

/** What the starts run with. */
export interface StartSettings {
  /** The dispatcher's `run`. */
  readonly run: Dispatcher["run"];
  /** The database client handlers get. */
  readonly db: unknown;
  readonly logger: Logger;
}

const DETACHED = { detached: true } as const;

/** Runs one service's start; resolves with its end, or rejects with an error that names the service. */
async function startOne(
  name: string,
  onStart: ServiceStart,
  { run, db, logger }: StartSettings,
): Promise<ServiceStop | undefined> {
  try {
    const stop: unknown = await run(async (ctx) => await onStart({ db, ctx }), DETACHED);
    if (stop !== undefined && typeof stop !== "function") {
      throw new TypeError(
        "onStart must give back nothing, or the function that ends what it started",
      );
    }
    return stop as ServiceStop | undefined;
  } catch (error) {
    logger.error("onStart threw", {
      category: "quickdraw.server",
      service: name,
      error: describeError(error),
    });
    // Always a plain error: a refusal thrown by a start must not sign out the page that hears it.
    throw new Error(`${name} could not start: ${errorText(error)}`, { cause: error });
  }
}

/** Ends one service, once its start is done; nothing for one that did not start or gave no end. */
async function stopOne(
  name: string,
  started: Promise<ServiceStop | undefined>,
  { run, logger }: StartSettings,
): Promise<void> {
  const stop = await started.catch(() => undefined);
  if (stop === undefined) {
    return;
  }
  try {
    await run(async () => {
      await stop();
    }, DETACHED);
  } catch (error) {
    logger.error("The function onStart gave back threw", {
      category: "quickdraw.server",
      service: name,
      error: describeError(error),
    });
  }
}

/** The services of a dispatcher, by name. */
type Services = ReadonlyMap<string, AnyService>;

/** The starts of each server's services by name, by those services. */
const STARTS = new WeakMap<Services, ReadonlyMap<string, Promise<unknown>>>();

/**
 * The start of the service `name` of a server: it rejects when that service could not start.
 * `undefined` when nobody starts it: it has no `onStart`, or its dispatcher has no server.
 */
export function startOf(services: Services, name: string): Promise<unknown> | undefined {
  return STARTS.get(services)?.get(name);
}

/** The starts of a dispatcher's services, or `undefined` when none has an `onStart`: a server then waits for nothing. */
export function prepareStarts(
  { run, registry }: Pick<Dispatcher, "run" | "registry">,
  parts: Omit<StartSettings, "run">,
): Starts | undefined {
  const { services } = registry;
  const settings: StartSettings = { ...parts, run };
  const starting = [...services.values()].flatMap(({ name, onStart }) =>
    onStart === undefined ? [] : [{ name, onStart }],
  );
  if (starting.length === 0) {
    return undefined;
  }
  let begin = (): void => undefined;
  const begun = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const started = starting.map(({ name, onStart }) => ({
    name,
    start: begun.then(async () => await startOne(name, onStart, settings)),
  }));
  STARTS.set(services, new Map(started.map(({ name, start }) => [name, start])));
  const ready = Promise.all(started.map(async ({ start }) => await start)).then(() => undefined);
  ready.catch(() => undefined);
  return Object.freeze({
    begin,
    ready,
    async stop() {
      await Promise.all(started.map(({ name, start }) => stopOne(name, start, settings)));
    },
  });
}

/**
 * Tells every service's `onDisconnectUser` whose sockets were ended, each in
 * a detached unit of work of its own; what one throws is logged, and the
 * others still run. The server's `close()` waits for them. `undefined` when
 * no service has one.
 */
export function disconnectListener(
  dispatcher: Dispatcher,
  logger: Logger,
): ((gone: UserDisconnect) => void) | undefined {
  const hooks = [...dispatcher.registry.services.values()].flatMap(({ name, onDisconnectUser }) =>
    onDisconnectUser === undefined ? [] : [{ name, onDisconnectUser }],
  );
  if (hooks.length === 0) {
    return undefined;
  }
  const live = liveOf(dispatcher);
  return (gone) => {
    for (const { name, onDisconnectUser } of hooks) {
      const ran = dispatcher
        .run(async (ctx) => {
          await onDisconnectUser(gone, ctx);
        }, DETACHED)
        .catch((error: unknown) => {
          logger.error("onDisconnectUser threw", {
            category: "quickdraw.server",
            service: name,
            userId: gone.userId,
            error: describeError(error),
          });
        });
      live?.track(ran);
    }
  };
}
