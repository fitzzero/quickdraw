// The seam a tracer plugs into (`createServer({ tracing })`). The dispatcher
// runs each call, and each read of a live list, inside `tracing.run`, so
// whatever happens meanwhile (a query, a request to another server, a log
// line, the flush of its writes) happens while its span is active, and lands
// inside it. A hook that hears of a call once it is over, as `onCall` does,
// can draw the call but can put nothing inside it.
//
// This file, like all of `./server`, knows no tracing library: OpenTelemetry
// is behind the seam (`otelTracing` in `otel.ts`, on `./server/otel`). A
// tracer cannot harm the work it traces either: `guardTracing` runs the work
// once, and answers with the work's own result, whatever the tracer does.
//
// Streams and channels are not traced: a game sends them 20 or 40 times a
// second to every viewer, and their spans would cost more than they tell.

import type { CallRecord, CollectionReadRecord } from "../pipeline/metrics";
import type { Transport } from "../types";

/** What a tracer is told before the work starts. */
export interface TraceStart {
  /** A method call, or a read of a live list (`qd:col:sub`, `qd:col:items`). */
  readonly kind: "call" | "collection";
  /** The service; `_unknown` when the client named a method or collection that does not exist. */
  readonly service: string;
  /** The method, or the collection and the kind of read (`board.sub`); `_unknown` as above. */
  readonly name: string;
  /** The id in the work's record, and in a call's log entry. */
  readonly requestId: string;
  readonly transport: Transport;
}

/** Hands a tracer the work's completion record: how it ended, and where its time went. */
export type TraceDone = (record: CallRecord | CollectionReadRecord) => void;

/** The work a span is about. It hands `done` its record once it has one, and resolves once all of it is over. */
export type TracedWork<T> = (done: TraceDone) => Promise<T>;

/** Which span is active, by the names a call's log entry has for it. */
export interface TraceIds {
  readonly trace_id: string;
  readonly span_id: string;
  /**
   * Whether the trace is recorded, so that there is one to look up. A call
   * the sampler left out has ids all the same, which other log lines of the
   * request may share.
   */
  readonly trace_sampled: boolean;
}

/**
 * A tracer, as `createServer({ tracing })` takes it: `otelTracing({ tracer })`
 * from `@fitzzero/quickdraw-core/server/otel`, or an app's own.
 */
export interface ServerTracing {
  /**
   * Runs `work` with a span active and returns what it returned. It calls
   * `work` before it returns (one it has not called by then runs untraced),
   * and ends the span once `work` settled: the live updates a call sends
   * after its reply are part of it.
   */
  run<T>(start: TraceStart, work: TracedWork<T>): Promise<T>;
  /** The active span, for log lines; `undefined` when there is none. */
  ids(): TraceIds | undefined;
}

/** What a method or collection that does not exist is called, so that no client can add names to an app's telemetry. */
export const UNKNOWN_NAME = "_unknown";

/** The app's tracing, as the dispatcher uses it. */
export interface Tracing {
  /**
   * Runs `work` inside a span, exactly once, and settles as `work` does. A
   * `start` that is not `known` reaches the tracer without its names.
   */
  run<T>(start: TraceStart, known: boolean, work: TracedWork<T>): Promise<T>;
  ids(): TraceIds | undefined;
}

/**
 * The app's `tracing` option, checked, with what it throws or rejects with
 * handed to `onError` instead of to the work's caller.
 */
export function guardTracing(
  tracing: ServerTracing | undefined,
  onError: (error: unknown) => void,
): Tracing | undefined {
  if (tracing === undefined) {
    return undefined;
  }
  if (typeof tracing?.run !== "function" || typeof tracing.ids !== "function") {
    throw new TypeError(
      "createDispatcher: tracing must have run and ids, as otelTracing({ tracer }) returns them",
    );
  }
  return Object.freeze({
    run<T>(start: TraceStart, known: boolean, work: TracedWork<T>): Promise<T> {
      let running: Promise<T> | undefined;
      const told = known ? start : { ...start, service: UNKNOWN_NAME, name: UNKNOWN_NAME };
      try {
        const traced = tracing.run(told, (done) => {
          running ??= work((record) => {
            try {
              done(record);
            } catch (error) {
              onError(error);
            }
          });
          return running;
        });
        void traced.then(undefined, (error: unknown) => {
          // What the work itself rejected with is its caller's to hear, not the tracer's fault.
          void running?.then(
            () => onError(error),
            () => undefined,
          );
        });
      } catch (error) {
        onError(error);
      }
      running ??= work(() => undefined);
      return running;
    },
    ids() {
      try {
        return tracing.ids() ?? undefined;
      } catch (error) {
        onError(error);
        return undefined;
      }
    },
  });
}
