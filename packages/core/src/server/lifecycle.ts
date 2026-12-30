// The parts of `createServer` that outlive one call (RFC 0003 section 3): the
// calls in flight `close()` waits for, the one shutdown however often
// `close()` is called, the opt-in signal handlers, and the opt-in event-loop
// stall watchdog (`observability/stallWatchdog.ts`) and statistics
// (`observability/callStats.ts`).

import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Logger } from "../contract/logger";
import { startTrackedModelsCheck } from "./access/trackedModels";
import {
  callerGrantsOf,
  createCaller,
  setCallerGrants,
  type Caller,
  type CallerGrants,
} from "./caller";
import { DEFAULT_CLUSTER_TIMEOUT_MS, within } from "./cluster/acks";
import type { ContractOfServices, Dispatcher, PrincipalOfServices } from "./dispatcher";
import {
  stallWatchdogSettings,
  startStallWatchdog,
  type StallWatchdog,
  type StallWatchdogOptions,
} from "./observability/stallWatchdog";
import type { CallRecord } from "./pipeline/metrics";
import type { AnyService } from "./service";
import type { DisconnectUserOptions, SocketServer } from "./transports/socketServer";

export type { StallWatchdogOptions };
// `createServer` takes them from here, within its import budget.
export {
  prepareCallStats,
  type CallStatsOptions,
  type ServerCallStats,
} from "./observability/callStats";
export { disconnectListener, prepareStarts, type Starts } from "./starts";

/** Watches `SIGTERM` and `SIGINT` until the server closes; returns the function that stops watching. */
export function watchSignals(close: () => Promise<void>, logger: Logger): () => void {
  const onSignal = (signal: NodeJS.Signals): void => {
    logger.info(`Received ${signal}; closing the quickdraw server`, {
      category: "quickdraw.server",
    });
    close().catch((error: unknown) => {
      logger.error("Closing the quickdraw server failed", {
        category: "quickdraw.server",
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);
  return () => {
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
  };
}

/** The servers {@link guardUpgradeSockets} watches, so one shared by two setups is watched once. */
const GUARDED_UPGRADE_SERVERS = new WeakSet<HttpServer>();
/** The upgrade sockets given an `"error"` listener already. */
const GUARDED_UPGRADE_SOCKETS = new WeakSet<object>();

/** An upgrade's socket, as far as the guard needs it (a `Duplex`). */
interface UpgradeSocket {
  on(event: "error", listener: (error: Error) => void): unknown;
}

/**
 * Gives every socket `httpServer` hands an `"upgrade"` listener an
 * `"error"` listener, which logs at debug. Returns the function that stops,
 * once `close()` runs or the start fails.
 *
 * Defense in depth for GHSA-v775-f652-7rv6 (CVE-2026-137200): with
 * `engine.io < 6.6.12`, which an app's lockfile may still resolve
 * (`socket.io` is a peer dependency), an `Upgrade: websocket` request to a
 * path other than Socket.IO's, reset before engine.io's 1,000 ms destroy
 * timer, emits `"error"` on a socket nothing listens on and crashes the
 * process. Keep it after upgrading: it costs one listener per upgrade. It
 * never writes to or destroys the socket: engine.io (or `ws`) owns
 * Socket.IO's upgrades, and its timer closes the others.
 */
export function guardUpgradeSockets(httpServer: HttpServer, logger: Logger): () => void {
  if (GUARDED_UPGRADE_SERVERS.has(httpServer)) {
    return () => undefined;
  }
  GUARDED_UPGRADE_SERVERS.add(httpServer);
  const onUpgrade = (_req: IncomingMessage, socket: UpgradeSocket): void => {
    if (GUARDED_UPGRADE_SOCKETS.has(socket)) {
      return;
    }
    GUARDED_UPGRADE_SOCKETS.add(socket);
    socket.on("error", (error: Error) => {
      logger.debug("Ignored error on HTTP upgrade socket", {
        category: "quickdraw.server",
        error: error.message,
      });
    });
  };
  httpServer.on("upgrade", onUpgrade);
  let stopped = false;
  return () => {
    if (stopped) {
      return;
    }
    stopped = true;
    httpServer.off("upgrade", onUpgrade);
    GUARDED_UPGRADE_SERVERS.delete(httpServer);
  };
}

/** A dispatcher whose calls in flight can be awaited. */
export interface TrackedDispatcher<S extends readonly AnyService[]> {
  readonly dispatcher: Dispatcher<S>;
  /** Resolves once no call is in flight. */
  idle(): Promise<void>;
  /**
   * Makes the in-process callers of both dispatchers, the tracked one and
   * the one it wraps (and `qd.caller` through either), load the grants of a
   * principal that carries none through `grants`.
   */
  loadGrantsWith(grants: CallerGrants): void;
}

/**
 * Counts the calls in flight through `dispatcher`, the transports' and the
 * in-process caller's alike, so `close()` can wait for them. Its caller loads
 * grants once `loadGrantsWith` gave it where from.
 */
export function trackCalls<S extends readonly AnyService[]>(
  dispatcher: Dispatcher<S>,
): TrackedDispatcher<S> {
  const running = new Set<Promise<unknown>>();
  const call: Dispatcher<S>["call"] = (request) => {
    const result = dispatcher.call(request);
    running.add(result);
    const done = (): void => {
      running.delete(result);
    };
    void result.then(done, done);
    return result;
  };
  const tracked: Dispatcher<S> = Object.freeze({
    ...dispatcher,
    call,
    caller: (principal: PrincipalOfServices<S> | null) =>
      createCaller(() => call, principal, {
        grants: () => callerGrantsOf(tracked),
      }) as Caller<ContractOfServices<S>>,
  });
  return {
    dispatcher: tracked,
    async idle() {
      while (running.size > 0) {
        await Promise.allSettled([...running]);
      }
    },
    loadGrantsWith(grants) {
      setCallerGrants(tracked, grants);
      setCallerGrants(dispatcher, grants);
    },
  };
}

/** The server's `close`, and what else stops when it runs. */
export interface Closer {
  /** One shutdown, however often it is called. */
  readonly close: () => Promise<void>;
  /** Adds something to stop once the services have ended: the watchdog, the probes. */
  readonly onClose: (stop: () => void) => void;
  /**
   * Adds something to stop as the shutdown begins, before it waits for
   * anything: the signal handlers, so a second Ctrl+C ends a server that hangs.
   */
  readonly onClosing: (stop: () => void) => void;
}

/** What a closing server lets settle before Socket.IO closes. */
export interface Departure {
  /**
   * Ends what the services started, while their pages are still connected;
   * `undefined` when there is nothing to end. Waited for until the
   * shutdown's one limit is up.
   */
  readonly services?: (() => Promise<void>) | undefined;
  /** Resolves once the live data's work in flight settled (a room's presence read from every node). */
  readonly drain: () => Promise<void>;
  /** How long it is waited for at most: `cluster.timeoutMs`. Default 1,000. */
  readonly timeoutMs?: number;
}

/** The server's `close`: one shutdown, however often it is called. */
export function closer(
  sockets: SocketServer,
  httpServer: HttpServer,
  idle: () => Promise<void>,
  timeoutMs: number,
  departure?: Departure,
): Closer {
  let closing: Promise<void> | undefined;
  const first: (() => void)[] = [];
  const stops: (() => void)[] = [];
  const shutdown = async (): Promise<void> => {
    for (const stop of first) {
      stop();
    }
    let expire = (): void => undefined;
    const expired = new Promise<void>((resolve) => {
      expire = resolve;
    });
    const timer = setTimeout(() => {
      // It stops listening too: a request that came in after this, before `io.close()` closes the
      // server, could hang and hold `close()` for ever. Closing it a second time does no harm.
      httpServer.close();
      httpServer.closeAllConnections();
      expire();
    }, timeoutMs);
    try {
      // What the services hold in memory matters most, and whoever stops the process may not wait
      // long; what they send now still reaches their pages.
      if (departure?.services !== undefined) {
        await Promise.race([departure.services(), expired]);
      }
      for (const stop of stops) {
        stop();
      }
      // This node's sockets go first, while a cluster adapter still reaches the
      // other nodes: each app room a socket was in asks them whether its user
      // is still there and tells them it left, which settles (bounded) before
      // the adapter closes, instead of waiting out its `requestsTimeout`. Each
      // socket's connection is closed, as `io.close()` closes them, rather than
      // disconnected: a client told "io server disconnect" would not reconnect
      // (to another node, in a rolling deploy).
      for (const socket of sockets.io.sockets.sockets.values()) {
        socket.conn.close();
      }
      if (departure !== undefined) {
        const bound = departure.timeoutMs ?? DEFAULT_CLUSTER_TIMEOUT_MS;
        await within(departure.drain(), bound).catch(() => undefined);
      }
      // Closes `httpServer` once its requests end, while the calls still
      // running finish: a mutation runs to its end.
      await Promise.all([sockets.io.close(), Promise.race([idle(), expired])]);
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    close: () => (closing ??= shutdown()),
    onClose: (stop) => {
      stops.push(stop);
    },
    onClosing: (stop) => {
      first.push(stop);
    },
  };
}

/** The stall watchdog `createServer({ stallWatchdog })` asked for, wired to the dispatcher's records. */
export interface ServerWatchdog<O> {
  /** `options` with an `onCall` that gives the watchdog every record first, then the app's `onCall`. */
  readonly options: O;
  /** Starts sampling, once the server is built; `undefined` when the watchdog is off. */
  readonly start: ((logger: Logger) => StallWatchdog) | undefined;
}

/**
 * Checks the `stallWatchdog` option at once (a bad one throws before anything
 * starts) and routes the completion records to the watchdog started later.
 */
export function prepareWatchdog<O extends { readonly onCall?: (record: CallRecord) => void }>(
  options: O,
  option: boolean | StallWatchdogOptions | undefined,
): ServerWatchdog<O> {
  const settings = stallWatchdogSettings(option);
  if (settings === undefined) {
    return { options, start: undefined };
  }
  let watchdog: StallWatchdog | undefined;
  const { onCall } = options;
  return {
    options: {
      ...options,
      onCall: (record: CallRecord) => {
        watchdog?.observe(record);
        onCall?.(record);
      },
    },
    start: (logger) => {
      watchdog = startStallWatchdog(settings, logger);
      return watchdog;
    },
  };
}

/** `server.access.disconnectUser`. */
export type DisconnectUser = (userId: string, options?: DisconnectUserOptions) => number;

/** `access.disconnectUser` of each server, by its dispatcher, for `qd.disconnectUser`. */
const DISCONNECTS = new WeakMap<object, DisconnectUser>();

/** Keeps a server's `access.disconnectUser` beside its dispatcher. */
export function setDisconnectUser(dispatcher: object, disconnect: DisconnectUser): void {
  DISCONNECTS.set(dispatcher, disconnect);
}

/** The `access.disconnectUser` of the server `dispatcher` belongs to, or `undefined` when it has none. */
export function disconnectUserOf(dispatcher: object | undefined): DisconnectUser | undefined {
  return dispatcher === undefined ? undefined : DISCONNECTS.get(dispatcher);
}

/** The checks each server started at start, by the server's dispatcher, which a test app awaits. */
const STARTUP_CHECKS = new WeakMap<object, Promise<void>>();

/**
 * Starts the checks `createServer` makes at start, in the background since
 * it starts synchronously: that every model access depends on is tracked
 * (`access/trackedModels.ts`). They are kept by `dispatcher`, the server's,
 * for {@link startupChecksOf}.
 */
export function startStartupChecks(
  dispatcher: Pick<Dispatcher, "registry">,
  options: Parameters<typeof startTrackedModelsCheck>[1],
  logger: Logger,
): void {
  STARTUP_CHECKS.set(dispatcher, startTrackedModelsCheck(dispatcher.registry, options, logger));
}

/**
 * The checks `server` started at start: resolved once they are done, or
 * rejected with the `DevWarningError` of a strict test app. `createTestApp`
 * awaits them; an app need not.
 */
export function startupChecksOf(server: { readonly dispatcher: object }): Promise<void> {
  return STARTUP_CHECKS.get(server.dispatcher) ?? Promise.resolve();
}
