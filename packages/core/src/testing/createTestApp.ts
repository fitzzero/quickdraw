// `createTestApp` (RFC 0003 section 13): the app's real server on a free
// port, with an `authenticate` that trusts the principal a test connects as
// (its grants loaded by `auth.loadServiceAccess` when it carries none, for
// sockets and `as(principal)` alike), an in-process caller that can also
// call as an HTTP or MCP call would (`as(principal, { transport, mcp })`),
// and a recorder of every frame the server sends (`frames.ts`). Its
// dispatcher becomes the current one of the `initQuickdraw` instance that
// defined the services, so `qd.stream`, `qd.presence` and `qd.run` reach
// it. While it runs, `expectBudget` measures it (`instrument.ts`), and
// `strictWarnings` makes the development warnings of its method calls
// throw, and a warning raised at start (`tiered-field-in-output`,
// `resolver-without-reads`, `channel-without-requires`, or
// `untracked-access-model`, which `createServer` checks in the background
// and this awaits) fails its start, as a service whose `onStart` throws does;
// `close()` ends both. It replaces 4.1's
// `createTestServer` and `connectAsUser` (4.1 `src/server/testing.ts:62-130`),
// which took a fixed port counter and authenticated by a bare user id.

import type { AddressInfo } from "node:net";
import type { HelloFrame } from "../protocol/version";
import type { Caller } from "../server/caller";
import {
  createServer,
  startupChecksOf,
  type QuickdrawServer,
  type ServerOptions,
} from "../server/createServer";
import type {
  ContractOfServices,
  McpContextOfServices,
  PrincipalOfServices,
} from "../server/dispatcher";
import { runtimeOf, type AnyService } from "../server/service";
import { isPrincipal, type ServerAuth } from "../server/transports/auth";
import { recordFrames, type FrameRecorder } from "./frames";
import {
  instrumentOptions,
  measuredCaller,
  meterServer,
  quietLogger,
  type InstrumentedOptions,
  type MeasuredCallerSettings,
} from "./instrument";
import { connectV5, socketCaller, type ClientSocket } from "./socket";

/**
 * Makes `dispatcher` the current one of every `initQuickdraw` instance that
 * defined one of `services`, as that instance's own `createServer` would:
 * `qd.stream(...).push`, `qd.presence`, `qd.run` and `qd.caller` then go
 * through the test app. The last app created wins.
 */
function adoptDispatcher(services: readonly AnyService[], dispatcher: object): void {
  const runtimes = new Set(services.map((service) => runtimeOf(service)));
  for (const runtime of runtimes) {
    runtime?.adopt?.(dispatcher);
  }
}

type Call = QuickdrawServer["dispatcher"]["call"];

/**
 * `call`, with the grants `load` gives a principal that carries none, at
 * each call: what `createServer`'s principal resolver does for a socket's
 * handshake and an HTTP call.
 */
function withGrants(call: Call, load: ServerAuth["loadServiceAccess"]): Call {
  if (load === undefined) {
    return call;
  }
  return async (request) => {
    const { principal } = request;
    if (
      principal === null ||
      (principal.serviceAccess !== undefined && principal.serviceAccess !== null)
    ) {
      return await call(request);
    }
    const serviceAccess = (await load(principal.userId)) ?? {};
    return await call({ ...request, principal: { ...principal, serviceAccess } });
  };
}

/**
 * Options of {@link createTestApp}: the server's, and `strictWarnings`.
 * Without `auth.authenticate` a socket acts as the `principal` it connects
 * with; the rate limiter is off unless `rateLimit` is given; the logger
 * prints warnings and errors only.
 */
export type TestAppOptions<S extends readonly AnyService[]> = ServerOptions<S> &
  Pick<InstrumentedOptions, "strictWarnings">;

/**
 * How `app.as(principal, options)` calls: as which transport, and with which
 * `ctx.mcp`, so a guard that reads either is tested in process. `M` is the
 * type of `ctx.mcp`: the app's `QuickdrawTypes["mcp"]`, or `McpContext` when
 * it declares none.
 */
export interface TestCallerOptions<M> {
  /**
   * The transport the calls arrive as, which handlers read as
   * `ctx.transport`: `"internal"` (the default), `"http"` or `"mcp"`. The
   * calls have no connection, so no concurrency lane caps them. A socket's
   * call is `app.connect`'s, over a real socket.
   */
  readonly transport?: "internal" | "http" | "mcp";
  /**
   * The calls' `ctx.mcp`: the fields the MCP bridge's `context` hook would
   * give them, typed by the app's `QuickdrawTypes["mcp"]`. With
   * `transport: "mcp"` they are an MCP tool call's; with the default
   * transport, the calls an MCP call makes through `ctx.services`. Bound
   * arguments and the registry's `principal` and `context` hooks belong to
   * the MCP registry: test those through `registry.callMethod`.
   */
  readonly mcp?: M;
}

const IN_PROCESS_TRANSPORTS: ReadonlySet<unknown> = new Set(["internal", "http", "mcp"]);

/** `options`, checked: a socket's transport, or `mcp` that is not an object, is a `TypeError`. */
function checkCallerOptions(
  options: TestCallerOptions<unknown> | undefined,
): MeasuredCallerSettings {
  if (options === undefined) {
    return {};
  }
  if (options.transport !== undefined && !IN_PROCESS_TRANSPORTS.has(options.transport)) {
    throw new TypeError(
      `app.as: transport is "internal", "http" or "mcp", not ${JSON.stringify(options.transport)}; a socket's call is app.connect's`,
    );
  }
  if (options.mcp !== undefined && (typeof options.mcp !== "object" || options.mcp === null)) {
    throw new TypeError("app.as: mcp must be an object, the fields of ctx.mcp");
  }
  return options as MeasuredCallerSettings;
}

/** A socket connected to the test app. */
export interface TestConnection<S extends readonly AnyService[] = readonly AnyService[]> {
  /** The raw Socket.IO client socket, for frames `call` does not cover. */
  readonly socket: ClientSocket;
  /** The server's `qd:hello`. */
  readonly hello: HelloFrame;
  /**
   * Calls methods over this socket, typed like `as(principal)`:
   * `call.taskService.get(input)` resolves with the data or rejects with the
   * call's `QuickdrawError`. Aborting `options.signal` sends `qd:cancel`.
   */
  readonly call: Caller<ContractOfServices<S>>;
  /** Disconnects the socket. */
  close(): void;
}

/** The running test app. */
export interface TestApp<S extends readonly AnyService[] = readonly AnyService[]> {
  /** The server's URL, `http://127.0.0.1:{port}`. */
  readonly url: string;
  readonly server: QuickdrawServer<S>;
  /**
   * Every frame the server sent any socket since the app started (or since
   * `frames.clear()`), with the socket, its user and the time:
   * `app.frames({ event: "qd:e", userId })`, `app.frames.waitFor(match)`.
   */
  readonly frames: FrameRecorder;
  /**
   * A typed in-process caller acting as `principal` (`null` for anonymous).
   * Its calls' completion records carry their reply's size as JSON, as an
   * HTTP call's do, so `expectBudget` sees their bytes. A principal that
   * carries no `serviceAccess` gets its grants from the server's
   * `auth.loadServiceAccess` at every call, as an HTTP call's and a
   * socket's principal do, so in-process and socket calls authorize alike;
   * one that carries grants (even `{}`) keeps them. Its calls arrive with
   * transport `"internal"` and no `ctx.mcp`, unless `options` names others:
   * `app.as(agent, { transport: "mcp", mcp: { scopes: [] } })` calls as an
   * MCP tool call would.
   */
  as(
    principal: PrincipalOfServices<S> | null,
    options?: TestCallerOptions<McpContextOfServices<S>>,
  ): Caller<ContractOfServices<S>>;
  /**
   * Connects a real v5 socket acting as `principal` (`null` for anonymous);
   * resolves once the server said hello, rejects when it refused the socket.
   */
  connect(principal: PrincipalOfServices<S> | null): Promise<TestConnection<S>>;
  /**
   * Disconnects every socket `connect` opened, then closes the server; the
   * tracked client goes back to the dispatcher attached before the app's.
   */
  close(): Promise<void>;
}

const TIMEOUT_MS = 5000;

/**
 * Boots the app's services on `createServer`, listening on a free port of
 * 127.0.0.1, for tests that call them in process or over real sockets.
 * `strictWarnings: true` (under vitest or jest) makes every development
 * warning raised in the app's method calls throw where it is raised, so a
 * test that causes one fails, and one raised at start
 * (`tiered-field-in-output`, `resolver-without-reads`,
 * `untracked-access-model`, `channel-without-requires`) rejects this;
 * warnings outside its calls (seeding through the tracked client, say) are
 * logged, and nothing is strict after `close()`.
 *
 * @example
 * const app = await createTestApp({ services: [taskService], db: testPrisma });
 * await app.as(alice).taskService.rename({ id, title });
 * const { call } = await app.connect(alice);
 * await call.taskService.get({ id });
 * await app.frames.waitFor({ event: "qd:e", userId: alice.userId });
 * await app.close();
 */
export async function createTestApp<const S extends readonly AnyService[]>(
  options: TestAppOptions<S>,
): Promise<TestApp<S>> {
  type P = PrincipalOfServices<S>;
  // The spread keeps `services` and `db` as given; TypeScript cannot see that
  // through the conditional `db` member of the options.
  const server = createServer<S>({
    ...instrumentOptions(options),
    logger: options.logger ?? quietLogger,
    rateLimit: options.rateLimit ?? false,
    auth: {
      authenticate: ({ auth }) => (isPrincipal(auth.principal) ? (auth.principal as P) : null),
      ...options.auth,
    },
  } as ServerOptions<S>);
  // Before anything is awaited: a service's `onStart` runs then, and must not push into the app before.
  adoptDispatcher(options.services, server.dispatcher);
  try {
    // The checks createServer starts in the background: a strict app fails to start on one.
    await startupChecksOf(server);
    await server.ready;
  } catch (error) {
    // The warning, or the service that could not start, is the answer, whatever closing the server
    // that never listened says.
    await server.close().catch(() => undefined);
    throw error;
  }
  const frames = recordFrames(server.io);
  const unmeter = meterServer({ io: server.io, db: options.db, storage: options.storage });
  await new Promise<void>((resolve) => {
    server.httpServer.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.httpServer.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;
  const sockets = new Set<ClientSocket>();

  return {
    url,
    server,
    frames,
    as: (principal, callerOptions) =>
      measuredCaller(
        withGrants(server.dispatcher.call, options.auth?.loadServiceAccess),
        principal,
        checkCallerOptions(callerOptions),
      ) as Caller<ContractOfServices<S>>,
    async connect(principal) {
      const { socket, hello } = await connectV5(
        url,
        principal === null ? {} : { principal },
        TIMEOUT_MS,
      );
      sockets.add(socket);
      return {
        socket,
        hello,
        call: socketCaller(socket, TIMEOUT_MS) as Caller<ContractOfServices<S>>,
        close: () => {
          sockets.delete(socket);
          socket.disconnect();
        },
      };
    },
    async close() {
      unmeter();
      for (const socket of sockets) {
        socket.disconnect();
      }
      sockets.clear();
      await server.close();
    },
  };
}
