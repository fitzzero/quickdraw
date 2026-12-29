// What a query watches (RFC 0003 sections 11.3 and 17), for the query hooks
// (`queryHooks.ts`) and the queries a live store holds (`live/queries.ts`)
// alike: the change topic its contract method's `watch` names, joined while
// somebody reads the query, and when a change there asks for it again.
//
// - A read that starts while the join is in flight waits for it
//   (`readAfterJoin`): joined, it sees every change made before the join, so
//   the query is read once at first, not once and again when the join lands.
// - When the server acknowledges the join after a read of the query was sent
//   instead (on a socket that was not connected yet, a result prefetched
//   before the watch, or a read held through an outage that went out at the
//   new socket's hello, before the topic was joined again), a change made
//   between that read and the join sent no `qd:changed` here, so the query
//   is asked for once more.
//
// React-free, and TanStack-free.

import { collectionTopic, SERVICE_TOPIC } from "../contract/names";
import type { QuickdrawConnection } from "./connection";
import type { MethodTarget } from "./members";

/**
 * The models a query of `target` watches on its service's topic (`watch: {
 * service: [models] }`), or `undefined` when it watches every change there,
 * or another topic.
 */
export function watchedModelsOf(target: MethodTarget): readonly string[] | undefined {
  const { watch } = target;
  return typeof watch === "object" && "service" in watch ? watch.service : undefined;
}

/**
 * The change topic a query of `target` with `input` watches: the service's
 * own (`watch: "service"`, or `{ service: [models] }`, which narrows it), or
 * `{collection}:{scope}`, with the scope from the contract's
 * `watch.scope(input)`. `undefined` when the method watches nothing, or the
 * scope function throws or returns no scope.
 */
export function topicOf(target: MethodTarget, input: unknown): string | undefined {
  const { watch } = target;
  if (watch === undefined) {
    return undefined;
  }
  if (watch === SERVICE_TOPIC || "service" in watch) {
    return SERVICE_TOPIC;
  }
  let scope: unknown;
  try {
    scope = (watch.scope as (input: unknown) => unknown)(input);
  } catch {
    return undefined;
  }
  return typeof scope === "string" && scope !== ""
    ? collectionTopic(watch.collection, scope)
    : undefined;
}

/** What one query watches: a topic of its service, and the query's own key as text (`hashKey`). */
export interface WatchedTopic {
  readonly service: string;
  /** The topic, or `undefined` to watch nothing. */
  readonly topic: string | undefined;
  /** Whoever watches a topic for the same key is told once between them. */
  readonly key: string;
}

/** Resolves when `joined` does, or as soon as `signal` aborts. */
function untilJoinedOrAborted(
  joined: Promise<void>,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (signal === undefined) {
    return joined;
  }
  return new Promise<void>((resolve) => {
    const done = (): void => {
      signal.removeEventListener("abort", done);
      resolve();
    };
    if (signal.aborted) {
      done();
      return;
    }
    signal.addEventListener("abort", done, { once: true });
    void joined.then(done);
  });
}

/**
 * Holds a watching query's read while its change topic is being joined on a
 * connected socket, until the server answers the join: joined, the read
 * then sees every change made before the join; refused, it reads anyway.
 * Returns at once when there is nothing to wait for, and as soon as `signal`
 * aborts (the call then fails `CANCELLED` without being sent).
 */
export async function readAfterJoin(
  connection: QuickdrawConnection,
  { service, topic, key }: WatchedTopic,
  signal: AbortSignal | undefined,
): Promise<void> {
  const joined = topic === undefined ? undefined : connection.waitForJoin({ service, topic, key });
  if (joined !== undefined) {
    await untilJoinedOrAborted(joined, signal);
  }
}

/** A query that asks again when its topic changes. */
export interface WatchingQuery extends WatchedTopic {
  readonly topic: string;
  /** On the service topic, the models the query watches (`watchedModelsOf`); `undefined` for all. */
  readonly models?: readonly string[] | undefined;
  /** True when a read of the query was sent. */
  wasRead(): boolean;
  /** Asks for it again. */
  changed(): void;
}

/** Joins the topic `query` watches, until the returned function is called. */
export function watchTopic(connection: QuickdrawConnection, query: WatchingQuery): () => void {
  const { service, topic, key, models } = query;
  return connection.watch({
    service,
    topic,
    key,
    ...(models === undefined ? {} : { models }),
    onChanged: () => {
      query.changed();
    },
    onJoined: () => {
      if (query.wasRead()) {
        query.changed();
      }
    },
  });
}
