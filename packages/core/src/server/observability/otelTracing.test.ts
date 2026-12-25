// `otelTracing` (`otel.ts`) with OpenTelemetry's own SDK, an in-memory
// exporter and a context that follows async work: each call is a span, and
// whatever starts while it runs is inside it. The seam itself, with tracers
// that misbehave, is in `tracing.test.ts`.

import { context, SpanKind, SpanStatusCode, trace, type Tracer } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  ParentBasedSampler,
  SamplingDecision,
  SimpleSpanProcessor,
  type ReadableSpan,
  type Sampler,
} from "@opentelemetry/sdk-trace-base";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  alice,
  bob,
  deferred,
  project,
  qd,
  setup,
  task,
  taskDefaults,
  taskRow,
  tick,
} from "../__tests__/fixtures";
import { custom, type CollectionReadRecord, type PipelineOptions } from "../index";
import { createWriteTracker } from "../uow/unitOfWork";
import { otelTracing } from "./otel";

const providers: BasicTracerProvider[] = [];

function followAsyncWork(): void {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
}

beforeAll(followAsyncWork);

afterAll(() => {
  context.disable();
});

afterEach(async () => {
  await Promise.all(providers.splice(0).map(async (provider) => await provider.shutdown()));
});

/** A tracer, and the spans it exported, in the order they ended. */
function recording(sampler?: Sampler) {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({
    ...(sampler === undefined ? {} : { sampler }),
    spanProcessors: [new SimpleSpanProcessor(exporter)],
  });
  providers.push(provider);
  const spans = (): ReadableSpan[] => exporter.getFinishedSpans();
  const named = (name: string): ReadableSpan[] => spans().filter((span) => span.name === name);
  const only = (name: string): ReadableSpan => {
    const [span, ...more] = named(name);
    if (span === undefined || more.length > 0) {
      throw new Error(`expected one span ${name}, got: ${spans().map((each) => each.name)}`);
    }
    return span;
  };
  return { tracer: provider.getTracer("test"), spans, named, only };
}

/** What a database's instrumentation does for a query: a span under whatever span is active. */
async function queryOn(tracer: Tracer, name = "db.query", ms = 0): Promise<void> {
  const span = tracer.startSpan(name);
  await tick(ms);
  span.end();
}

const parentOf = (span: ReadableSpan | undefined): string | undefined =>
  span?.parentSpanContext?.spanId;
const idOf = (span: ReadableSpan | undefined): string | undefined => span?.spanContext().spanId;
const millis = ([seconds, nanos]: readonly [number, number]): number =>
  seconds * 1_000 + nanos / 1e6;

type Row = ReturnType<typeof taskRow>;

/** A traced dispatcher whose `get` runs `handler`. */
function traced(
  tracer: Tracer,
  handler: (id: string) => Row | Promise<Row>,
  options: PipelineOptions = {},
) {
  const service = qd.defineService(task, {
    methods: {
      ...taskDefaults,
      get: { access: "public", rowless: true, handler: ({ input }) => handler(input.id) },
    },
  });
  const app = setup([service], { tracing: otelTracing({ tracer }), ...options });
  const get = (id = "t1", requestId = id) =>
    app.call({ method: "get", input: { id }, requestId, connectionId: "c1" });
  return { ...app, get };
}

describe("otelTracing", () => {
  it("makes a call a span: its name, what its record says, and an event for each stage", async () => {
    const { tracer, only } = recording();
    const app = traced(tracer, async () => {
      await tick(20);
      return taskRow();
    });
    await app.get("t1", "req-1");
    const span = only("taskService.get");
    const [record] = app.records;
    expect(span.kind).toBe(SpanKind.SERVER);
    expect(span.status).toEqual({ code: SpanStatusCode.UNSET });
    expect(span.attributes).toEqual({
      "quickdraw.service": "taskService",
      "quickdraw.method": "get",
      "quickdraw.kind": "query",
      "quickdraw.transport": "socket",
      "quickdraw.outcome": "ok",
      "quickdraw.request_id": "req-1",
      "quickdraw.shared": false,
      "quickdraw.queue_ms": 0,
      "quickdraw.duration_ms": record?.durationMs,
      "quickdraw.response.size": 0,
    });
    const { stages } = record ?? { stages: undefined };
    expect(span.events.map(({ name, attributes }) => [name, attributes])).toEqual(
      (["input", "access", "version", "handler", "output"] as const).map((stage) => [
        `quickdraw.${stage}`,
        { "quickdraw.duration_ms": stages?.[stage] },
      ]),
    );
    // Each where the call entered it, within the span.
    const times = [span.startTime, ...span.events.map((event) => event.time), span.endTime].map(
      (time) => millis(time) - millis(span.startTime),
    );
    expect(times).toEqual([...times].sort((a, b) => a - b));
    const [, , , , handlerAt = 0, outputAt = 0] = times;
    expect(outputAt - handlerAt).toBeCloseTo(stages?.handler ?? 0, 0);
    expect(outputAt - handlerAt).toBeGreaterThan(15);
  });

  it("puts what the access check and the handler start inside the call's span", async () => {
    const { tracer, only } = recording();
    const service = qd.defineService(task, {
      methods: {
        ...taskDefaults,
        get: {
          access: custom(async () => {
            await queryOn(tracer, "db.access");
            return true;
          }),
          rowless: true,
          handler: async ({ input }) => {
            await tick();
            await queryOn(tracer, "db.handler");
            return taskRow(input);
          },
        },
      },
    });
    const { call } = setup([service], { tracing: otelTracing({ tracer }) });
    await call({ method: "get", input: { id: "t1" } });
    const span = only("taskService.get");
    expect(parentOf(span)).toBeUndefined();
    for (const name of ["db.access", "db.handler"]) {
      const child = only(name);
      expect(parentOf(child)).toBe(idOf(span));
      expect(child.spanContext().traceId).toBe(span.spanContext().traceId);
    }
  });

  it("puts the flush of a call's writes inside its span, which ends after it", async () => {
    const { tracer, spans, named } = recording();
    const tracker = createWriteTracker({ development: false });
    const service = qd.defineService(task, {
      methods: {
        ...taskDefaults,
        rename: {
          access: "authenticated",
          rowless: true,
          handler: ({ input }) => {
            tracker.record([{ model: "task", id: input.id, op: "update", fields: ["title"] }]);
            return taskRow(input);
          },
        },
      },
    });
    const { call } = setup([service], {
      tracing: otelTracing({ tracer }),
      unitOfWork: tracker.unitOfWork,
      flushSink: { flush: (writes) => queryOn(tracer, `db.reread ${writes[0]?.id}`, 10) },
    });
    // The second batch waits for the first, and still belongs to the call that wrote it.
    await Promise.all(
      ["t1", "t2"].map((id) =>
        call({ method: "rename", input: { id, title: "x" }, requestId: id }),
      ),
    );
    const calls = named("taskService.rename");
    expect(calls).toHaveLength(2);
    const ended = spans().map(({ name }) => name);
    for (const span of calls) {
      const name = `db.reread ${String(span.attributes["quickdraw.request_id"])}`;
      expect(parentOf(named(name)[0])).toBe(idOf(span));
      // In the order they ended: two spans' clocks may differ by a millisecond.
      expect(ended.indexOf(name)).toBeLessThan(spans().indexOf(span));
    }
  });

  it("keeps calls that run at once apart, those that wait for a query slot too", async () => {
    const { tracer, named } = recording();
    const app = traced(
      tracer,
      async (id) => {
        await tick(Number(id) % 3);
        await queryOn(tracer, `db.query ${id}`, Number(id) % 2);
        await queryOn(tracer, `db.query ${id}`);
        return taskRow({ id });
      },
      { limits: { maxInFlightQueries: 4 } },
    );
    await Promise.all(Array.from({ length: 24 }, (_, index) => app.get(String(index))));
    expect(app.records.filter(({ queueMs }) => queueMs > 0).length).toBeGreaterThanOrEqual(12);
    const calls = named("taskService.get");
    expect(calls).toHaveLength(24);
    expect(new Set(calls.map((span) => span.spanContext().traceId)).size).toBe(24);
    for (const span of calls) {
      const queries = named(`db.query ${String(span.attributes["quickdraw.request_id"])}`);
      expect(queries.map(parentOf)).toEqual([idOf(span), idOf(span)]);
    }
  });

  it("gives a shared run's queries to the call that started it, and says who joined", async () => {
    const { tracer, named, only } = recording();
    const running = deferred();
    const service = qd.defineService(task, {
      methods: {
        ...taskDefaults,
        count: {
          access: "public",
          share: "all",
          handler: async () => {
            await running.promise;
            await queryOn(tracer);
            return 7;
          },
        },
      },
    });
    const { call } = setup([service], { tracing: otelTracing({ tracer }) });
    const count = (requestId: string, principal = alice) =>
      call({ method: "count", input: { projectId: "p1" }, requestId, principal });
    const calls = [count("starts"), count("joins", bob)];
    await tick();
    running.resolve();
    await Promise.all(calls);
    const byRequest = new Map(
      named("taskService.count").map((span) => [span.attributes["quickdraw.request_id"], span]),
    );
    expect(byRequest.get("starts")?.attributes["quickdraw.shared"]).toBe(false);
    expect(byRequest.get("joins")?.attributes["quickdraw.shared"]).toBe(true);
    expect(parentOf(only("db.query"))).toBe(idOf(byRequest.get("starts")));
  });

  it("puts a call another call makes inside it, as work of the server's own", async () => {
    const { tracer, only } = recording();
    const projects = qd.defineService(project, {
      methods: {
        get: {
          access: "public",
          rowless: true,
          handler: async ({ input }) => {
            await queryOn(tracer);
            return { id: input.id, name: "Core" };
          },
        },
      },
    });
    const tasks = qd.defineService(task, {
      methods: {
        ...taskDefaults,
        get: {
          access: "public",
          rowless: true,
          handler: async ({ ctx }) => {
            // These fixtures' app declares no contracts, so ctx.services is untyped.
            await ctx.services.projectService?.get?.({ id: "p1" });
            return taskRow();
          },
        },
      },
    });
    const { call } = setup([projects, tasks], { tracing: otelTracing({ tracer }) });
    await call({ method: "get", input: { id: "t1" } });
    const inner = only("projectService.get");
    expect(inner.kind).toBe(SpanKind.INTERNAL);
    expect(parentOf(inner)).toBe(idOf(only("taskService.get")));
    expect(parentOf(only("db.query"))).toBe(idOf(inner));
  });

  it("lets a call that is not sampled decide for its queries, which start no trace of their own", async () => {
    // Every root is sampled but a call, so a query outside its call's context would be exported.
    const root: Sampler = {
      shouldSample: (_context, _traceId, name) => ({
        decision: name.startsWith("taskService.")
          ? SamplingDecision.NOT_RECORD
          : SamplingDecision.RECORD_AND_SAMPLED,
      }),
      toString: () => "all but calls",
    };
    const { tracer, spans } = recording(new ParentBasedSampler({ root }));
    let traceId: string | undefined;
    const app = traced(tracer, async () => {
      traceId = trace.getActiveSpan()?.spanContext().traceId;
      await queryOn(tracer);
      return taskRow();
    });
    await app.get();
    expect(spans()).toEqual([]);
    // Its log lines still name the trace, which puts them together without it, and say there is none to look up.
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(app.logger.at("debug")[0]?.meta).toMatchObject({
      trace_id: traceId,
      trace_sampled: false,
    });
  });

  it("names the span in the call's log entry, and only a traced call's", async () => {
    const { tracer, only } = recording();
    const app = traced(tracer, () => taskRow());
    await app.get();
    const { traceId, spanId } = only("taskService.get").spanContext();
    expect(app.logger.at("debug")[0]?.meta).toMatchObject({
      category: "quickdraw.call",
      method: "get",
      trace_id: traceId,
      span_id: spanId,
      trace_sampled: true,
    });
    const untraced = traced(tracer, () => taskRow(), { tracing: undefined });
    await untraced.get();
    const { meta } = untraced.logger.at("debug")[0] ?? {};
    expect(meta).toMatchObject({ method: "get" });
    expect(meta).not.toHaveProperty("trace_id");
    expect(meta).not.toHaveProperty("span_id");
    expect(meta).not.toHaveProperty("trace_sampled");
  });

  it("marks what is the server's fault as an error, and nothing a client caused", async () => {
    const { tracer, spans } = recording();
    const app = traced(tracer, () => {
      throw new Error("the disk is full");
    });
    await app.get();
    await app.call({ method: "rename", principal: null, input: { id: "t1", title: "x" } });
    expect(
      spans().map(({ attributes, status }) => [attributes["quickdraw.outcome"], status]),
    ).toEqual([
      ["INTERNAL", { code: SpanStatusCode.ERROR, message: "INTERNAL" }],
      ["UNAUTHENTICATED", { code: SpanStatusCode.UNSET }],
    ]);
    // A stage the call did not reach has no event.
    expect(spans()[1]?.events.map(({ name }) => name)).toEqual([
      "quickdraw.input",
      "quickdraw.access",
    ]);
  });

  it("never tells the tracer the name of a method that does not exist", async () => {
    const { tracer, spans } = recording();
    const app = traced(tracer, () => taskRow());
    await app.call({ method: "aClientMadeUp", input: {} });
    await app.call({ service: "itsService", method: "get", input: {} });
    expect(spans().map(({ name }) => name)).toEqual(["_unknown._unknown", "_unknown._unknown"]);
    const said = JSON.stringify(spans().map(({ name, attributes }) => [name, attributes]));
    expect(said).not.toMatch(/aClientMadeUp|itsService/);
  });

  it("makes a read of a live list a span too, with what its record says", async () => {
    const { tracer, only } = recording();
    const { run } = otelTracing({ tracer });
    const record: CollectionReadRecord = {
      requestId: "req-1",
      service: "taskService",
      collection: "board",
      scope: "p1",
      kind: "sub",
      cursor: false,
      known: true,
      resumed: false,
      outcome: "ok",
      durationMs: 4,
      queueMs: 1,
      bytes: 900,
      itemCount: 3,
      indexCount: 12,
    };
    const { requestId, service } = record;
    await run(
      { kind: "collection", service, name: "board.sub", requestId, transport: "socket" },
      async (done) => {
        await queryOn(tracer);
        done(record);
      },
    );
    const span = only("taskService.board.sub");
    expect(span.attributes).toEqual({
      "quickdraw.service": "taskService",
      "quickdraw.collection": "board",
      "quickdraw.kind": "sub",
      "quickdraw.transport": "socket",
      "quickdraw.resumed": false,
      "quickdraw.outcome": "ok",
      "quickdraw.request_id": "req-1",
      "quickdraw.scope": "p1",
      "quickdraw.cursor": false,
      "quickdraw.queue_ms": 1,
      "quickdraw.duration_ms": 4,
      "quickdraw.response.size": 900,
      "quickdraw.item_count": 3,
      "quickdraw.index_count": 12,
    });
    expect(parentOf(only("db.query"))).toBe(idOf(span));
  });

  it("refuses to be made without a tracer", () => {
    expect(() => otelTracing({} as never)).toThrow("otelTracing: pass a tracer");
  });

  describe("without a context manager", () => {
    beforeAll(() => {
      context.disable();
    });

    afterAll(followAsyncWork);

    it("still draws the spans, with nothing inside them and no ids in the log", async () => {
      const { tracer, only } = recording();
      const app = traced(tracer, async () => {
        await queryOn(tracer);
        return taskRow();
      });
      expect(await app.get()).toMatchObject({ ok: true });
      expect(only("taskService.get").attributes["quickdraw.outcome"]).toBe("ok");
      expect(parentOf(only("db.query"))).toBeUndefined();
      expect(app.logger.at("debug")[0]?.meta).not.toHaveProperty("trace_id");
    });
  });
});
