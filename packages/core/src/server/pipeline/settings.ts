// The dispatcher's options and their defaults, resolved once into the
// settings every pipeline stage reads.

import {
  createDevWarnings,
  createLoopWatch,
  strictWarningsOf,
  type DevWarnings,
  type LoopWatch,
} from "../devWarnings";
import { createLive, type ChangeLogOptions, type Live } from "../emit/live";
import { guardLogger, type Logger } from "../observability/guardLogger";
import { guardTracing, type ServerTracing, type Tracing } from "../observability/tracing";
import type { Registry } from "../registry";
import {
  resolveAccess,
  type AccessEngine,
  type AccessOptions,
  type PolicyEngine,
} from "./accessSettings";
import { warnDefinitions } from "./definitionWarnings";
import {
  createCollectionReadRecorder,
  createFlushRecorder,
  createRecorder,
  describeError,
  type CallRecord,
  type CollectionReadRecord,
  type CollectionReadStart,
  type FlushRecord,
  type RecordDetails,
  type RecordListener,
} from "./metrics";
import type { VersionSource } from "./notModified";
import {
  resolveTracking,
  storageFor,
  type FlushSink,
  type Tracking,
  type TrackingOptions,
} from "./tracking";

// The dispatcher's logs write errors with it, through this module, within its import budget.
export { errorText } from "../../contract/logger";

/**
 * The lane each socket's subscription events (`qd:sub`, `qd:col:sub`,
 * `qd:col:items`, `qd:watch`) run in, as queries run in theirs: the socket
 * rate limiter does not count those events, so this caps them instead.
 */
export interface SubscriptionLimits {
  /** Subscription events one socket may have running at once. Default 8. */
  readonly maxInFlight: number;
  /** Subscription events one socket may have waiting; past that, `RATE_LIMITED`. Default 64. */
  readonly maxQueued: number;
}

/**
 * The dispatcher's limits. The first three are what a server announces to
 * clients in `qd:hello` (`HelloLimits`).
 */
export interface DispatcherLimits {
  /** Queries one connection may run at once. Default 16. */
  readonly maxInFlightQueries: number;
  /** Queries one connection may have waiting; past that, `RATE_LIMITED`. Default 64. */
  readonly maxQueuedQueries: number;
  /** A handler's time limit when its method sets no `timeoutMs`, in milliseconds. Default 30,000. */
  readonly callTimeoutMs: number;
  /** The `retryAfterMs` of the `RATE_LIMITED` error a full queue answers with. Default 1,000. */
  readonly retryAfterMs: number;
  /** Each socket's lane of subscription events. Default 8 in flight and 64 queued. */
  readonly subscriptions: SubscriptionLimits;
}

/** The dispatcher's `limits` option: any of the limits, and any part of `subscriptions`. */
export type LimitsOptions = Partial<Omit<DispatcherLimits, "subscriptions">> & {
  readonly subscriptions?: Partial<SubscriptionLimits>;
};

/** The defaults of RFC 0003 section 9, and the subscription lane's. */
export const DEFAULT_LIMITS: DispatcherLimits = Object.freeze({
  maxInFlightQueries: 16,
  maxQueuedQueries: 64,
  callTimeoutMs: 30_000,
  retryAfterMs: 1_000,
  subscriptions: Object.freeze({ maxInFlight: 8, maxQueued: 64 }),
});

/** The longest time limit `setTimeout` honours, in milliseconds. */
export const MAX_TIMEOUT_MS = 2_147_483_647;

/** The pipeline's options: every seam and limit has a default. */
export interface PipelineOptions extends TrackingOptions {
  /**
   * Receives one entry per call, and the original error of every `INTERNAL`
   * failure; a Prisma error is summarized (class, code, `meta`, frames),
   * never its message, which renders the call's values. Default: the
   * console (`consoleLogger`), which drops `debug` when `NODE_ENV` is
   * "production"; `createConsoleLogger({ level })` names another level. What
   * it throws stops nothing, and is said on the console, at most once a
   * minute.
   */
  readonly logger?: Logger;
  /**
   * The access options (`{ cacheMs }`), or an engine of the app's own that
   * decides each method's access form. Default: the basic engine with the
   * row access of the services' policies (RFC 0003 section 4), no cache.
   */
  readonly access?: AccessEngine | AccessOptions;
  /**
   * Answers query versions for "not modified" replies, for queries that
   * declare no `version` of their own. Default: the version of the row a
   * query returns, for a query whose output is one projection row and whose
   * input has an `id`: the service's `versionColumn`, or the change log;
   * only when the method's form checked that row (an `entry` form on `id`, a
   * `rowless` method, or the service's `Admin` bypass), and every reader gets
   * the same fields of it. A source of the
   * app's own must answer only for rows the form let the caller read: a
   * version is a one-bit oracle, answered before the handler runs.
   */
  readonly versions?: VersionSource;
  /**
   * The in-process change log (RFC 0003 section 6): the revision of the last
   * flush that touched each row, which answers "not modified" for services
   * without a `versionColumn`. It sees only this process's writes, so an app
   * running several processes behind a load balancer passes `false` (the log
   * then answers nothing) or declares `versionColumn`s; behind a Socket.IO
   * cluster adapter it answers nothing either. Default: answering, keeping
   * 100,000 rows.
   */
  readonly changeLog?: ChangeLogOptions | false;
  readonly limits?: LimitsOptions;
  /**
   * Calls slower than this are logged at `warn`, naming the stage they were
   * in longest, in milliseconds; a method's own `slowMs` counts instead for
   * its calls. So is a batch of live updates that itself
   * took longer; the batches it held up are not. While live updates leave
   * later than this after their write for another reason, or not at all
   * because a batch does not end, one warning a minute says so. Default 1,000.
   */
  readonly slowMs?: number;
  /**
   * Replies larger than this are logged at `warn`, in bytes, and raise the
   * `oversized-response` development warning. Default 1 MiB.
   */
  readonly maxResponseBytes?: number;
  /**
   * Check every handler result against its method's contract output; a
   * mismatch fails the call with `INTERNAL`. Default: on unless `NODE_ENV`
   * is `"production"`, so always on in tests. A stream that declares
   * `validate: "development"` checks its items only while this is on.
   */
  readonly outputValidation?: boolean;
  /** Deep-freeze the results of sharing queries. Default: on unless `NODE_ENV` is `"production"`. */
  readonly freezeSharedResults?: boolean;
  /** Receives every call's completion record. An error it throws is logged and ignored. */
  readonly onCall?: (record: CallRecord) => void;
  /**
   * Receives a record of each batch of live updates once its frames were
   * sent: how many rows it was about, how long it waited for the batches
   * before it, and how long it took. Live updates leave after the reply, one
   * batch at a time for the whole server, so no call's record holds their
   * time.
   *
   * It may write to the database: what it writes leaves in its turn, and it
   * is not called for that. One exception: when a handler awaits
   * `run(fn, { detached: true })` and writes nothing else, it runs twice for
   * that batch, unless it writes in such a run itself. Rows it hands to a
   * timer or a queue started elsewhere count as the app's own, and it hears
   * of them again: start those in the hook, and let nothing else use them,
   * since it hears of nothing that goes through them. What it throws, or its
   * promise rejects with, is logged and ignored.
   */
  readonly onFlush?: (record: FlushRecord) => void;
  /**
   * Receives each collection read (`qd:col:sub` and `qd:col:items`) as it
   * arrives, before it waits for a slot in its socket's lane: pair it with
   * `onCollectionRead` by `requestId` to count reads in flight. An error it
   * throws is logged and ignored.
   */
  readonly onCollectionReadStart?: (info: CollectionReadStart) => void;
  /**
   * Receives each collection read's completion record once its reply was
   * sent: duration, queue wait, reply size and item count. Collection reads
   * are not calls, so they never reach `onCall`. An error it throws is
   * logged and ignored.
   */
  readonly onCollectionRead?: (record: CollectionReadRecord) => void;
  /**
   * Runs each call, and each read of a live list, inside a span of the app's
   * tracer, so that whatever draws spans meanwhile (its queries, with
   * `@prisma/instrumentation`), its log lines and its live updates land
   * inside it: `otelTracing({ tracer })` from
   * `@fitzzero/quickdraw-core/server/otel`, or a tracer of the app's own.
   * A call's log entry then carries `trace_id` and `span_id`, and in
   * `trace_sampled` whether the trace was recorded. Streams and channels get
   * no span. What it throws is logged, and never reaches the call. Default:
   * none, which costs nothing.
   */
  readonly tracing?: ServerTracing;
}

/** Everything the pipeline stages read, resolved from the dispatcher's options. */
export interface PipelineSettings extends Tracking {
  readonly registry: Registry;
  readonly db: unknown;
  readonly logger: Logger;
  readonly access: AccessEngine;
  /** The services' access policies, evaluated: `dispatcher.access`. */
  readonly policies: PolicyEngine;
  readonly versions: VersionSource | undefined;
  /** Entity subscriptions, collections, their frames and revocation (RFC 0003 sections 4.4, 6 and 7). */
  readonly live: Live;
  readonly limits: DispatcherLimits;
  readonly outputValidation: boolean;
  readonly freezeSharedResults: boolean;
  /** The development warnings of this dispatcher and of the write tracker it attaches to (`../devWarnings.ts`). */
  readonly warnings: DevWarnings;
  /** Counts each connection's calls and refusals, and warns when they look like a client loop (`../devWarnings.ts`). */
  readonly loops: LoopWatch;
  readonly record: (record: CallRecord, details: RecordDetails) => void;
  /** What each call runs inside, when the app traces. */
  readonly tracing: Tracing | undefined;
  /** The dispatcher's `serviceAccessSource`: the admin kit's grants column on its model. */
  readonly grantsSource: { readonly model: string; readonly column: string } | undefined;
}

function checkCount(name: string, value: number, max: number): number {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new TypeError(`createDispatcher: ${name} must be an integer from 0 to ${max}`);
  }
  return value;
}

function resolveSubscriptionLimits(
  limits: Partial<SubscriptionLimits> | undefined,
): SubscriptionLimits {
  if (limits !== undefined && (typeof limits !== "object" || limits === null)) {
    throw new TypeError(
      "createDispatcher: limits.subscriptions must be { maxInFlight, maxQueued }",
    );
  }
  const merged = { ...DEFAULT_LIMITS.subscriptions, ...limits };
  checkCount("limits.subscriptions.maxQueued", merged.maxQueued, Number.MAX_SAFE_INTEGER);
  const inFlight = merged.maxInFlight;
  if (checkCount("limits.subscriptions.maxInFlight", inFlight, Number.MAX_SAFE_INTEGER) === 0) {
    throw new TypeError("createDispatcher: limits.subscriptions.maxInFlight must be at least 1");
  }
  return Object.freeze(merged);
}

function resolveLimits(limits: LimitsOptions = {}): DispatcherLimits {
  const subscriptions = resolveSubscriptionLimits(limits.subscriptions);
  const merged = { ...DEFAULT_LIMITS, ...limits, subscriptions };
  checkCount("limits.maxInFlightQueries", merged.maxInFlightQueries, Number.MAX_SAFE_INTEGER);
  checkCount("limits.maxQueuedQueries", merged.maxQueuedQueries, Number.MAX_SAFE_INTEGER);
  checkCount("limits.retryAfterMs", merged.retryAfterMs, MAX_TIMEOUT_MS);
  if (checkCount("limits.callTimeoutMs", merged.callTimeoutMs, MAX_TIMEOUT_MS) === 0) {
    throw new TypeError("createDispatcher: limits.callTimeoutMs must be at least 1");
  }
  if (merged.maxInFlightQueries === 0) {
    throw new TypeError("createDispatcher: limits.maxInFlightQueries must be at least 1");
  }
  return Object.freeze(merged);
}

/** What a dispatcher is made with beside the app's options. */
export interface PipelineParts {
  /**
   * Sinks to run right after the access sink, before any frame of a flush
   * is sent: `createServer`'s grants refresh, so a flush that lowers a
   * user's grants revokes what they held before that flush's frames reach
   * them.
   */
  readonly accessSinks: readonly FlushSink[];
  /** Hears of every record before the app's hooks do: `createServer`'s statistics. */
  readonly listener?: RecordListener;
  /** The `serviceAccessSource` option, checked. */
  readonly grantsSource: PipelineSettings["grantsSource"];
}

/** Applies the defaults to the dispatcher's options. */
export function resolveSettings(
  options: PipelineOptions,
  registry: Registry,
  db: unknown,
  parts: PipelineParts = { accessSinks: [], grantsSource: undefined },
): PipelineSettings {
  const { accessSinks, listener } = parts;
  const development = process.env.NODE_ENV !== "production";
  const logger = guardLogger(options.logger);
  const warnings = createDevWarnings({ logger, development, strict: strictWarningsOf(options) });
  warnDefinitions(registry, warnings);
  const storage = storageFor(options, db);
  const { access, policies } = resolveAccess(options.access, registry, storage, {
    logger,
    warnings,
    grantsSource: parts.grantsSource,
  });
  const outputValidation = options.outputValidation ?? development;
  const slowMs = options.slowMs ?? 1_000;
  const tracing = guardTracing(options.tracing, (error) => {
    logger.error("tracing threw; what it traced was not affected", {
      category: "quickdraw.tracing",
      error: describeError(error),
    });
  });
  const live = createLive({
    registry,
    storage,
    policies,
    access,
    logger,
    changeLog: options.changeLog,
    outputValidation,
    collectionReads: createCollectionReadRecorder({
      logger,
      onCollectionReadStart: options.onCollectionReadStart,
      onCollectionRead: options.onCollectionRead,
      listener,
      tracing,
    }),
  });
  return Object.freeze({
    registry,
    db,
    logger,
    access,
    policies,
    ...resolveTracking(
      options,
      registry,
      db,
      logger,
      [live.intake, policies.sink, ...accessSinks, live.emit, live.collections, live.topics],
      {
        revisions: live.revisions,
        observe: createFlushRecorder({ logger, onFlush: options.onFlush, listener, slowMs }),
        slowMs,
        lost: { doubt: policies.doubt, reconnect: live.reconnect },
      },
    ),
    versions: options.versions ?? live.versions,
    live,
    limits: resolveLimits(options.limits),
    outputValidation,
    freezeSharedResults: options.freezeSharedResults ?? development,
    warnings,
    loops: createLoopWatch(warnings, logger),
    record: createRecorder({
      logger,
      onCall: options.onCall,
      listener,
      slowMs,
      maxResponseBytes: options.maxResponseBytes ?? 1_048_576,
      warnings,
      tracing,
    }),
    tracing,
    grantsSource: parts.grantsSource,
  });
}
