// The method pipeline: the one path every call takes, whatever transport it
// arrived on (RFC 0003 section 9). It replaces 4.1's per-method socket
// listener (4.1 `src/server/ServiceRegistry.ts:271-407`):
//
//   1. look up the method                       NOT_FOUND
//   2. take a query slot on the connection      RATE_LIMITED, CANCELLED
//   3. validate the input                       VALIDATION
//   4. check the principal's kind and claims,   UNAUTHENTICATED, FORBIDDEN
//      then authorize                           UNAUTHENTICATED, FORBIDDEN
//   5. answer "not modified" when the caller's version is current
//   6. join an identical shared run in flight
//   7. run the handler in a unit of work        TIMEOUT, CANCELLED
//   8. project and check the output             INTERNAL
//      then strip field tiers for this caller (one copy, encoded
//      once, per group of a shared run's callers who see the same fields)
//   9. respond, flush, and emit one completion record
//
// The time limit starts once the call is admitted (after step 2) and covers
// steps 3 to 8; a query's cancel signal does too. Either answers the caller
// at once, and work already started (a slow access check, a handler that
// ignores its signal) runs on unanswered: what such a handler writes still
// commits, and is flushed when it settles (`flushRun` warns about it after
// `TIMEOUT`). A query keeps its slot until that work has settled, so a
// connection never runs more of it than its cap.
//
// The record of a call says how long each of steps 3 to 8 took
// (`CallStages`), the lookup with step 3, and how long it waited in step 2.
// One ends where the next begins, so a call only notes when it entered each:
// one reading of the clock per stage, taken before the stage's work starts,
// since part of that work is synchronous. The durations are worked out once,
// when the call is answered (`stagesOf`), and add up to the whole.
//
// With the app's `tracing` (`../observability/tracing.ts`), all nine steps
// run inside the call's span, so the queries of any of them, the flush's
// included, are inside it, and the log entry names the span. Without it
// nothing is added.

import { checkKindAndClaims } from "../access/claims";
import { createConcurrencyLimiter, type ConcurrencyLimiter, type QuerySlot } from "./concurrency";
import { throwIfCancelled, toQuickdrawError } from "./errors";
import { execute, forCaller, type ExecuteCall } from "./execute";
import { describeError, type CallOutcome, type CallRecord, type CallStages } from "./metrics";
import type { DispatchRequest, DispatchResult, SharedData } from "./request";
import type { PipelineSettings } from "./settings";
import { createShareTable, type ShareTable } from "./share";
import {
  admit,
  contextFor,
  currentVersion,
  lookup,
  startTimeLimit,
  untilStopped,
  versionOfResult,
  type TimeLimit,
} from "./stages";
import { parseInput } from "./validation";

export type { DispatchRequest, DispatchResult };

/** A run of a handler, which identical shared calls join (`run.ts`). */
type Run = NonNullable<ExecuteCall["run"]>;

/**
 * Runs one call through the pipeline. Resolves once the reply was sent,
 * flushed and recorded. It never rejects, except in a test app made with
 * `strictWarnings`, where an oversized reply, or a call one connection
 * repeats in a loop (`../devWarnings.ts`), rejects with its `DevWarningError` once it
 * was sent and recorded.
 */
export type Dispatch = (request: DispatchRequest) => Promise<DispatchResult>;

interface Pipeline {
  readonly settings: PipelineSettings;
  readonly limiter: ConcurrencyLimiter;
  readonly shares: ShareTable<Run>;
  /** The pipeline's own dispatch function, which `ctx.services` calls through. */
  dispatch: Dispatch;
}

interface CallState extends ExecuteCall {
  readonly request: DispatchRequest;
  /** When the call arrived, and when it entered the stages it reached; 0 for one it did not. */
  readonly startedAt: number;
  accessAt: number;
  versionAt: number;
  handlerAt: number;
  signal: AbortSignal | undefined;
  expired: AbortSignal | undefined;
  kind: CallRecord["kind"];
  queueMs: number;
  /** The work of the stage the call is in, or last finished. It may outlive the call's answer. */
  stageWork: Promise<unknown> | undefined;
  /** The shared copy the call's data is, handed to `respond` with its result. */
  sharedData: SharedData | undefined;
  /** The call's time limit, once the call is admitted. */
  timeoutMs: number | undefined;
  /** The method's own `slowMs`, once it is known. */
  slowMs: number | undefined;
  /**
   * True once the call answered `TIMEOUT` at its own time limit (not one its
   * handler threw): the run it started may go on, and commit, unanswered.
   */
  timedOut: boolean;
}

/**
 * One of steps 3 to 5: waits for `work` until the call's signal stops it
 * (`CANCELLED` or `TIMEOUT`), and keeps it as the call's stage work.
 */
function stage<T>(call: CallState, work: T | PromiseLike<T>): Promise<T> {
  const running = Promise.resolve(work);
  call.stageWork = running;
  return untilStopped(running, call.signal);
}

/** Steps 3 to 8, for a call that has its method, its time limit and, for a query, its slot. */
async function proceed(
  pipeline: Pipeline,
  call: CallState,
  target: ReturnType<typeof lookup>,
): Promise<DispatchResult> {
  const { settings } = pipeline;
  const { request } = call;
  const label = `${target.service.name}.${target.method.name}`;
  const input = await stage(call, parseInput(target.method.input, request.input, label));
  // The method's `kinds` (`../access/kinds.ts`), then its `claims`
  // (`../access/claims.ts`): outside the access engine, so before any Admin
  // bypass, and before the app's context runs. An anonymous caller is left
  // to the form by `kinds`, and refused by `claims`.
  checkKindAndClaims(target.method, request.principal, input, label);
  const ctx = contextFor(settings, request, call.requestId, target, call.signal, pipeline.dispatch);
  const access = {
    service: target.service,
    method: target.method.name,
    principal: request.principal,
    input,
    ctx,
  };
  call.accessAt = performance.now();
  await stage(call, settings.access.authorize(target.method.access, access));
  call.versionAt = performance.now();
  const version = await stage(call, currentVersion(settings, target, input, ctx));
  if (version !== undefined && request.v === version) {
    return { ok: true, notModified: true, version };
  }
  call.handlerAt = performance.now();
  const outcome = await execute(settings, pipeline.shares, target, call, input, ctx);
  if (!outcome.ok) {
    return { ok: false, error: outcome.error };
  }
  if (call.outputAt === 0) {
    // It joined a run, whose result was checked on the call that started it.
    call.outputAt = performance.now();
  }
  const { data, shared } = await stage(call, forCaller(settings, target, call, outcome.value));
  call.sharedData = shared;
  const reported = versionOfResult(settings, target, { input, ctx, version }, data);
  return reported === undefined ? { ok: true, data } : { ok: true, data, version: reported };
}

/**
 * Frees what a call held. The slot goes back to its connection once nothing
 * the call started is still running: the stage it was answered in the middle
 * of, or the handler run it started. The clock stops now, or, for a call that
 * started a run, once that run settles: the run ends at this call's time
 * limit, whichever of its callers is still waiting.
 */
function release(call: CallState, slot: QuerySlot | undefined, limit: TimeLimit | undefined): void {
  const { run } = call;
  if (run === undefined) {
    limit?.stop();
  } else if (limit !== undefined) {
    void run.outcome.then(limit.stop);
  }
  if (slot === undefined) {
    return;
  }
  // The handler run this call started, and the stage it is in or last
  // finished (for a call that started a run, the per-caller strip after it).
  const running = [run?.handlerDone, call.stageWork].filter(
    (work): work is Promise<unknown> => work !== undefined,
  );
  if (running.length === 0) {
    slot.release();
    return;
  }
  void Promise.allSettled(running).then(slot.release);
}

/** Steps 1 to 8. Every failure becomes a result; the slot is freed however the call ends. */
async function settle(pipeline: Pipeline, call: CallState): Promise<DispatchResult> {
  let slot: QuerySlot | undefined;
  let limit: TimeLimit | undefined;
  try {
    const target = lookup(pipeline.settings.registry, call.request);
    call.kind = target.method.kind;
    call.slowMs = target.method.slowMs;
    // Only a query can be cancelled.
    const cancel = target.method.kind === "query" ? call.request.signal : undefined;
    throwIfCancelled(cancel);
    slot = await admit(pipeline.limiter, call.request, target, cancel);
    call.queueMs = slot?.queueMs ?? 0;
    call.timeoutMs = target.method.timeoutMs ?? pipeline.settings.limits.callTimeoutMs;
    limit = startTimeLimit(call.timeoutMs, cancel);
    call.signal = limit.signal;
    call.expired = limit.expired;
    return await proceed(pipeline, call, target);
  } catch (error) {
    return { ok: false, error: toQuickdrawError(error) };
  } finally {
    release(call, slot, limit);
  }
}

/**
 * Step 9a: hands the result to the transport, which reports the reply's
 * size, with the shared copy its data is when it came from a shared run.
 */
function respond(settings: PipelineSettings, call: CallState, result: DispatchResult): number {
  const { respond: send } = call.request;
  if (send === undefined) {
    return 0;
  }
  const { sharedData } = call;
  const shared =
    result.ok && result.notModified !== true && sharedData?.data === result.data
      ? sharedData
      : undefined;
  try {
    const bytes = shared === undefined ? send(result) : send(result, shared);
    return typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  } catch (error) {
    settings.logger.error("A transport failed to send a reply", {
      category: "quickdraw.call",
      requestId: call.requestId,
      error: describeError(error),
    });
    return 0;
  }
}

/**
 * Warns, in every environment, that a call answered `TIMEOUT` while its
 * handler went on to commit `writes`: its caller saw a failure, yet the
 * writes are durable, and the flush pushes them.
 */
function warnLateWrites(settings: PipelineSettings, call: CallState, writes: number): void {
  const { timeoutMs } = call;
  if (!call.timedOut || timeoutMs === undefined || writes === 0) {
    return;
  }
  const { service, method } = call.request;
  settings.logger.warn(
    `${service}.${method} answered TIMEOUT after ${timeoutMs} ms, and its handler went on to commit ${writes} ${writes === 1 ? "write" : "writes"}; set timeoutMs above its slowest path, or check ctx.signal before writing`,
    { category: "quickdraw.call", requestId: call.requestId, service, method, timeoutMs, writes },
  );
}

/**
 * Step 9b: flushes the run this call started, once its handler has settled.
 * A handler still running after `TIMEOUT` or `CANCELLED` is flushed when it
 * settles, without holding up this call; one that answered `TIMEOUT` and
 * flushes writes is warned about (`warnLateWrites`), once per run, since
 * only the call that started a run flushes it.
 */
async function flushRun(settings: PipelineSettings, call: CallState): Promise<void> {
  const { run } = call;
  if (run === undefined) {
    return;
  }
  const flush = async (): Promise<void> => {
    // Before the flush hands them to the sink, which empties the unit.
    warnLateWrites(settings, call, run.unit.recorded ?? 0);
    try {
      await run.unit.flush();
    } catch (error) {
      settings.logger.error("Flushing a call's writes failed; its reply was already sent", {
        category: "quickdraw.call",
        requestId: call.requestId,
        error: describeError(error),
      });
    }
  };
  if (run.handlerSettled) {
    await flush();
    return;
  }
  void run.handlerDone.then(flush);
}

/**
 * How long the call was in each stage, now that it is answered: a stage
 * lasted until the next one the call entered, or until the answer.
 */
function stagesOf(call: CallState, answeredAt: number): CallStages {
  const { accessAt, versionAt, handlerAt, outputAt } = call;
  return {
    // Every call has the first: all its time before the access check, but for the wait for a slot.
    input: (accessAt || answeredAt) - call.startedAt - call.queueMs,
    access: accessAt === 0 ? 0 : (versionAt || answeredAt) - accessAt,
    version: versionAt === 0 ? 0 : (handlerAt || answeredAt) - versionAt,
    handler: handlerAt === 0 ? 0 : (outputAt || answeredAt) - handlerAt,
    output: outputAt === 0 ? 0 : answeredAt - outputAt,
  };
}

/**
 * True for a query that was cancelled while it waited for a slot: it had
 * none yet, so no time limit either. A full queue refuses one at once.
 */
function leftQueue(call: CallState, result: DispatchResult): boolean {
  return call.timeoutMs === undefined && !result.ok && result.error.code === "CANCELLED";
}

function outcomeOf(result: DispatchResult): CallOutcome {
  if (!result.ok) {
    return result.error.code;
  }
  return result.notModified === true ? "not-modified" : "ok";
}

function recordOf(
  call: CallState,
  result: DispatchResult,
  measured: Pick<CallRecord, "durationMs" | "stages" | "bytes">,
): CallRecord {
  const { request } = call;
  return {
    service: request.service,
    method: request.method,
    kind: call.kind,
    transport: request.transport,
    requestId: call.requestId,
    outcome: outcomeOf(result),
    durationMs: measured.durationMs,
    queueMs: call.queueMs,
    stages: measured.stages,
    bytes: measured.bytes,
    shared: call.shared,
    sqlStatements: call.run?.unit.sqlStatements,
  };
}

/** Builds the pipeline's `Dispatch` function over the resolved settings. */
export function createPipeline(settings: PipelineSettings): Dispatch {
  const pipeline: Pipeline = {
    settings,
    limiter: createConcurrencyLimiter({
      maxInFlight: settings.limits.maxInFlightQueries,
      maxQueued: settings.limits.maxQueuedQueries,
      retryAfterMs: settings.limits.retryAfterMs,
    }),
    shares: createShareTable<Run>(),
    dispatch: () => Promise.reject(new Error("the pipeline is being created")),
  };
  const answer = async (
    request: DispatchRequest,
    requestId = request.requestId,
    done?: (record: CallRecord) => void,
  ): Promise<DispatchResult> => {
    const call: CallState = {
      request,
      startedAt: performance.now(),
      accessAt: 0,
      versionAt: 0,
      handlerAt: 0,
      outputAt: 0,
      requestId: requestId ?? crypto.randomUUID(),
      transport: request.transport,
      principal: request.principal,
      signal: undefined,
      expired: undefined,
      kind: undefined,
      queueMs: 0,
      stageWork: undefined,
      shared: false,
      run: undefined,
      source: undefined,
      sharedData: undefined,
      timeoutMs: undefined,
      slowMs: undefined,
      timedOut: false,
    };
    const result = await settle(pipeline, call);
    const answeredAt = performance.now();
    const durationMs = answeredAt - call.startedAt;
    if (leftQueue(call, result)) {
      call.queueMs = durationMs;
    }
    // Now: a run the call left may still enter its output check after this.
    const stages = stagesOf(call, answeredAt);
    call.timedOut = !result.ok && result.error.code === "TIMEOUT" && call.expired?.aborted === true;
    const bytes = respond(settings, call, result);
    await flushRun(settings, call);
    const record = recordOf(call, result, { durationMs, stages, bytes });
    done?.(record);
    settings.record(record, {
      error: result.ok ? undefined : result.error,
      userId: request.principal?.userId,
      slowMs: call.slowMs,
    });
    settings.loops.call(request, record.outcome);
    return result;
  };
  pipeline.dispatch = (request) => answer(request);
  const { tracing, registry } = settings;
  if (tracing !== undefined) {
    pipeline.dispatch = (request) => {
      const { service, method, transport, requestId = crypto.randomUUID() } = request;
      return tracing.run(
        { kind: "call", service, name: method, requestId, transport },
        registry.find(service, method) !== undefined,
        (done) => answer(request, requestId, done),
      );
    };
  }
  return pipeline.dispatch;
}
