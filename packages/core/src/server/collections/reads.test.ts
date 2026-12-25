// Collection reads handed to the dispatcher's `onCollectionReadStart` and
// `onCollectionRead` (`reads.ts`) through a real server against PGlite: each
// kind of `qd:col:sub` and `qd:col:items`, their queue wait in a full lane,
// their failures, and hooks that throw. And the same reads inside the app's
// `tracing`.

import { AsyncLocalStorage } from "node:async_hooks";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { inCluster } from "../../../test/cluster/mode";
import type { PrismaClient } from "../../../test/prisma/setup";
import type { Logger } from "../../contract/logger";
import { createHarness, type Harness } from "../../prisma/__tests__/harness";
import { createTestApp, emitWithAck, type TestApp } from "../../testing/index";
import { as, seedBoard, type Board } from "../access/__tests__/board";
import { projectService } from "../emit/__tests__/live";
import type {
  CollectionReadRecord,
  CollectionReadStart,
  ServerTracing,
  TraceStart,
} from "../index";
import type { StorageAdapter } from "../storage";
import {
  addTasks,
  colItems,
  colSub,
  colUnsub,
  defineTaskService,
  labelService,
} from "./__tests__/fixture";

let h: Harness;
let board: Board;
const apps: TestApp[] = [];

beforeAll(async () => {
  h = await createHarness();
}, 60_000);

afterAll(async () => {
  await h.close();
});

beforeEach(async () => {
  await h.database.reset();
  board = await seedBoard(h.prisma);
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map(async (app) => await app.close()));
});

interface StartOptions {
  readonly storage?: StorageAdapter;
  readonly limits?: { readonly maxInFlight: number; readonly maxQueued: number };
  readonly logger?: Logger;
  readonly onCollectionReadStart?: (info: CollectionReadStart) => void;
  readonly onCollectionRead?: (record: CollectionReadRecord) => void;
}

async function start(options: StartOptions = {}) {
  const starts: CollectionReadStart[] = [];
  const records: CollectionReadRecord[] = [];
  const app = await createTestApp({
    services: [projectService, labelService, defineTaskService()],
    db: h.db,
    storage: options.storage ?? h.storage,
    ...(options.limits === undefined ? {} : { limits: { subscriptions: options.limits } }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    onCollectionReadStart:
      options.onCollectionReadStart ??
      ((info) => {
        starts.push(info);
      }),
    onCollectionRead:
      options.onCollectionRead ??
      ((record) => {
        records.push(record);
      }),
  });
  apps.push(app as unknown as TestApp);
  return { app, starts, records };
}

type App = Awaited<ReturnType<typeof start>>["app"];

function write<T>(app: App, fn: (db: PrismaClient) => Promise<T>): Promise<T> {
  return app.server.dispatcher.run(async () => await fn(h.db));
}

/** What every successful read's record holds besides its own fields. */
function measured(record: CollectionReadRecord | undefined): void {
  expect(record).toBeDefined();
  const { durationMs, queueMs, bytes } = record ?? { durationMs: -1, queueMs: -1, bytes: 0 };
  expect(queueMs).toBeGreaterThanOrEqual(0);
  expect(durationMs).toBeGreaterThanOrEqual(queueMs);
  expect(bytes).toBeGreaterThan(0);
}

describe("onCollectionRead", () => {
  it("records a first page with its index, after a start with the same request id", async () => {
    const { app, starts, records } = await start();
    const connection = await app.connect(as(board.ada));
    const page = await colSub(connection, "board", board.p1);
    await expect.poll(() => records.length).toBe(1);
    const start0 = {
      requestId: expect.any(String),
      service: "taskService",
      collection: "board",
      scope: board.p1,
      kind: "sub",
      cursor: false,
      known: true,
    };
    expect(starts).toEqual([start0]);
    expect(records[0]).toEqual({
      ...start0,
      requestId: starts[0]?.requestId,
      resumed: false,
      outcome: "ok",
      durationMs: expect.any(Number),
      queueMs: expect.any(Number),
      bytes: expect.any(Number),
      itemCount: (page.items as unknown[]).length,
      indexCount: (page.index as unknown[]).length,
    });
    expect(records[0]?.itemCount).toBe(1);
    measured(records[0]);
  });

  it("records a later page as a cursor read, and a qd:col:items batch as items", async () => {
    const { app, records } = await start();
    const [added = ""] = await addTasks(h.prisma, board.p1, [1]);
    const connection = await app.connect(as(board.ada));
    const first = await colSub(connection, "byProject", board.p1, { limit: 1 });
    await colSub(connection, "byProject", board.p1, { cursor: first.cursor as string });
    // board.t2 is a task of another project: not a member, so not an item.
    await colItems(connection, "byProject", board.p1, [board.t1, board.t2, added]);
    await expect.poll(() => records.length).toBe(3);
    expect(records.map(({ kind, cursor, itemCount }) => ({ kind, cursor, itemCount }))).toEqual([
      { kind: "sub", cursor: false, itemCount: 1 },
      { kind: "sub", cursor: true, itemCount: 1 },
      { kind: "items", cursor: false, itemCount: 2 },
    ]);
    for (const record of records) {
      expect(record.outcome).toBe("ok");
      measured(record);
    }
  });

  it.skipIf(inCluster())(
    "records a resume from the buffer with its deltas, and one past it with its page",
    async () => {
      const { app, records } = await start();
      const watcher = await app.connect(as(board.ada));
      await colSub(watcher, "byProject", board.p1);
      const away = await app.connect(as(board.ada));
      const first = await colSub(away, "byProject", board.p1);
      await colUnsub(away, "byProject", board.p1);
      await write(app, (db) =>
        db.task.create({ data: { projectId: board.p1, title: "While away", ordinal: 3 } }),
      );
      const back = await colSub(away, "byProject", board.p1, { since: first.rev as number });
      expect(back).toMatchObject({ resumed: true });
      await colUnsub(away, "byProject", board.p1);
      const missed = await colSub(away, "byProject", board.p1, { since: 1 });
      expect(missed).not.toHaveProperty("resumed");
      await expect.poll(() => records.length).toBe(4);
      expect(
        records.slice(2).map(({ kind, resumed, itemCount }) => [kind, resumed, itemCount]),
      ).toEqual([
        ["resume", true, 1],
        ["resume", false, 2],
      ]);
    },
  );

  it("records failures with their code, and a collection the server does not serve as unknown", async () => {
    const { app, records } = await start();
    const connection = await app.connect(as(board.ed));
    await colSub(connection, "byProject", board.p1);
    await colSub(connection, "nope", board.p1);
    await emitWithAck(connection.socket, "qd:col:sub", { s: 42, c: ["x"] });
    await colItems(connection, "byProject", board.p1, [board.t1]);
    await expect.poll(() => records.length).toBe(4);
    expect(
      records.map(({ outcome, known, service, collection, scope, itemCount }) => ({
        outcome,
        known,
        service,
        collection,
        scope,
        itemCount,
      })),
    ).toEqual([
      {
        outcome: "FORBIDDEN",
        known: true,
        service: "taskService",
        collection: "byProject",
        scope: board.p1,
        itemCount: 0,
      },
      {
        outcome: "NOT_FOUND",
        known: false,
        service: "taskService",
        collection: "nope",
        scope: board.p1,
        itemCount: 0,
      },
      { outcome: "VALIDATION", known: false, service: "", collection: "", scope: "", itemCount: 0 },
      {
        outcome: "FORBIDDEN",
        known: true,
        service: "taskService",
        collection: "byProject",
        scope: board.p1,
        itemCount: 0,
      },
    ]);
  });

  it("ignores a read sent without an acknowledgement", async () => {
    const { app, starts, records } = await start();
    const connection = await app.connect(as(board.ada));
    connection.socket.emit("qd:col:sub", { s: "taskService", c: "byProject", scope: board.p1 });
    // A read after it is answered and recorded: the first one never was.
    await colSub(connection, "board", board.p1);
    await expect.poll(() => records.length).toBe(1);
    expect(starts.map(({ collection }) => collection)).toEqual(["board"]);
    expect(records.map(({ collection }) => collection)).toEqual(["board"]);
  });

  it("reports the wait in a full lane, and RATE_LIMITED for a read past its queue", async () => {
    let release = (): void => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    const storage: StorageAdapter = Object.freeze({
      ...h.storage,
      findMany: async (model: string, args?: Readonly<Record<string, unknown>>) => {
        reads += 1;
        await hold;
        return await h.storage.findMany(model, args);
      },
    });
    const { app, starts, records } = await start({
      storage,
      limits: { maxInFlight: 1, maxQueued: 1 },
    });
    const connection = await app.connect(as(board.ada));
    const running = colSub(connection, "byProject", board.p1);
    await expect.poll(() => reads).toBeGreaterThan(0);
    const waiting = colSub(connection, "board", board.p1);
    const refused = await colItems(connection, "byProject", board.p1, [board.t1]);
    expect(refused).toMatchObject({ ok: false, e: { code: "RATE_LIMITED" } });
    // Three reads arrived; the refused one is recorded already, the others are in flight.
    expect(starts).toHaveLength(3);
    expect(records.map(({ kind, outcome, queueMs }) => [kind, outcome, queueMs])).toEqual([
      ["items", "RATE_LIMITED", 0],
    ]);
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    release();
    await Promise.all([running, waiting]);
    await expect.poll(() => records.length).toBe(3);
    const queued = records.find(({ collection }) => collection === "board");
    expect(queued?.outcome).toBe("ok");
    expect(queued?.queueMs).toBeGreaterThan(0);
  });

  it("counts all the time of a read whose socket left as it waited as its wait", async () => {
    let release = (): void => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    const storage: StorageAdapter = Object.freeze({
      ...h.storage,
      findMany: async (model: string, args?: Readonly<Record<string, unknown>>) => {
        reads += 1;
        await hold;
        return await h.storage.findMany(model, args);
      },
    });
    const { app, starts, records } = await start({
      storage,
      limits: { maxInFlight: 1, maxQueued: 1 },
    });
    const connection = await app.connect(as(board.ada));
    // Their replies never come: the socket is gone by then.
    void colSub(connection, "byProject", board.p1).catch(() => undefined);
    await expect.poll(() => reads).toBeGreaterThan(0);
    void colSub(connection, "board", board.p1).catch(() => undefined);
    await expect.poll(() => starts.length).toBe(2);
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
    await connection.close();
    await expect.poll(() => records.length).toBe(1);
    release();
    expect(records[0]).toMatchObject({ collection: "board", outcome: "CANCELLED" });
    expect(records[0]?.queueMs).toBeGreaterThanOrEqual(25);
    expect(records[0]?.queueMs).toBe(records[0]?.durationMs);
  });

  it("logs a hook that throws, and still answers the read", async () => {
    const errors: string[] = [];
    const logger: Logger = {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: (message) => {
        errors.push(message);
      },
      child: () => logger,
    };
    const { app } = await start({
      logger,
      onCollectionReadStart: () => {
        throw new Error("start hook");
      },
      onCollectionRead: () => {
        throw new Error("end hook");
      },
    });
    const connection = await app.connect(as(board.ada));
    expect(await colSub(connection, "byProject", board.p1)).toMatchObject({ ok: true });
    expect(await colItems(connection, "byProject", board.p1, [board.t1])).toMatchObject({
      ok: true,
    });
    await expect.poll(() => errors.length).toBe(4);
    expect(errors).toEqual([
      "onCollectionReadStart threw; the read was not affected",
      "onCollectionRead threw; the read was not affected",
      "onCollectionReadStart threw; the read was not affected",
      "onCollectionRead threw; the read was not affected",
    ]);
  });

  it("must be a function", async () => {
    await expect(
      createTestApp({
        services: [projectService, labelService, defineTaskService()],
        db: h.db,
        storage: h.storage,
        onCollectionRead: "yes" as never,
      }),
    ).rejects.toThrow("createDispatcher: onCollectionRead must be a function");
  });
});

describe("tracing of collection reads", () => {
  interface Span {
    readonly told: TraceStart;
    readonly queries: string[];
    record: unknown;
  }

  it("runs each read inside its span, its wait in the lane too, with no hook set", async () => {
    const active = new AsyncLocalStorage<Span>();
    const spans: Span[] = [];
    const tracing: ServerTracing = {
      run: (told, work) => {
        const span: Span = { told, queries: [], record: undefined };
        spans.push(span);
        return active.run(span, () =>
          work((record) => {
            span.record = record;
          }),
        );
      },
      ids: () => undefined,
    };
    const storage: StorageAdapter = Object.freeze({
      ...h.storage,
      findMany: async (model: string, args?: Readonly<Record<string, unknown>>) => {
        active.getStore()?.queries.push(model);
        return await h.storage.findMany(model, args);
      },
    });
    const app = await createTestApp({
      services: [projectService, labelService, defineTaskService()],
      db: h.db,
      storage,
      limits: { subscriptions: { maxInFlight: 1, maxQueued: 4 } },
      tracing,
    });
    apps.push(app as unknown as TestApp);
    const connection = await app.connect(as(board.ada));
    const [page] = await Promise.all([
      colSub(connection, "byProject", board.p1),
      colSub(connection, "board", board.p1),
      colSub(connection, "nope", board.p1),
    ]);
    expect(page).toMatchObject({ ok: true });
    await colItems(connection, "byProject", board.p1, [board.t1]);
    await expect.poll(() => spans.at(-1)?.record).toBeDefined();
    const requestId = expect.any(String);
    const told0 = { kind: "collection", service: "taskService", requestId, transport: "socket" };
    expect(spans.map(({ told }) => told)).toEqual([
      { ...told0, name: "byProject.sub" },
      { ...told0, name: "board.sub" },
      // The client named it: a tracer gets a name of the server's own.
      { ...told0, service: "_unknown", name: "_unknown" },
      { ...told0, name: "byProject.items" },
    ]);
    expect(spans.map(({ queries }) => queries.includes("task"))).toEqual([true, true, false, true]);
    expect(spans.map(({ record }) => record)).toMatchObject([
      { collection: "byProject", kind: "sub", outcome: "ok", queueMs: 0, itemCount: 1 },
      { collection: "board", kind: "sub", outcome: "ok", itemCount: 1 },
      { collection: "nope", known: false, outcome: "NOT_FOUND" },
      { collection: "byProject", kind: "items", outcome: "ok", itemCount: 1 },
    ]);
    for (const { told, record } of spans) {
      expect((record as CollectionReadRecord).requestId).toBe(told.requestId);
    }
  });
});
