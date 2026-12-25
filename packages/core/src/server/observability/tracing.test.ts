// The tracing seam (`tracing.ts`, `createDispatcher({ tracing })`) with
// tracers of the test's own: a call runs inside `run` from its arrival to its
// log entry, and no tracer, however it fails, can change its answer or run it
// twice. OpenTelemetry's side is in `otelTracing.test.ts`.

import { AsyncLocalStorage } from "node:async_hooks";
import { describe, expect, it } from "vitest";
import { qd, setup, task, taskDefaults, taskRow, tick } from "../__tests__/fixtures";
import { STRICT_WARNINGS } from "../devWarnings";
import type { PipelineOptions, ServerTracing, TracedWork, TraceStart } from "../index";

/** A dispatcher whose `get` counts its runs. */
function counting(tracing: ServerTracing, options: PipelineOptions = {}) {
  let runs = 0;
  const service = qd.defineService(task, {
    methods: {
      ...taskDefaults,
      get: {
        access: "public",
        rowless: true,
        handler: async () => {
          runs += 1;
          await tick();
          return taskRow();
        },
      },
    },
  });
  const app = setup([service], { tracing, ...options });
  const get = () => app.call({ method: "get", input: { id: "t1" }, requestId: "req-1" });
  return { ...app, get, runs: () => runs };
}

const noIds = (): undefined => undefined;

/** A tracer that keeps what it is told, and is active while the work it was given runs. */
function keeping() {
  const active = new AsyncLocalStorage<string>();
  const starts: TraceStart[] = [];
  const ended: unknown[] = [];
  const tracing: ServerTracing = {
    async run<T>(start: TraceStart, work: TracedWork<T>): Promise<T> {
      starts.push(start);
      let told: unknown;
      const answer = await active.run(start.requestId, () =>
        work((record) => {
          told = record;
        }),
      );
      ended.push(told);
      return answer;
    },
    ids: () => {
      const id = active.getStore();
      return id === undefined
        ? undefined
        : { trace_id: `trace of ${id}`, span_id: "1", trace_sampled: true };
    },
  };
  return { active, starts, ended, tracing };
}

describe("createDispatcher({ tracing })", () => {
  it("runs a call inside `run`, up to its log entry, and hands over its record", async () => {
    const { active, starts, ended, tracing } = keeping();
    const during: (string | undefined)[] = [];
    const records: unknown[] = [];
    const { get, logger } = counting(tracing, {
      onCall: (record) => {
        during.push(active.getStore());
        records.push(record);
      },
    });
    expect(await get()).toEqual({ ok: true, data: taskRow() });
    expect(starts).toEqual([
      {
        kind: "call",
        service: "taskService",
        name: "get",
        requestId: "req-1",
        transport: "socket",
      },
    ]);
    await tick();
    expect(ended).toEqual(records);
    expect(during).toEqual(["req-1"]);
    expect(logger.at("debug")[0]?.meta).toMatchObject({
      trace_id: "trace of req-1",
      span_id: "1",
      trace_sampled: true,
    });
  });

  it("gives a call without a request id one, the same in its span and its record", async () => {
    const { starts, tracing } = keeping();
    const { call, records } = counting(tracing);
    await call({ method: "get", input: { id: "t1" } });
    expect(starts[0]?.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(records[0]?.requestId).toBe(starts[0]?.requestId);
  });

  const failing: Readonly<Record<string, ServerTracing>> = {
    "throws before it runs the work": {
      run: () => {
        throw new Error("no span");
      },
      ids: noIds,
    },
    "rejects before it runs the work": {
      run: () => Promise.reject(new Error("no span")),
      ids: noIds,
    },
    "throws once it ran the work": {
      run: (_start, work) => {
        void work(() => undefined);
        throw new Error("no span");
      },
      ids: noIds,
    },
    "rejects once the work is over": {
      run: async (_start, work) => {
        await work(() => undefined);
        throw new Error("the span did not end");
      },
      ids: noIds,
    },
    "throws at the record": {
      run: (_start, work) =>
        work(() => {
          throw new Error("no attributes");
        }),
      ids: noIds,
    },
    "throws at the ids": {
      run: (_start, work) => work(() => undefined),
      ids: () => {
        throw new Error("no ids");
      },
    },
    "returns no promise": {
      run: ((_start: TraceStart, work: TracedWork<unknown>) => {
        void work(() => undefined);
      }) as unknown as ServerTracing["run"],
      ids: noIds,
    },
  };

  it.each(Object.entries(failing))(
    "answers the call, runs it once and says so when the tracer %s",
    async (_, tracing) => {
      const { get, runs, records, logger } = counting(tracing);
      expect(await get()).toEqual({ ok: true, data: taskRow() });
      await tick();
      expect(runs()).toBe(1);
      expect(records).toHaveLength(1);
      expect(logger.at("error")).toEqual([
        {
          level: "error",
          message: "tracing threw; what it traced was not affected",
          meta: {
            category: "quickdraw.tracing",
            error: expect.objectContaining({ message: expect.any(String) }),
          },
        },
      ]);
    },
  );

  it("takes null from a tracer without a span for none, and logs the call without ids", async () => {
    const { get, records, logger } = counting({
      run: (_start, work) => work(() => undefined),
      ids: () => null as never,
    });
    expect(await get()).toEqual({ ok: true, data: taskRow() });
    expect(records).toHaveLength(1);
    expect(logger.entries).toEqual([
      { level: "debug", message: expect.any(String), meta: expect.any(Object) },
    ]);
    expect(logger.entries[0]?.meta).not.toHaveProperty("trace_id");
  });

  it("does not wait for a tracer that runs the work later, nor run it twice", async () => {
    let late: Promise<unknown> | undefined;
    const { get, runs } = counting({
      run: async <T>(_start: TraceStart, work: TracedWork<T>): Promise<T> => {
        await tick(20);
        const answer = work(() => undefined);
        late = answer;
        return await answer;
      },
      ids: noIds,
    });
    const answer = await get();
    expect(answer).toMatchObject({ ok: true });
    expect(late).toBeUndefined();
    await tick(40);
    expect(await late).toBe(answer);
    expect(runs()).toBe(1);
  });

  it("hands a strict test app's warning to the call, not to the log as the tracer's fault", async () => {
    const { tracing } = keeping();
    const strict = { maxResponseBytes: 1, [STRICT_WARNINGS]: true };
    const { call, logger } = counting(tracing, strict);
    await expect(
      call({ method: "get", input: { id: "t1" }, respond: () => 100 }),
    ).rejects.toMatchObject({ name: "DevWarningError" });
    await tick();
    expect(logger.at("error")).toEqual([]);
  });

  it("refuses a tracing option without run and ids", () => {
    for (const tracing of [{}, { run: () => undefined }, { ids: noIds }, null, "on"]) {
      expect(() => counting(tracing as never)).toThrow(
        "createDispatcher: tracing must have run and ids, as otelTracing({ tracer }) returns them",
      );
    }
  });
});
