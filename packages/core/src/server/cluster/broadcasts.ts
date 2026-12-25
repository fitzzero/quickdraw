// Answered broadcasts to the other nodes of a cluster (the pack H finale
// review): an access change, or a user's reloaded grants, is broadcast and
// waited for until every other node has applied it, so the flush that caused
// it sends its frames only once no node still holds what it revoked.
//
// That wait is in line with the node's flushes: they run one after another
// (`../uow/flush.ts`), so every flush behind an access change waits with it.
// A node that does not answer (frozen, killed without its Valkey connection
// closing yet, an old version during a rolling deploy) would put
// `cluster.timeoutMs` on every access-changing flush, and Valkey down would
// hold even the frames to a node's own sockets. So:
//
// - while the publishing client is not connected, nothing waits: the
//   broadcast is sent unanswered (it waits in the client's queue);
// - after one broadcast was not answered in time, broadcasts stop waiting
//   (one error logged, "degraded"), and a probe is broadcast every second
//   until every node answers one, which ends it (one info logged).
//
// A broadcast also has to reach the other nodes while this node's own
// subscription is away (its subscribing connection dropped, its publishing one
// is up). The Redis adapter waits for as many answers as Valkey counts
// subscribers, less one for this node, and then takes off a node that is not
// this one:
//
// - with two nodes that leaves none, and the adapter answers "nobody" before
//   it sends anything. So a broadcast answered by nobody goes out again,
//   unanswered. A node that really is alone pays one publish for it, and does
//   not wait;
// - with more, the broadcast does go out, but the answers come over the
//   subscription that is away: it times out once, and the node is degraded
//   until its subscription is back and every node answers a probe. When the
//   subscription comes back before the answers do, the wait ends one answer
//   early, without a log line, and the slowest node may still be applying
//   the change while the flush's frames go out.
//
// Right after a start the same count is short until the node's subscription
// reached Valkey, so the first broadcasts wait for that, at most `timeoutMs`
// (`acks.ts`).
//
// Broadcasts sent unanswered stay fail-open, as a timed-out wait always was:
// a slower node may hold a revoked socket in a room until it applies the
// change, and that socket may get the flush's frames meanwhile.
//
// Every broadcast and probe carries the server's deployment
// (`deployment.ts`). A node answers every probe, whatever its deployment: a
// probe carries nothing, and leaving one unanswered would keep a deployment
// that shares the channels degraded.

import type { Logger } from "../../contract/logger";
import { describeError } from "../pipeline/metrics";
import type { QuickdrawIo } from "../transports/types";
import { answerOf, DEFAULT_CLUSTER_TIMEOUT_MS, ownSubscription, within } from "./acks";
import { watchAdapterClients } from "./adapterClients";
import { clusterClientOf } from "./counter";
import { tagged } from "./deployment";

/** The server-to-server event a degraded node probes the others with; each answers it at once. */
export const PROBE_EVENT = "quickdraw:probe";

/** How often a degraded node probes the others. */
export const PROBE_MS = 1000;

/** A node's answered broadcasts to the rest of its cluster. */
export interface ClusterBroadcasts {
  /**
   * Broadcasts `event` with `payload` and resolves once every other node
   * answered, at most `timeoutMs`; at once, unanswered, while the publishing
   * client is not connected or the broadcasts are degraded, and once sent
   * again, unanswered, when the adapter counted no other node. Right after a
   * start it first waits for this node's own subscription, at most
   * `timeoutMs` too. The payload goes out tagged with the server's
   * deployment.
   */
  broadcast(event: string, payload: object): Promise<void>;
  /** True while broadcasts do not wait for answers. */
  degraded(): boolean;
  /** Stops probing: the server closes. */
  close(): void;
}

/** Options of {@link createClusterBroadcasts}. */
export interface ClusterBroadcastsOptions {
  readonly io: QuickdrawIo;
  readonly logger: Logger;
  /** How long a broadcast waits for every node's answer. Default 1,000. */
  readonly timeoutMs?: number;
  /** How often a degraded node probes. Default {@link PROBE_MS}; tests pass their own. */
  readonly probeMs?: number;
}

/** False while the adapter's publishing client says it is not connected. */
function publisherReady(io: QuickdrawIo): boolean {
  const adapter = io.sockets.adapter as { readonly pubClient?: unknown };
  return clusterClientOf(adapter.pubClient)?.isReady !== false;
}

/** Creates the answered broadcasts of the server `io`. */
export function createClusterBroadcasts(options: ClusterBroadcastsOptions): ClusterBroadcasts {
  const { io, logger } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CLUSTER_TIMEOUT_MS;
  const probeMs = options.probeMs ?? PROBE_MS;
  let down = false;
  let probing = false;
  let closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const stopProbing = (): void => {
    clearInterval(timer);
    timer = undefined;
  };

  const probe = async (): Promise<void> => {
    if (probing || !publisherReady(io)) {
      return;
    }
    probing = true;
    try {
      await within(io.serverSideEmitWithAck(PROBE_EVENT, tagged(io, {})), timeoutMs);
      if (down) {
        down = false;
        stopProbing();
        logger.info("Every node answers broadcasts again; access changes wait for them again", {
          category: "quickdraw.cluster",
        });
      }
    } catch {
      // Still degraded: the next probe tries again.
    } finally {
      probing = false;
    }
  };

  const degrade = (error: unknown): void => {
    if (down) {
      return;
    }
    down = true;
    logger.error(
      "A node did not answer a broadcast in time; this node sends access changes without waiting for the other nodes until every node answers a probe",
      { category: "quickdraw.cluster", timeoutMs, error: describeError(error) },
    );
    if (!closed) {
      timer = setInterval(() => {
        void probe();
      }, probeMs);
      timer.unref?.();
    }
  };

  /**
   * Sends `event` and resolves once every other node the adapter counted
   * answered. When it counted none it sent nothing, so the event goes out
   * unanswered: also when that comes after the broadcast's deadline.
   */
  const answered = async (event: string, sent: object): Promise<void> => {
    const answers: unknown = await io.serverSideEmitWithAck(event, sent);
    if (Array.isArray(answers) && answers.length === 0) {
      io.serverSideEmit(event, sent);
    }
  };

  return Object.freeze({
    async broadcast(event: string, payload: object): Promise<void> {
      const sent = tagged(io, payload);
      const subscribing = publisherReady(io) ? ownSubscription(io, timeoutMs) : undefined;
      if (subscribing !== undefined) {
        await subscribing;
      }
      if (down || !publisherReady(io)) {
        io.serverSideEmit(event, sent);
        return;
      }
      try {
        await within(answered(event, sent), timeoutMs);
      } catch (error) {
        degrade(error);
      }
    },
    degraded: () => down,
    close(): void {
      closed = true;
      stopProbing();
    },
  });
}

/** Answers other nodes' probes on `io`: at once, as a node that is up does, whatever their deployment. */
export function answerProbes(io: QuickdrawIo): void {
  io.on(PROBE_EVENT, (...rest: unknown[]) => {
    answerOf(rest)(true);
  });
}

/**
 * What a server keeps with the other nodes of its cluster: its answered
 * broadcasts, its answers to their probes, and a watch on its adapter's
 * Valkey clients (`./adapterClients.ts`).
 */
export function serveBroadcasts(
  io: QuickdrawIo,
  logger: Logger,
  timeoutMs: number | undefined,
): ClusterBroadcasts {
  answerProbes(io);
  watchAdapterClients(io, logger);
  return createClusterBroadcasts({ io, logger, timeoutMs });
}
