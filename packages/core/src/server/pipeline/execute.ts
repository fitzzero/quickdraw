// The pipeline stages that run the handler (RFC 0003 section 9, steps 6 to
// 8): join an identical run in flight when the query shares, otherwise start
// one inside a unit of work, then project a projection output's rows, or
// reduce a schema output to what its schema declares (`schemaOutput.ts`),
// and check the result against the contract. Field tiers are stripped later,
// per caller (`tiers.ts`), because a shared run's result goes to every
// caller; callers who see the same fields share one copy (`replies.ts`).

import { QuickdrawError } from "../../protocol/errors";
import {
  NEVER_ABORTED,
  watchCallerReads,
  withSignal,
  type AnyContext,
  type CallerMember,
} from "../context";
import { projectOutput } from "../emit/projection";
import { warnTieredReply } from "../emit/tieredOutputs";
import type { RegisteredMethod } from "../registry";
import { isKitHandler } from "../service";
import { startRun, type Outcome, type Run } from "./run";
import { deepFreeze, shareKey, type ShareTable } from "./share";
import type { PipelineSettings } from "./settings";
import { outputIssues } from "./validation";

export { forCaller } from "./replies";

/** What `execute` needs to know about the call, and what it reports back. */
export interface ExecuteCall {
  readonly requestId: string;
  readonly transport: AnyContext["transport"];
  readonly principal: AnyContext["principal"];
  /**
   * Aborts when the caller cancels (a query; a mutation cannot be cancelled)
   * or the call's time limit passes. The call then leaves the run it joined.
   */
  readonly signal: AbortSignal | undefined;
  /** Aborts when the call's time limit passes. A run this call starts ends with it. */
  readonly expired: AbortSignal | undefined;
  /**
   * When the call entered its `output` stage (`performance.now()`), 0 until
   * then: the run a call starts sets it as it begins to check the handler's
   * result, while the call still waits for it.
   */
  outputAt: number;
  /** Set when the result came from another call's run. */
  shared: boolean;
  /** Set when this call started the run, and so flushes it. */
  run: Run | undefined;
  /** The shared run this call takes its result from, started or joined; unset when it runs unshared. */
  source: Run | undefined;
}

/** The handler's result in the shape its output sends: a projection's rows, or what a schema declares. */
function shaped(target: RegisteredMethod, returned: unknown): unknown {
  const { projection, schemaOutput } = target.method;
  if (projection !== undefined) {
    return projectOutput(projection, returned);
  }
  return schemaOutput === undefined ? returned : schemaOutput.pick(returned);
}

/**
 * Step 8: projects a projection output's rows (RFC 0003 section 6: the
 * projection's keys only, dates as ISO strings) or reduces a schema output
 * to what its schema declares (`schemaOutput.ts`), on every transport and
 * whatever `outputValidation` is; checks the result against the method's
 * output, and freezes shared results.
 */
async function accept(
  settings: PipelineSettings,
  target: RegisteredMethod,
  returned: unknown,
): Promise<Outcome> {
  const { service, method } = target;
  const value = shaped(target, returned);
  if (settings.warnings.enabled) {
    warnTieredReply(target, value, settings.warnings);
  }
  if (settings.outputValidation) {
    const issues = await outputIssues(method.output, value);
    if (issues !== undefined) {
      const error = new QuickdrawError(
        "INTERNAL",
        `${service.name}.${method.name} returned a value that does not match its contract output`,
        { issues },
      );
      return { ok: false, error };
    }
  }
  const freeze = method.share !== undefined && settings.freezeSharedResults;
  return { ok: true, value: freeze ? deepFreeze(value) : value };
}

/**
 * The development warning of a `share: "all"` run whose handler read who
 * the caller is: the run has the first caller's, and every caller gets its
 * result. Strict, it throws inside the read, and the run ends `INTERNAL`.
 */
function warnSharedRead(
  settings: PipelineSettings,
  target: RegisteredMethod,
  member: CallerMember,
): void {
  settings.warnings.warn({
    kind: "shared-principal",
    service: target.service.name,
    method: target.method.name,
    subject: member,
    message:
      `its handler read ctx.${member} in a run every caller shares (share: "all"): the run sees the first ` +
      `caller's ctx.${member}, and every caller gets its result, another principal's included. A result ` +
      `shared across principals must depend on the input only: read nothing of the caller (copying or ` +
      `logging ctx reads it too), or use share: "caller"`,
    meta: { member },
  });
}

/** Steps 6 to 8 for one authorized call with its parsed input. */
export function execute(
  settings: PipelineSettings,
  shares: ShareTable<Run>,
  target: RegisteredMethod,
  call: ExecuteCall,
  input: unknown,
  ctx: AnyContext,
): Promise<Outcome> {
  const { service, method } = target;
  const key =
    method.share === undefined
      ? undefined
      : shareKey(
          service.name,
          method.name,
          method.share === "all"
            ? "*"
            : { principal: call.principal, transport: call.transport, mcp: ctx.mcp },
          input,
        );
  const existing = key === undefined ? undefined : shares.get(key);
  if (existing !== undefined && existing.settled?.ok !== false) {
    call.shared = true;
    call.source = existing;
    return existing.join(call.signal);
  }
  const unit = settings.unitOfWork.begin({
    service: service.name,
    method: method.name,
    kind: method.kind,
    requestId: call.requestId,
    transport: call.transport,
    sink: settings.flushSink,
    warnings: settings.warnings,
  });
  // A kit's handler is framework code: the development checks are for the app's.
  const kit = isKitHandler(method.handler);
  const watch = settings.warnings.enabled && !kit && method.share === "all";
  const run = startRun({
    // The pipeline starts every call's time limit at admission, before this.
    timeLimit: call.expired ?? NEVER_ABORTED,
    unit,
    invoke: (signal) => {
      // Watched after withSignal, whose copy of ctx reads every member.
      const runCtx = withSignal(ctx, signal);
      const handlerCtx = watch
        ? watchCallerReads(runCtx, (member) => warnSharedRead(settings, target, member))
        : runCtx;
      return method.handler({ input, ctx: handlerCtx, db: settings.db });
    },
    quiet: settings.warnings.enabled && kit,
    accept: (value) => {
      call.outputAt = performance.now();
      return accept(settings, target, value);
    },
  });
  call.run = run;
  if (key !== undefined) {
    shares.add(key, run, method.ttlMs);
    call.source = run;
  }
  return run.join(call.signal);
}
