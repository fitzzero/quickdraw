// Traces of a server that `defineApp` starts: each call as a span with its
// queries inside, sent over OTLP to any OpenTelemetry backend. They are off
// until OTEL_EXPORTER_OTLP_ENDPOINT is set.
//
// What they need is loaded only then. It takes a tenth of a second, and where
// a server sleeps until somebody comes, that person waits for its start. So
// those packages are peers that may be missing, and at the top of this file
// they give nothing but their types.

import type { SpanExporter } from "@opentelemetry/sdk-trace-node";
import { errorText, type Logger } from "../../contract/logger";
import type { ServerTracing } from "../observability/tracing";
import { isDevelopmentEnv } from "./settings";

/** How long a stop waits for the last spans to leave: a backend that is down must not hold it. */
const STOP_TIMEOUT_MS = 3_000;

/** Running traces, or none. */
export interface Traces {
  /** For `createServer({ tracing })`: a span per call. `undefined` when they are off. */
  readonly tracing: ServerTracing | undefined;
  /** Sends the spans that are still in memory, for 3 seconds at most. Never rejects. */
  readonly stop: () => Promise<void>;
}

/** Whose traces they are. */
export interface TracesOptions {
  /** The app's name there, unless OTEL_SERVICE_NAME says another. */
  readonly name: string;
  readonly version?: string | undefined;
  readonly logger: Logger;
}

const OFF: Traces = { tracing: undefined, stop: () => Promise.resolve() };

/** What traces need, in the order of {@link load}. The last one is what `./server/otel` needs. */
const PACKAGES = [
  "@opentelemetry/sdk-trace-node",
  "@opentelemetry/exporter-trace-otlp-proto",
  "@opentelemetry/resources",
  "@prisma/instrumentation",
  "@opentelemetry/api",
];

const load = () =>
  [
    import("@opentelemetry/sdk-trace-node"),
    import("@opentelemetry/exporter-trace-otlp-proto"),
    import("@opentelemetry/resources"),
    import("@prisma/instrumentation"),
    import("../observability/otel"),
  ] as const;

function isNotFound(result: PromiseSettledResult<unknown> | undefined): boolean {
  return (
    result?.status === "rejected" &&
    (result.reason as { readonly code?: unknown } | null)?.code === "ERR_MODULE_NOT_FOUND"
  );
}

/** Where the traces go, or `undefined`: they are off. */
function endpointOf(env: NodeJS.ProcessEnv): string | undefined {
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  return endpoint === "" ? undefined : endpoint;
}

/** The share of traces to keep: OTEL_TRACES_SAMPLER_ARG, else all in development and a tenth elsewhere. */
function ratioOf(env: NodeJS.ProcessEnv): number {
  const set = env.OTEL_TRACES_SAMPLER_ARG?.trim() ?? "";
  if (set !== "") {
    return Number(set);
  }
  return isDevelopmentEnv(env) ? 1 : 0.1;
}

/** What is wrong with the settings for traces, while they are on. Whether the endpoint answers is no part of that. */
export function tracesProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  const endpoint = endpointOf(env);
  if (endpoint === undefined) {
    return [];
  }
  const problems: string[] = [];
  // The exporter reads the variable itself, and would send what it can't read to localhost
  if (!/^https?:\/\//i.test(endpoint) || !URL.canParse(endpoint)) {
    problems.push("OTEL_EXPORTER_OTLP_ENDPOINT must be an http:// or https:// URL");
  }
  const ratio = ratioOf(env);
  if (!(ratio >= 0 && ratio <= 1)) {
    const set = env.OTEL_TRACES_SAMPLER_ARG?.trim();
    problems.push(`OTEL_TRACES_SAMPLER_ARG must be a number from 0 to 1, not "${set}"`);
  }
  return problems;
}

/** Says the first failed export of an outage: OpenTelemetry itself drops the spans and says nothing. */
function warnOnce(exporter: SpanExporter, logger: Logger): SpanExporter {
  let failing = false;
  return {
    export: (spans, done) => {
      exporter.export(spans, (result) => {
        const { error } = result;
        if (error !== undefined && !failing) {
          const text = errorText(error);
          logger.warn("Traces are not reaching OTEL_EXPORTER_OTLP_ENDPOINT, and are dropped", {
            category: "quickdraw.traces",
            // A refused connection to a name with two addresses has a code alone
            error: text === "" ? (error as { readonly code?: unknown }).code : text,
          });
        }
        failing = error !== undefined;
        done(result);
      });
    },
    shutdown: () => exporter.shutdown(),
  };
}

/**
 * Starts the traces when OTEL_EXPORTER_OTLP_ENDPOINT is set, and otherwise
 * loads and does nothing. `problems` when they can't start: a setting is
 * wrong, or packages aren't there.
 */
export async function startTraces(
  options: TracesOptions,
): Promise<Traces | { readonly problems: readonly string[] }> {
  if (endpointOf(process.env) === undefined) {
    return OFF;
  }
  const problems = tracesProblems();
  if (problems.length > 0) {
    return { problems };
  }
  const found = await Promise.allSettled(load());
  const missing = PACKAGES.filter((_name, index) => isNotFound(found[index]));
  if (missing.length > 0) {
    return {
      problems: [
        `OTEL_EXPORTER_OTLP_ENDPOINT is set, and traces need packages that are not installed. Add ${missing.join(" ")}`,
      ],
    };
  }
  const [
    { BatchSpanProcessor, NodeTracerProvider, ParentBasedSampler, TraceIdRatioBasedSampler },
    { OTLPTraceExporter },
    { resourceFromAttributes },
    { PrismaInstrumentation },
    { otelTracing },
  ] = await Promise.all(load());
  const { name, version, logger } = options;
  const ratio = ratioOf(process.env);
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({
      "service.name": process.env.OTEL_SERVICE_NAME ?? name,
      ...(version !== undefined && { "service.version": version }),
    }),
    sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(ratio) }),
    spanProcessors: [new BatchSpanProcessor(warnOnce(new OTLPTraceExporter(), logger))],
  });
  // Registers the context manager too, which puts a query inside its call
  provider.register();
  const prismaSpans = new PrismaInstrumentation();
  prismaSpans.setTracerProvider(provider);
  prismaSpans.enable();
  logger.info(`Tracing is on: ${ratio * 100}% of traces are sent`);

  return {
    tracing: otelTracing({ tracer: provider.getTracer("quickdraw") }),
    stop: async () => {
      const timeout = new Promise<void>((resolve) => {
        setTimeout(resolve, STOP_TIMEOUT_MS).unref();
      });
      // A failed last export has been logged already
      await Promise.race([provider.shutdown().catch(() => undefined), timeout]);
    },
  };
}
