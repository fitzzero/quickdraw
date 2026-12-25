// The OpenTelemetry bridge, `@fitzzero/quickdraw-core/server/otel`: an
// `onCall` handler that turns each call's completion record (RFC 0003
// section 9, step 9) into metrics and, given a tracer, a span. It is its own
// entry so `./server` never imports `@opentelemetry/api`, an optional peer
// dependency that only an app passing a meter or a tracer needs.
//
//   import { metrics, trace } from "@opentelemetry/api";
//   import { otelOnCall } from "@fitzzero/quickdraw-core/server/otel";
//
//   qd.createServer({
//     ...options,
//     onCall: otelOnCall({ meter: metrics.getMeter("api"), tracer: trace.getTracer("api") }),
//   });
//
// | Instrument                      | Kind      | Unit          | Recorded                       |
// |---------------------------------|-----------|---------------|--------------------------------|
// | `quickdraw.calls`               | counter   | `{call}`      | every call                     |
// | `quickdraw.call.duration`       | histogram | `s`           | every call                     |
// | `quickdraw.call.response.size`  | histogram | `By`          | a reply the transport measured |
// | `quickdraw.call.sql_statements` | histogram | `{statement}` | a call that ran its handler    |
//
// Every point carries `quickdraw.service`, `quickdraw.method`,
// `quickdraw.outcome` (`ok`, `not-modified` or the error code) and
// `quickdraw.transport`. A call to a method that does not exist names it
// from the client's frame, so it is recorded as service and method
// `_unknown`: no client can add attribute values.
//
// `otelOnCollectionRead` does the same for the dispatcher's
// `onCollectionRead`: collection reads (`qd:col:sub`, `qd:col:items`) are
// not calls, and are recorded on their own instruments.
//
//   qd.createServer({
//     ...options,
//     onCollectionRead: otelOnCollectionRead({ meter, tracer }),
//   });
//
// | Instrument                           | Kind      | Unit     | Recorded                       |
// |--------------------------------------|-----------|----------|--------------------------------|
// | `quickdraw.collection.reads`         | counter   | `{read}` | every read                     |
// | `quickdraw.collection.duration`      | histogram | `s`      | every read                     |
// | `quickdraw.collection.response.size` | histogram | `By`     | a reply the transport measured |
//
// Every point carries `quickdraw.service`, `quickdraw.collection`,
// `quickdraw.kind` (`sub`, `resume` or `items`), `quickdraw.resumed` and
// `quickdraw.outcome`. A collection the server does not serve is recorded
// as `_unknown`, and the scope is never an attribute of a point (it has a
// value per row): only a span carries it.
//
// `otelOnFlush` records the dispatcher's `onFlush`: how long each batch of
// live updates waited for the batches before it, and how long it then took.
//
//   qd.createServer({ ...options, onFlush: otelOnFlush({ meter }) });
//
// | Instrument             | Kind      | Unit | Recorded    |
// |------------------------|-----------|------|-------------|
// | `quickdraw.flush.wait` | histogram | `s`  | every batch |
// | `quickdraw.flush.run`  | histogram | `s`  | every batch |
//
// Their points carry no attribute: batches leave one at a time for the whole
// server, so a wait says nothing about the method whose batch waited.
//
// `otelTracing` is the server's `tracing` (`tracing.ts`): each call, and each
// read of a live list, runs inside its own span, so whatever spans start
// meanwhile (the database's, an outgoing request's, the app's own) are its
// children.
//
//   qd.createServer({ ...options, tracing: otelTracing({ tracer }) });
//
// A tracer given to `otelOnCall` or `otelOnCollectionRead` draws the same
// spans once the work is over, with nothing inside them. An app takes one or
// the other: both would draw every call twice.

import {
  INVALID_TRACEID,
  SpanKind,
  SpanStatusCode,
  trace,
  TraceFlags,
  type Attributes,
  type Meter,
  type Span,
  type Tracer,
} from "@opentelemetry/api";
import type {
  CallOutcome,
  CallRecord,
  CollectionReadRecord,
  FlushRecord,
} from "../pipeline/metrics";
import { UNKNOWN_NAME, type ServerTracing, type TracedWork, type TraceStart } from "./tracing";

/** Options of {@link otelOnCall}: a meter, a tracer, or both. */
export interface OtelOnCallOptions {
  /** Records the instruments in the table above. */
  readonly meter?: Meter;
  /**
   * Records one server span per call, `{service}.{method}`, ending as its
   * record is emitted and lasting the call's `durationMs`; `INTERNAL` and
   * `TIMEOUT` outcomes set an error status. It is drawn once the call is
   * over, so nothing is inside it: prefer `createServer({ tracing:
   * otelTracing({ tracer }) })`, and never use both, which would draw every
   * call twice.
   */
  readonly tracer?: Tracer;
}

/** The service and method a point is recorded under for a method that does not exist. */
export const UNKNOWN_METHOD = UNKNOWN_NAME;

/** Duration buckets, in seconds: OpenTelemetry's advice for request durations. */
const DURATION_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10,
];

/** Reply size buckets, in bytes, up to the default `maxResponseBytes` and past it. */
const SIZE_BUCKETS = [128, 512, 2048, 8192, 32_768, 131_072, 524_288, 1_048_576, 4_194_304];

const STATEMENT_BUCKETS = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 100];

function attributesOf(record: CallRecord): Attributes {
  const known = record.kind !== undefined;
  return {
    "quickdraw.service": known ? record.service : UNKNOWN_METHOD,
    "quickdraw.method": known ? record.method : UNKNOWN_METHOD,
    "quickdraw.outcome": record.outcome,
    "quickdraw.transport": record.transport,
  };
}

function metricsOn(meter: Meter): (record: CallRecord, attributes: Attributes) => void {
  const calls = meter.createCounter("quickdraw.calls", {
    description: "Method calls, by service, method, outcome and transport",
    unit: "{call}",
  });
  const duration = meter.createHistogram("quickdraw.call.duration", {
    description: "From a call's arrival until its result was ready",
    unit: "s",
    advice: { explicitBucketBoundaries: DURATION_BUCKETS },
  });
  const size = meter.createHistogram("quickdraw.call.response.size", {
    description: "The size of a call's reply as its transport sent it",
    unit: "By",
    advice: { explicitBucketBoundaries: SIZE_BUCKETS },
  });
  const statements = meter.createHistogram("quickdraw.call.sql_statements", {
    description:
      "Database statements a call's handler ran (access checks and flushes not included)",
    unit: "{statement}",
    advice: { explicitBucketBoundaries: STATEMENT_BUCKETS },
  });
  return (record, attributes) => {
    calls.add(1, attributes);
    duration.record(record.durationMs / 1000, attributes);
    if (record.bytes > 0) {
      size.record(record.bytes, attributes);
    }
    if (record.sqlStatements !== undefined) {
      statements.record(record.sqlStatements, attributes);
    }
  };
}

/** What a call's span says of its record, besides its name. */
function callSpanAttributes(record: CallRecord, attributes = attributesOf(record)): Attributes {
  return {
    ...attributes,
    "quickdraw.request_id": record.requestId,
    "quickdraw.shared": record.shared,
    "quickdraw.queue_ms": record.queueMs,
    "quickdraw.response.size": record.bytes,
    ...(record.kind === undefined ? {} : { "quickdraw.kind": record.kind }),
    ...(record.sqlStatements === undefined
      ? {}
      : { "quickdraw.sql_statements": record.sqlStatements }),
  };
}

/** An error status for the failures that are the server's fault; every other code the client caused. */
function setFaultStatus(span: Span, outcome: CallOutcome): void {
  if (outcome === "INTERNAL" || outcome === "TIMEOUT") {
    span.setStatus({ code: SpanStatusCode.ERROR, message: outcome });
  }
}

function spansOn(tracer: Tracer): (record: CallRecord, attributes: Attributes) => void {
  return (record, attributes) => {
    const endTime = Date.now();
    const known = record.kind !== undefined;
    const span = tracer.startSpan(
      known ? `${record.service}.${record.method}` : `${UNKNOWN_METHOD}.${UNKNOWN_METHOD}`,
      {
        kind: SpanKind.SERVER,
        startTime: endTime - record.durationMs,
        attributes: callSpanAttributes(record, attributes),
      },
    );
    setFaultStatus(span, record.outcome);
    span.end(endTime);
  };
}

/**
 * An `onCall` handler (for `createServer` or `createDispatcher`) that records
 * each call with OpenTelemetry: the `quickdraw.*` instruments on `meter`,
 * and a span per call on `tracer`. The instruments are created once, here.
 *
 * @example
 * const server = qd.createServer({ app, services, db, onCall: otelOnCall({ meter, tracer }) });
 */
export function otelOnCall(options: OtelOnCallOptions): (record: CallRecord) => void {
  const { meter, tracer } = options;
  if (meter === undefined && tracer === undefined) {
    throw new TypeError("otelOnCall: pass a meter, a tracer, or both");
  }
  const recordMetrics = meter === undefined ? undefined : metricsOn(meter);
  const recordSpan = tracer === undefined ? undefined : spansOn(tracer);
  return (record) => {
    const attributes = attributesOf(record);
    recordMetrics?.(record, attributes);
    recordSpan?.(record, attributes);
  };
}

function collectionAttributesOf(record: CollectionReadRecord): Attributes {
  return {
    "quickdraw.service": record.known ? record.service : UNKNOWN_METHOD,
    "quickdraw.collection": record.known ? record.collection : UNKNOWN_METHOD,
    "quickdraw.kind": record.kind,
    "quickdraw.resumed": record.resumed,
    "quickdraw.outcome": record.outcome,
  };
}

function collectionMetricsOn(
  meter: Meter,
): (record: CollectionReadRecord, attributes: Attributes) => void {
  const reads = meter.createCounter("quickdraw.collection.reads", {
    description: "Collection reads (qd:col:sub, qd:col:items), by collection, kind and outcome",
    unit: "{read}",
  });
  const duration = meter.createHistogram("quickdraw.collection.duration", {
    description: "From a collection read's arrival until its reply was ready, queue wait included",
    unit: "s",
    advice: { explicitBucketBoundaries: DURATION_BUCKETS },
  });
  const size = meter.createHistogram("quickdraw.collection.response.size", {
    description: "The size of a collection read's reply as the transport sent it",
    unit: "By",
    advice: { explicitBucketBoundaries: SIZE_BUCKETS },
  });
  return (record, attributes) => {
    reads.add(1, attributes);
    duration.record(record.durationMs / 1000, attributes);
    if (record.bytes > 0) {
      size.record(record.bytes, attributes);
    }
  };
}

/** What a read's span says of its record, besides its name. */
function collectionSpanAttributes(
  record: CollectionReadRecord,
  attributes = collectionAttributesOf(record),
): Attributes {
  return {
    ...attributes,
    "quickdraw.request_id": record.requestId,
    "quickdraw.cursor": record.cursor,
    "quickdraw.queue_ms": record.queueMs,
    "quickdraw.response.size": record.bytes,
    "quickdraw.item_count": record.itemCount,
    ...(record.known ? { "quickdraw.scope": record.scope } : {}),
    ...(record.indexCount === undefined ? {} : { "quickdraw.index_count": record.indexCount }),
    ...(record.indexTruncated === true ? { "quickdraw.index_truncated": true } : {}),
  };
}

function collectionSpansOn(
  tracer: Tracer,
): (record: CollectionReadRecord, attributes: Attributes) => void {
  return (record, attributes) => {
    const endTime = Date.now();
    const name = record.known
      ? `${record.service}.${record.collection}.${record.kind}`
      : `${UNKNOWN_METHOD}.${UNKNOWN_METHOD}.${record.kind}`;
    const span = tracer.startSpan(name, {
      kind: SpanKind.SERVER,
      startTime: endTime - record.durationMs,
      attributes: collectionSpanAttributes(record, attributes),
    });
    setFaultStatus(span, record.outcome);
    span.end(endTime);
  };
}

/**
 * An `onCollectionRead` handler (for `createServer` or `createDispatcher`)
 * that records each collection read with OpenTelemetry: the
 * `quickdraw.collection.*` instruments on `meter`, and a span per read,
 * `{service}.{collection}.{kind}`, on `tracer`. The instruments are created
 * once, here.
 *
 * @example
 * const server = qd.createServer({
 *   app, services, db,
 *   onCollectionRead: otelOnCollectionRead({ meter, tracer }),
 * });
 */
export function otelOnCollectionRead(
  options: OtelOnCallOptions,
): (record: CollectionReadRecord) => void {
  const { meter, tracer } = options;
  if (meter === undefined && tracer === undefined) {
    throw new TypeError("otelOnCollectionRead: pass a meter, a tracer, or both");
  }
  const recordMetrics = meter === undefined ? undefined : collectionMetricsOn(meter);
  const recordSpan = tracer === undefined ? undefined : collectionSpansOn(tracer);
  return (record) => {
    const attributes = collectionAttributesOf(record);
    recordMetrics?.(record, attributes);
    recordSpan?.(record, attributes);
  };
}

/** Options of {@link otelOnFlush}. */
export interface OtelOnFlushOptions {
  /** Records `quickdraw.flush.wait` and `quickdraw.flush.run`. */
  readonly meter: Meter;
}

/**
 * An `onFlush` handler (for `createServer` or `createDispatcher`) that
 * records each batch of live updates with OpenTelemetry: its wait for the
 * batches before it, and its own time. The instruments are created once,
 * here.
 *
 * @example
 * const server = qd.createServer({ app, services, db, onFlush: otelOnFlush({ meter }) });
 */
export function otelOnFlush(options: OtelOnFlushOptions): (record: FlushRecord) => void {
  const { meter } = options;
  if (meter === undefined) {
    throw new TypeError("otelOnFlush: pass a meter");
  }
  const wait = meter.createHistogram("quickdraw.flush.wait", {
    description: "How long a batch of live updates waited for the batches before it",
    unit: "s",
    advice: { explicitBucketBoundaries: DURATION_BUCKETS },
  });
  const run = meter.createHistogram("quickdraw.flush.run", {
    description: "Reading what a batch of live updates changed and sending its frames",
    unit: "s",
    advice: { explicitBucketBoundaries: DURATION_BUCKETS },
  });
  return (record) => {
    wait.record(record.waitMs / 1000);
    run.record(record.runMs / 1000);
  };
}

/** Options of {@link otelTracing}. */
export interface OtelTracingOptions {
  /**
   * Starts a span per call and per read of a live list. Which of them are
   * recorded is up to its sampler, and where they go to its exporter: both
   * belong to the app's OpenTelemetry SDK, which quickdraw never starts.
   */
  readonly tracer: Tracer;
}

/**
 * One event per stage the call reached, at the moment it entered it, with
 * how long it was in it. `startedAt` is when the call arrived, on
 * `performance.now()`'s clock.
 */
function addStages(span: Span, { queueMs, stages }: CallRecord, startedAt: number): void {
  let at = startedAt + queueMs;
  for (const [stage, ms] of Object.entries<number>({ ...stages })) {
    if (ms > 0) {
      span.addEvent(`quickdraw.${stage}`, { "quickdraw.duration_ms": ms }, at);
    }
    at += ms;
  }
}

const ignored = (): void => undefined;

/** Writes a finished call or read onto its span. */
function describeWork(
  span: Span,
  record: CallRecord | CollectionReadRecord,
  startedAt: number,
): void {
  if ("collection" in record) {
    span.setAttributes(collectionSpanAttributes(record));
  } else {
    span.setAttributes(callSpanAttributes(record));
    addStages(span, record, startedAt);
  }
  span.setAttribute("quickdraw.duration_ms", record.durationMs);
  setFaultStatus(span, record.outcome);
}

/**
 * The server's `tracing` (for `createServer` or `createDispatcher`) on
 * OpenTelemetry: runs each call, and each read of a live list, inside its
 * own span, `{service}.{method}` or `{service}.{collection}.{kind}`, so every
 * span started meanwhile is its child: the queries of
 * `@prisma/instrumentation`, an instrumented `fetch`, the app's own. That
 * takes the context manager an OpenTelemetry SDK for Node registers; without
 * one the spans exist and nothing nests.
 *
 * A span lasts until the live updates its call's writes sent are out, but
 * no longer than its reply when the time limit answered it;
 * `quickdraw.duration_ms` is the time to the reply, as in the log. A call no
 * sampler picks sets its context all the same, so that its queries follow
 * its decision and start no traces of their own; its log entry says so
 * (`trace_sampled`).
 *
 * @example
 * const server = qd.createServer({ app, services, db, tracing: otelTracing({ tracer }) });
 */
export function otelTracing(options: OtelTracingOptions): ServerTracing {
  const { tracer } = options;
  if (typeof tracer?.startActiveSpan !== "function") {
    throw new TypeError("otelTracing: pass a tracer");
  }
  return Object.freeze({
    run<T>({ kind, service, name, transport }: TraceStart, work: TracedWork<T>): Promise<T> {
      return tracer.startActiveSpan(
        `${service}.${name}`,
        {
          // A call a handler makes, or a job, is work inside the server.
          kind: transport === "internal" ? SpanKind.INTERNAL : SpanKind.SERVER,
          // All a sampler can decide by, besides the name.
          attributes: {
            "quickdraw.service": service,
            ...(kind === "call" ? { "quickdraw.method": name } : {}),
            "quickdraw.transport": transport,
          },
        },
        (span) => {
          if (!span.isRecording()) {
            // Not sampled: its context is all there is to it.
            return work(ignored);
          }
          const startedAt = performance.now();
          return work((record) => describeWork(span, record, startedAt)).finally(() => span.end());
        },
      );
    },
    ids() {
      const active = trace.getActiveSpan()?.spanContext();
      // A tracer without an SDK behind it makes spans whose ids are all zeros.
      return active === undefined || active.traceId === INVALID_TRACEID
        ? undefined
        : {
            trace_id: active.traceId,
            span_id: active.spanId,
            trace_sampled: (active.traceFlags & TraceFlags.SAMPLED) !== 0,
          };
    },
  });
}
