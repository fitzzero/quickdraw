// The completion record (RFC 0003 section 9, step 9) and call logging. Every
// call produces exactly one record, handed to `onCall`, and one log entry:
// `debug` normally, `warn` when slower than `slowMs` or larger than
// `maxResponseBytes`, `error` when the call failed with `INTERNAL` or
// `TIMEOUT` (the failures that are the server's fault). An `INTERNAL`
// entry carries the original error with its stack, and a slow call's names
// the part of it that took longest. This replaces 4.1's two `info` entries
// per call (4.1 `src/server/ServiceRegistry.ts:331-373`).
//
// The live updates a call's writes send leave after its reply, one batch at
// a time for the whole server (`../uow/flush.ts`), so no call's record holds
// their time. Each batch has a record of its own, handed to `onFlush`, and a
// slow one is logged at `warn`: that one alone, not every batch it held up.
//
// The server's own statistics (`../observability/callStats.ts`) hear of
// every record first (`RecordListener`), apart from the app's hooks: a batch
// `onFlush` wrote itself is counted, and not handed to `onFlush`.

import { isPrismaError, prismaSummary, type Logger } from "../../contract/logger";
import type { MethodKind } from "../../contract/methods";
import { isThenable } from "../../contract/validateNow";
import { QuickdrawError, type ErrorCode } from "../../protocol/errors";
import type { DevWarnings } from "../devWarnings";
import type { Tracing } from "../observability/tracing";
import type { Transport } from "../types";

/** How a call ended: `"ok"`, `"not-modified"`, or the error code it failed with. */
export type CallOutcome = "ok" | "not-modified" | ErrorCode;

/**
 * Where a call's `durationMs` went, in milliseconds. A stage the call did
 * not reach is 0, and one it was stopped in lasted until its answer. With
 * `queueMs` they add up to `durationMs`.
 */
export interface CallStages {
  /**
   * Finding the method and checking the input, then the principal's kind and
   * claims, and building the call's `ctx`.
   */
  readonly input: number;
  /** The access check, its own reads included. */
  readonly access: number;
  /** The version check, for a query that has one. */
  readonly version: number;
  /** The handler, or the wait for the identical run the call joined. */
  readonly handler: number;
  /** Checking the handler's result, then leaving out the fields this caller may not see. */
  readonly output: number;
}

/** One call's completion record, handed to the dispatcher's `onCall`. */
export interface CallRecord {
  readonly service: string;
  readonly method: string;
  /** `undefined` when the method does not exist. */
  readonly kind: MethodKind | undefined;
  readonly transport: Transport;
  readonly requestId: string;
  readonly outcome: CallOutcome;
  /** From the call's arrival until its result was ready, in milliseconds. */
  readonly durationMs: number;
  /** Time spent waiting for a query slot, in milliseconds: all of it, for a query cancelled as it waited. */
  readonly queueMs: number;
  /** Where `durationMs` went: the time the call was in each stage. */
  readonly stages: CallStages;
  /** The reply's size as the transport measured it; 0 when it measured nothing. */
  readonly bytes: number;
  /** True when the result came from another call's run of the same query, or its `ttlMs` cache. */
  readonly shared: boolean;
  /**
   * Database statements the handler run issued, when the unit of work counts
   * them: the handler's own reads and writes, the reads a kit handler makes
   * to filter by access included. The access check before the handler (its
   * reads run before the unit opens), the flush after it and the per-caller
   * strip of field tiers are not counted. A shared run is counted once, on
   * the call that started it; a call that joined it reports `undefined`.
   */
  readonly sqlStatements: number | undefined;
}

/** Hears of every record before the app's hook does: `createServer`'s statistics. It must not throw. */
export interface RecordListener {
  readonly call: (record: CallRecord) => void;
  readonly collectionRead: (record: CollectionReadRecord) => void;
  readonly flush: (record: FlushRecord) => void;
}

/** Options of {@link createRecorder}. */
export interface RecorderOptions {
  readonly logger: Logger;
  readonly onCall: ((record: CallRecord) => void) | undefined;
  readonly listener?: RecordListener;
  readonly slowMs: number;
  readonly maxResponseBytes: number;
  /** Raises `oversized-response` for a reply over `maxResponseBytes`. */
  readonly warnings?: DevWarnings;
  /** Names the span a call ran in, for its log entry. */
  readonly tracing?: Pick<Tracing, "ids">;
}

/** What a record is logged with besides the record itself. */
export interface RecordDetails {
  /** The error the call failed with. */
  readonly error?: QuickdrawError;
  /** The caller's user id, for the log only. */
  readonly userId?: string;
}

/**
 * The parts of an error worth logging, including its stack and cause. A
 * Prisma error is summarized: its message renders the call, values
 * included.
 */
export function describeError(error: unknown, depth = 0): Record<string, unknown> {
  if (!(error instanceof Error)) {
    return { value: String(error) };
  }
  if (isPrismaError(error)) {
    const summary = prismaSummary(error);
    if (error.cause !== undefined && depth < 3) {
      summary.cause = describeError(error.cause, depth + 1);
    }
    return summary;
  }
  const described: Record<string, unknown> = {
    name: error.name,
    message: error.message,
    stack: error.stack,
  };
  if ("code" in error) {
    described.code = error.code;
  }
  if ("data" in error && error.data !== undefined) {
    described.data = error.data;
  }
  if (error.cause !== undefined && depth < 3) {
    described.cause = describeError(error.cause, depth + 1);
  }
  return described;
}

type Level = "debug" | "warn" | "error";

/** True for the codes of server faults, which log at error; every other code the client caused. */
export function isFault(code: unknown): boolean {
  return code === "INTERNAL" || code === "TIMEOUT";
}

/**
 * The level a failure outside a call logs at, as a call's failure does:
 * `debug` for a `QuickdrawError` the client caused (any code but `INTERNAL`
 * and `TIMEOUT`), else `error`. A channel handler refusing a payload must
 * not fill the error log.
 */
export function failureLevel(error: unknown): "debug" | "error" {
  return error instanceof QuickdrawError && !isFault(error.code) ? "debug" : "error";
}

function levelOf(record: CallRecord, options: RecorderOptions): Level {
  if (isFault(record.outcome)) {
    return "error";
  }
  const slow = record.durationMs > options.slowMs;
  return slow || record.bytes > options.maxResponseBytes ? "warn" : "debug";
}

/**
 * The `oversized-response` development warning, for a method whose reply
 * was larger than `maxResponseBytes`. It is raised after the record went to
 * `onCall`, because a strict test app throws it.
 */
function warnOversized(options: RecorderOptions, record: CallRecord): void {
  if (record.kind === undefined || record.bytes <= options.maxResponseBytes) {
    return;
  }
  options.warnings?.warn({
    kind: "oversized-response",
    service: record.service,
    method: record.method,
    message:
      `replied with ${record.bytes} bytes, more than maxResponseBytes (${options.maxResponseBytes}); ` +
      "page the result (take and a cursor), return a leaner projection, or serve it as a collection",
    meta: { bytes: record.bytes, maxResponseBytes: options.maxResponseBytes },
  });
}

/**
 * What a slow call's message ends with: the longest of its stages and its
 * wait for a query slot, as ` (handler 1190 ms)`. Empty when none took any
 * time.
 */
function longestPart({ queueMs, stages }: CallRecord): string {
  const parts = Object.entries<number>({ queue: queueMs, ...stages });
  const [name, ms] = parts.reduce((longest, part) => (part[1] > longest[1] ? part : longest));
  return ms > 0 ? ` (${name} ${Math.round(ms)} ms)` : "";
}

/**
 * Returns the function that logs a call's record and hands it to the
 * listener and `onCall`. In a strict test app it throws an oversized reply's
 * `DevWarningError` once it has done all of it.
 */
export function createRecorder(
  options: RecorderOptions,
): (record: CallRecord, details: RecordDetails) => void {
  const hand = safely(
    options.logger,
    { name: "onCall", spared: "the call was", category: "quickdraw.call" },
    options.onCall,
  );
  return (record, details) => {
    const meta: Record<string, unknown> = { category: "quickdraw.call", ...record };
    const span = options.tracing?.ids();
    if (span !== undefined) {
      meta.trace_id = span.trace_id;
      meta.span_id = span.span_id;
      meta.trace_sampled = span.trace_sampled;
    }
    if (details.userId !== undefined) {
      meta.userId = details.userId;
    }
    if (details.error !== undefined) {
      meta.error = describeError(details.error);
    }
    const duration = Math.round(record.durationMs);
    const longest = record.durationMs > options.slowMs ? longestPart(record) : "";
    const message = `${record.service}.${record.method} ${record.outcome} in ${duration} ms${longest}`;
    options.logger[levelOf(record, options)](message, meta);
    options.listener?.call(record);
    hand(record);
    warnOversized(options, record);
  };
}

/**
 * Runs an app's hook with `value`. What it throws is logged, never thrown,
 * and so is what the promise of an async hook rejects with: nobody else
 * hears of it, and an unheard rejection ends the process.
 */
function safely<T>(
  logger: Logger,
  { name, spared, category }: { name: string; spared: string; category: string },
  hook: ((value: T) => void) | undefined,
): (value: T) => void {
  const failed = (error: unknown): void => {
    logger.error(`${name} threw; ${spared} not affected`, {
      category,
      error: describeError(error),
    });
  };
  return (value) => {
    if (hook === undefined) {
      return;
    }
    try {
      const done: unknown = hook(value);
      if (isThenable(done)) {
        void done.then(undefined, failed);
      }
    } catch (error) {
      failed(error);
    }
  };
}

/**
 * One batch of live updates, handed to the dispatcher's `onFlush` once its
 * frames were sent: the rows one call, `qd.run` or job wrote, sent to their
 * subscribers after the reply. Batches leave one at a time for the whole
 * server, so a slow one holds up everybody's behind it.
 */
export interface FlushRecord {
  /** The id of the call that wrote, or of the run. */
  readonly requestId: string;
  /** The service of the call that wrote; `undefined` for a write outside any call. */
  readonly service: string | undefined;
  /** The method of the call that wrote; `undefined` for a write outside any call. */
  readonly method: string | undefined;
  /** Rows written, once merged. */
  readonly rows: number;
  /** Waiting for the batches before it, in milliseconds. */
  readonly waitMs: number;
  /** Reading what changed and sending every frame, in milliseconds. */
  readonly runMs: number;
}

/** Options of {@link createFlushRecorder}. */
export interface FlushRecorderOptions {
  readonly logger: Logger;
  readonly onFlush: ((record: FlushRecord) => void) | undefined;
  readonly listener?: RecordListener;
  readonly slowMs: number;
}

/**
 * Warns about each batch that itself took longer than `slowMs`, by name. The
 * ones it held up get no warning: they did nothing, and there may be a
 * hundred. A wait that passes `slowMs` with no slow batch to explain it is
 * warned about once, until batches wait less than half of it again.
 */
function createBatchWarnings(logger: Logger, slowMs: number): (record: FlushRecord) => void {
  /** Batches wait long, and the log says why. */
  let explained = false;
  return (record) => {
    const { service, method, rows, waitMs, runMs } = record;
    if (runMs > slowMs) {
      explained = true;
      const writer = service === undefined ? "a write outside any call" : `${service}.${method}`;
      logger.warn(
        `The live updates of ${writer} took ${Math.round(runMs)} ms for ` +
          `${rows} ${rows === 1 ? "row" : "rows"}, and every batch behind them waited`,
        { category: "quickdraw.flush", ...record },
      );
    } else if (waitMs > slowMs && !explained) {
      explained = true;
      logger.warn(
        `Live updates wait ${Math.round(waitMs)} ms for the batches before them, none of which ` +
          "was slow: there are more than can leave one at a time",
        { category: "quickdraw.flush", waitMs },
      );
    } else if (waitMs > 0 && waitMs < slowMs / 2) {
      // Exactly 0 is a batch started inside another, which says nothing of the queue.
      explained = false;
    }
  };
}

/**
 * Returns the function that takes each batch's record: it warns about a slow
 * one, and hands every one to the listener, and to `onFlush` unless `own`
 * says that `onFlush` wrote the batch itself. Told of those too, a hook that
 * writes to the database would write again for each, without end.
 */
export function createFlushRecorder(
  options: FlushRecorderOptions,
): (record: FlushRecord, own: boolean) => void {
  const { logger, onFlush, listener, slowMs } = options;
  const warn = createBatchWarnings(logger, slowMs);
  const hand = safely(
    logger,
    { name: "onFlush", spared: "the live updates were", category: "quickdraw.flush" },
    onFlush,
  );
  return (record, own) => {
    warn(record);
    listener?.flush(record);
    if (!own) {
      hand(record);
    }
  };
}

/**
 * What a collection read was: `"sub"` for a `qd:col:sub` page (the first, or
 * a later one with `cursor`), `"resume"` for a `qd:col:sub` that carried
 * `since`, and `"items"` for a `qd:col:items` batch.
 */
export type CollectionReadKind = "sub" | "resume" | "items";

/**
 * A collection read that arrived, handed to `onCollectionReadStart` before
 * it waits for a slot in its socket's lane of subscription work.
 */
export interface CollectionReadStart {
  /** Pairs this start with the read's {@link CollectionReadRecord}. */
  readonly requestId: string;
  /** The frame's service (`s`); `""` when the frame named none. */
  readonly service: string;
  /** The frame's collection (`c`); `""` when the frame named none. */
  readonly collection: string;
  /** The frame's scope value; `""` when the frame named none. Never a metric attribute: it is unbounded. */
  readonly scope: string;
  readonly kind: CollectionReadKind;
  /** True when a `qd:col:sub` asked for a later page (`cursor`). */
  readonly cursor: boolean;
  /**
   * True when the server serves this service's collection. A frame's names
   * come from the client: record an unknown one under a fixed value, as
   * `otelOnCollectionRead` does.
   */
  readonly known: boolean;
}

/**
 * One collection read's completion record (`qd:col:sub` or `qd:col:items`),
 * handed to the dispatcher's `onCollectionRead` after the reply was sent.
 */
export interface CollectionReadRecord extends CollectionReadStart {
  /** True when a `"resume"` was answered from the server's buffer of deltas, not with a fresh page. */
  readonly resumed: boolean;
  readonly outcome: CallOutcome;
  /** From the frame's arrival until its reply was ready, in milliseconds. */
  readonly durationMs: number;
  /**
   * Time spent waiting for a slot in the socket's lane, in milliseconds: all
   * of it, for a read whose socket left as it waited.
   */
  readonly queueMs: number;
  /** The reply's size as the transport measured it; 0 when it measured nothing (a binary parser). */
  readonly bytes: number;
  /** Items in the reply, or deltas for a resumed read; 0 for a failure. */
  readonly itemCount: number;
  /** Rows of the index on a page that carries one. */
  readonly indexCount?: number;
  /** True on a page whose scope has more members than the index holds. */
  readonly indexTruncated?: boolean;
}

/** Hands collection reads to the dispatcher's hooks; what a hook throws is logged, never thrown. */
export interface CollectionReadRecorder {
  start(info: CollectionReadStart): void;
  end(record: CollectionReadRecord): void;
  /** What each read runs inside, when the app traces. */
  readonly tracing: Tracing | undefined;
}

/** Options of {@link createCollectionReadRecorder}. */
export interface CollectionReadRecorderOptions {
  readonly logger: Logger;
  readonly onCollectionReadStart: ((info: CollectionReadStart) => void) | undefined;
  readonly onCollectionRead: ((record: CollectionReadRecord) => void) | undefined;
  readonly listener?: RecordListener;
  readonly tracing?: Tracing;
}

/** The recorder of collection reads, or `undefined` when no hook, listener or tracer would hear of them (nothing is measured). */
export function createCollectionReadRecorder(
  options: CollectionReadRecorderOptions,
): CollectionReadRecorder | undefined {
  const { logger, onCollectionReadStart, onCollectionRead, listener, tracing } = options;
  for (const [name, hook] of [
    ["onCollectionReadStart", onCollectionReadStart],
    ["onCollectionRead", onCollectionRead],
  ] as const) {
    if (hook !== undefined && typeof hook !== "function") {
      throw new TypeError(`createDispatcher: ${name} must be a function`);
    }
  }
  if (
    onCollectionReadStart === undefined &&
    onCollectionRead === undefined &&
    listener === undefined &&
    tracing === undefined
  ) {
    return undefined;
  }
  const read = { spared: "the read was", category: "quickdraw.collection" };
  const hand = safely(logger, { name: "onCollectionRead", ...read }, onCollectionRead);
  return Object.freeze({
    start: safely(logger, { name: "onCollectionReadStart", ...read }, onCollectionReadStart),
    end(record: CollectionReadRecord) {
      listener?.collectionRead(record);
      hand(record);
    },
    tracing,
  });
}
