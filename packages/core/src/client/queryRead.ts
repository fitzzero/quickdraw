// How a query's result is read (RFC 0003 section 9, step 5), for a
// `QueryClient`'s cache (`query.ts`) and the queries a live store holds
// (`live/queries.ts`) alike: send the version of the result held, keep that
// result when the server answers "not modified", and remember the version of
// a new one (`versions.ts`).
//
// "Not modified" says the copy the caller holds is current. If that copy is
// no longer held when the answer arrives (it was removed, reset or replaced
// meanwhile), there is nothing to keep, so the call is made once more
// without a version; a read never resolves to `undefined` that way.
//
// A result that holds rows of its service remembers when its read was sent,
// on the overlay store's clock (`optimistic.ts`): it holds every mutation
// that had finished by then, so their overlays are not shown over it.
//
// Nothing is read before the server's hello on the connection's current
// credentials has arrived: the hello says which user the cache may hold data
// for, and empties it when that is another user than it was loaded for
// (`cacheSession.ts`). A version read from the cache before then could
// belong to the last user's data, which the server would answer "not
// modified" for.
//
// A read refused with `FORBIDDEN`, `UNAUTHENTICATED` or `NOT_FOUND` takes the
// result held away (`ResultCache.forget`), so nothing shows what the user may
// no longer read beside the error.
//
// React-free, and TanStack-free.

import type { MethodOutput } from "../contract/methods";
import { QuickdrawError } from "../protocol/errors";
import type { HelloFrame } from "../protocol/version";
import { call, isNotModified, type CallRequest } from "./call";
import { mayConnect, type ConnectionState, type QuickdrawConnection } from "./connection";
import { rowShapeOf } from "./overlayRows";
import { rememberReadAt, rememberVersion, versionOf } from "./versions";

/** A query to read: the call, and the method's output. */
export interface QueryRequest extends Omit<CallRequest, "v" | "signal" | "kind"> {
  /** The contract's `output`, which says whether the result holds rows of the service. */
  readonly output?: MethodOutput;
}

/** Where one query's result is held, as its reads need it. */
export interface ResultCache {
  /** The result held, or `undefined`. */
  get(): unknown;
  /** Takes the result away: the user may not read it any more, or it is gone. */
  forget(): void;
  /** The clock of the overlays shown over the rows of its result. */
  now(): number;
}

/**
 * The hello queries run under, or `null` while they may not run. They run
 * while the connection is connected, or reconnecting with the same
 * credentials (their calls are then held for the new socket's hello), queries
 * are not backing off after `RATE_LIMITED`, and the server's `qd:hello` on
 * the current credentials has arrived: until it names the user, a version a
 * query sent could be answered "not modified" for data the last user read.
 */
export function queriesHelloIn(state: ConnectionState): HelloFrame | null {
  const open = state.status === "connected" || state.reconnecting;
  return open && state.backoff.query === undefined ? state.hello : null;
}

async function readFresh<Output>(
  connection: QuickdrawConnection,
  query: QueryRequest,
  signal: AbortSignal | undefined,
): Promise<Output> {
  const result = await call<Output>(connection, { ...query, kind: "query", signal });
  if (isNotModified(result)) {
    throw new QuickdrawError(
      "INTERNAL",
      `${query.service}.${query.method} answered not modified to a call that sent no version`,
    );
  }
  rememberVersion(result.d, result.v);
  return result.d;
}

async function readVersioned<Output>(
  connection: QuickdrawConnection,
  cache: ResultCache,
  query: QueryRequest,
  signal: AbortSignal | undefined,
): Promise<Output> {
  const v = versionOf(cache.get());
  if (v === undefined) {
    return readFresh(connection, query, signal);
  }
  const result = await call<Output>(connection, { ...query, kind: "query", signal, v });
  if (!isNotModified(result)) {
    rememberVersion(result.d, result.v);
    return result.d;
  }
  const cached = cache.get();
  if (cached !== undefined && versionOf(cached) === v) {
    return cached as Output;
  }
  return readFresh(connection, query, signal);
}

/**
 * Resolves once the connection holds the server's hello on its current
 * credentials, once it stops trying to connect (`mayConnect`: the call then
 * fails as it would), or as soon as `signal` aborts. Resolving takes a
 * microtask, so whatever the hello does to the cache (`cacheSession.ts`) is
 * done before the read looks at the cache.
 */
async function helloKnown(
  connection: QuickdrawConnection,
  signal: AbortSignal | undefined,
): Promise<void> {
  const ready = (): boolean =>
    connection.getState().hello !== null || !mayConnect(connection) || signal?.aborted === true;
  if (ready()) {
    return;
  }
  await new Promise<void>((resolve) => {
    let stop = (): void => undefined;
    const check = (): void => {
      if (ready()) {
        stop();
        signal?.removeEventListener("abort", check);
        resolve();
      }
    };
    stop = connection.subscribe(check);
    signal?.addEventListener("abort", check, { once: true });
  });
}

/** The codes that say the caller may not have the result, or there is none: its cached data goes. */
const REFUSALS: ReadonlySet<string> = new Set(["FORBIDDEN", "UNAUTHENTICATED", "NOT_FOUND"]);

async function readShown<Output>(
  connection: QuickdrawConnection,
  cache: ResultCache,
  query: QueryRequest,
  signal: AbortSignal | undefined,
): Promise<Output> {
  if (rowShapeOf(query.output) === undefined) {
    return await readVersioned(connection, cache, query, signal);
  }
  const sentAt = cache.now();
  const data = await readVersioned<Output>(connection, cache, query, signal);
  rememberReadAt(data, sentAt);
  return data;
}

/**
 * Reads `query`'s result for `cache`, once the server's hello has named the
 * user: sends the version of the result held as `v`, resolves with that
 * result itself when the server answers "not modified", and calls once more
 * without a version when it left the cache meanwhile. A refusal
 * (`FORBIDDEN`, `UNAUTHENTICATED`, `NOT_FOUND`) also takes the result held
 * out of the cache.
 */
export async function readQuery<Output>(
  connection: QuickdrawConnection,
  cache: ResultCache,
  query: QueryRequest,
  signal?: AbortSignal,
): Promise<Output> {
  await helloKnown(connection, signal);
  try {
    return await readShown<Output>(connection, cache, query, signal);
  } catch (error) {
    if (error instanceof QuickdrawError && REFUSALS.has(error.code)) {
      cache.forget();
    }
    throw error;
  }
}
