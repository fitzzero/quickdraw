import { context } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  BasicTracerProvider,
  BatchSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
  type SpanExporter,
} from "@opentelemetry/sdk-trace-base";
import { otelTracing } from "../../packages/core/src/server/observability/otel";

/** Takes every batch and sends it nowhere: what a script measures is the server's work, not a network's. */
const nowhere: SpanExporter = {
  export: (_spans, done) => done({ code: 0 }),
  shutdown: () => Promise.resolve(),
};

/**
 * Tracing as an app sets it up in production: a context that follows async
 * work, a sampler that picks `share` of the calls and lets their queries
 * follow, and spans exported in batches.
 */
export function sampledTracing(share: number): ReturnType<typeof otelTracing> {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  const provider = new BasicTracerProvider({
    sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(share) }),
    spanProcessors: [new BatchSpanProcessor(nowhere)],
  });
  return otelTracing({ tracer: provider.getTracer("bench") });
}
