// When a user's service grants change while their page has no connection,
// the next `qd:hello` carries the new grants for the same user, and the page
// reloads what it shows with the reconnect's jitter (RFC 0003 sections 8.1,
// 8.3 and 11.3):
// - taken away, given, and raised/lowered both ways, matching a newly opened
//   page, for both React hooks and a React-free `QueryClient`;
// - unchanged grants cost not one read more (`expectBudget`);
// - another user on the connection sees nothing of the one before and reads
//   once;
// - 50 pages returning together spread their reads over the jitter window and
//   ask each query once.

import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AccessLevel } from "../contract/access";
import { defineContract } from "../contract/defineContract";
import { query } from "../contract/methods";
import { createHarness, type Harness } from "../prisma/__tests__/harness";
import { tick } from "../server/__tests__/fixtures";
import { seedBoard, type Board } from "../server/access/__tests__/board";
import {
  defineTaskService,
  labelService,
  taskContract,
} from "../server/collections/__tests__/fixture";
import { projectService, qd as serverQd, recordingStorage } from "../server/emit/__tests__/live";
import type { CallRecord, Principal, ServiceGrants } from "../server/index";
import { createTestApp, expectBudget, type TestApp } from "../testing/index";
import { until } from "./__tests__/fixtures";
import { createQuickdrawConnection, type QuickdrawConnection } from "./connection";
import { createInvalidationCoordinator } from "./coordinator";
import { createQuickdrawClient } from "./createClient";
import { methodKey } from "./keys";
import { QuickdrawProvider, useQuickdraw } from "./provider";
import { fetchMethodQuery } from "./query";
import { refetchOnAccessChanges, sessionOf } from "./session";

const vaultContract = defineContract("vaultService", {
  methods: {
    secret: query({ input: z.object({}), output: z.string() }),
    elevated: query({ input: z.object({}), output: z.string() }),
    level: query({ input: z.object({}), output: z.string() }),
  },
});

const vaultService = serverQd.defineService(vaultContract, {
  methods: {
    secret: { access: { service: "Read" }, handler: () => "classified" },
    elevated: { access: { service: "Moderate" }, handler: () => "moderate-only" },
    level: {
      access: "authenticated",
      handler: ({ ctx }) => ctx.principal.serviceAccess?.vaultService ?? "none",
    },
  },
});

const qd = createQuickdrawClient({ task: taskContract, vault: vaultContract });

function freshClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 5 * 60 * 1000, refetchOnWindowFocus: false, retry: false },
    },
  });
}

function createServerHarness() {
  let harness: Harness | undefined;
  let seeded: Board | undefined;
  const apps: TestApp[] = [];
  const connections: QuickdrawConnection[] = [];

  beforeAll(async () => {
    harness = await createHarness();
  }, 60_000);
  afterAll(async () => {
    await harness?.close();
  });
  beforeEach(async () => {
    await harness?.database.reset();
    seeded = harness === undefined ? undefined : await seedBoard(harness.prisma);
    await harness?.prisma.task.update({
      where: { id: seeded?.t1 },
      data: { notes: "SECRET-P1" },
    });
    await harness?.prisma.task.update({
      where: { id: seeded?.t2 },
      data: { notes: "SECRET-P2" },
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const connection of connections.splice(0)) {
      connection.close();
    }
    await Promise.all(apps.splice(0).map(async (app) => await app.close()));
  });

  return {
    board: (): Board => {
      if (seeded === undefined) {
        throw new Error("board not seeded");
      }
      return seeded;
    },
    track: (connection: QuickdrawConnection): QuickdrawConnection => {
      connections.push(connection);
      return connection;
    },
    async start(initialGrants: Readonly<Record<string, ServiceGrants>> = {}) {
      if (harness === undefined) {
        throw new Error("harness not ready");
      }
      const grants = new Map<string, ServiceGrants>(Object.entries(initialGrants));
      const cookies = new Map<string, string>();
      const records: CallRecord[] = [];
      const { storage } = recordingStorage(harness.storage);
      const app = await createTestApp({
        services: [projectService, labelService, defineTaskService(), vaultService],
        db: harness.db,
        storage,
        onCall: (record) => records.push(record),
        auth: {
          authenticate: ({ auth }) => {
            if (typeof auth.cookie === "string") {
              const userId = cookies.get(auth.cookie);
              return userId === undefined ? null : { userId };
            }
            const principal = auth.principal as Principal | undefined;
            return principal === undefined ? null : { userId: principal.userId };
          },
          loadServiceAccess: (userId) => grants.get(userId) ?? {},
        },
      });
      apps.push(app as unknown as TestApp);
      return { app, grants, cookies, records };
    },
  };
}

const env = createServerHarness();

/** Drops the socket's transport and keeps Socket.IO paused until `reconnect` brings it back. */
async function drop(
  app: { readonly server: Pick<TestApp["server"], "io"> },
  connection: QuickdrawConnection,
): Promise<void> {
  const { id } = connection.socket;
  connection.socket.io.reconnection(false);
  connection.socket.io.engine.close();
  await until(() => id !== undefined && !app.server.io.sockets.sockets.has(id));
}

/** Lets Socket.IO reconnect and waits for the new socket's `qd:hello`. */
async function reconnect(connection: QuickdrawConnection): Promise<void> {
  const before = connection.getState().hello;
  connection.socket.io.reconnection(true);
  connection.socket.connect();
  await until(() => {
    const state = connection.getState();
    return state.status === "connected" && state.hello !== null && state.hello !== before;
  });
}

function wrapperFor(options: {
  readonly url: string;
  readonly auth: Readonly<Record<string, unknown>>;
  readonly queryClient?: QueryClient;
  readonly reconnectJitterMs?: number;
}) {
  const grabbed: { connection?: QuickdrawConnection } = {};
  const queryClient = options.queryClient ?? freshClient();
  function Grab() {
    const { connection } = useQuickdraw();
    grabbed.connection ??= connection;
    return null;
  }
  const wrapper = ({ children }: { readonly children?: React.ReactNode }) => (
    <QuickdrawProvider
      client={qd}
      url={options.url}
      auth={options.auth}
      transports={["websocket"]}
      queryClient={queryClient}
      reconnectJitterMs={options.reconnectJitterMs}
    >
      <Grab />
      {children}
    </QuickdrawProvider>
  );
  return {
    wrapper,
    queryClient,
    connection: (): QuickdrawConnection => {
      if (grabbed.connection === undefined) {
        throw new Error("provider did not mount");
      }
      return grabbed.connection;
    },
  };
}

function countCalls(records: readonly CallRecord[], method: string, since = 0): number {
  return records.slice(since).filter((record) => record.method === method).length;
}

describe("hooks when grants change while the line is down", () => {
  it("takes away, gives, and changes grants both ways to match a newly opened page", async () => {
    const board = env.board();
    const { app, grants, records } = await env.start({
      [board.cy]: { vaultService: "Moderate", taskService: "Admin" },
    });
    const usePage = () => ({
      secret: qd.vault.secret.useQuery({}),
      elevated: qd.vault.elevated.useQuery({}),
      level: qd.vault.level.useQuery({}),
      taskP1: qd.task.get.useQuery({ id: board.t1 }),
      taskP2: qd.task.get.useQuery({ id: board.t2 }),
      watched: qd.task.countOnBoard.useQuery({ projectId: board.p2 }),
      rowP2: qd.task.useEntity(board.t2),
      colP2: qd.task.byProject.useCollection(board.p2),
    });

    const page = wrapperFor({
      url: app.url,
      auth: { principal: { userId: board.cy } },
      reconnectJitterMs: 0,
    });
    const { result } = renderHook(usePage, { wrapper: page.wrapper });
    await waitFor(() => {
      expect(result.current.secret.data).toBe("classified");
      expect(result.current.elevated.data).toBe("moderate-only");
      expect(result.current.level.data).toBe("Moderate");
      expect(result.current.taskP1.data?.notes).toBe("SECRET-P1");
      expect(result.current.taskP2.data?.notes).toBe("SECRET-P2");
      expect(result.current.watched.data).toBe(1);
      expect(result.current.rowP2.data?.notes).toBe("SECRET-P2");
      expect(result.current.colP2.items.map((item) => item.title)).toEqual(["T2"]);
    });

    // 1. Lower grants (Moderate -> Read, Admin -> Read): fresh unwatched queries lose elevated/notes.
    await drop(app, page.connection());
    grants.set(board.cy, { vaultService: "Read", taskService: "Read" });
    const beforeLower = records.length;
    await reconnect(page.connection());
    await waitFor(() => {
      expect(result.current.secret.data).toBe("classified");
      expect(result.current.elevated.error?.code).toBe("FORBIDDEN");
      expect(result.current.elevated.data).toBeUndefined();
      expect(result.current.level.data).toBe("Read");
      expect(result.current.taskP1.data?.notes).toBeUndefined();
      expect(result.current.taskP2.error?.code).toBe("FORBIDDEN");
      expect(result.current.taskP2.data).toBeUndefined();
      expect(result.current.watched.error?.code).toBe("FORBIDDEN");
      expect(result.current.rowP2.error?.code).toBe("FORBIDDEN");
      expect(result.current.colP2.error?.code).toBe("FORBIDDEN");
    });
    await tick(100);
    // Watched query asked once, not twice.
    expect(countCalls(records, "countOnBoard", beforeLower)).toBe(1);

    // 2. Take remaining grants away completely (Read -> none).
    await drop(app, page.connection());
    grants.set(board.cy, {});
    await reconnect(page.connection());
    await waitFor(() => {
      expect(result.current.secret.error?.code).toBe("FORBIDDEN");
      expect(result.current.secret.data).toBeUndefined();
      expect(result.current.level.data).toBe("none");
    });

    // 3. Give grants back (none -> Read, then raise Read -> Moderate/Admin).
    await drop(app, page.connection());
    grants.set(board.cy, { vaultService: "Read", taskService: "Read" });
    await reconnect(page.connection());
    await waitFor(() => {
      expect(result.current.secret.data).toBe("classified");
      expect(result.current.level.data).toBe("Read");
      expect(result.current.elevated.error?.code).toBe("FORBIDDEN");
    });

    await drop(app, page.connection());
    grants.set(board.cy, { vaultService: "Moderate", taskService: "Admin" });
    await reconnect(page.connection());
    await waitFor(() => {
      expect(result.current.secret.data).toBe("classified");
      expect(result.current.elevated.data).toBe("moderate-only");
      expect(result.current.level.data).toBe("Moderate");
      expect(result.current.taskP1.data?.notes).toBe("SECRET-P1");
      expect(result.current.taskP2.data?.notes).toBe("SECRET-P2");
      expect(result.current.watched.data).toBe(1);
      expect(result.current.rowP2.data?.notes).toBe("SECRET-P2");
      expect(result.current.colP2.items.map((item) => item.title)).toEqual(["T2"]);
    });

    // Compare against a freshly opened page with the same grants.
    const fresh = wrapperFor({
      url: app.url,
      auth: { principal: { userId: board.cy } },
      reconnectJitterMs: 0,
    });
    const opened = renderHook(usePage, { wrapper: fresh.wrapper });
    await waitFor(() => {
      expect(opened.result.current.secret.data).toBe("classified");
      expect(opened.result.current.elevated.data).toBe("moderate-only");
      expect(opened.result.current.level.data).toBe("Moderate");
      expect(opened.result.current.taskP1.data?.notes).toBe("SECRET-P1");
      expect(opened.result.current.taskP2.data?.notes).toBe("SECRET-P2");
      expect(opened.result.current.watched.data).toBe(1);
      expect(opened.result.current.rowP2.data?.notes).toBe("SECRET-P2");
      expect(opened.result.current.colP2.items.map((item) => item.title)).toEqual(["T2"]);
    });
    expect(result.current.secret.data).toBe(opened.result.current.secret.data);
    expect(result.current.elevated.data).toBe(opened.result.current.elevated.data);
    expect(result.current.level.data).toBe(opened.result.current.level.data);
    expect(result.current.taskP1.data).toEqual(opened.result.current.taskP1.data);
    expect(result.current.taskP2.data).toEqual(opened.result.current.taskP2.data);
    expect(result.current.watched.data).toBe(opened.result.current.watched.data);
  });

  it("compares against the grants last pushed by qd:access, not only the prior hello", async () => {
    const board = env.board();
    const { app, grants } = await env.start({
      [board.cy]: { vaultService: "Read" },
    });
    const page = wrapperFor({
      url: app.url,
      auth: { principal: { userId: board.cy } },
      reconnectJitterMs: 0,
    });
    const { result } = renderHook(() => qd.vault.level.useQuery({}), { wrapper: page.wrapper });
    await waitFor(() => expect(result.current.data).toBe("Read"));

    // Live qd:access removes the grant while connected.
    grants.set(board.cy, {});
    await act(async () => {
      await app.server.access.refresh(board.cy);
    });
    await waitFor(() => expect(result.current.data).toBe("none"));

    // While offline, the grant returns to its original value ("Read"): differs from qd:access ({}).
    await drop(app, page.connection());
    grants.set(board.cy, { vaultService: "Read" });
    await reconnect(page.connection());
    await waitFor(() => expect(result.current.data).toBe("Read"));
  });

  it("marks inactive cached queries stale on changed-grants reconnect without fetching until mounted", async () => {
    const board = env.board();
    const { app, grants, records } = await env.start({
      [board.cy]: { vaultService: "Read" },
    });
    const page = wrapperFor({
      url: app.url,
      auth: { principal: { userId: board.cy } },
      reconnectJitterMs: 0,
    });
    function Secret() {
      const { data, error } = qd.vault.secret.useQuery({});
      return <p>{error === null ? (data ?? "loading") : `refused ${error.code}`}</p>;
    }
    const view = render(
      <page.wrapper>
        <Secret />
      </page.wrapper>,
    );
    await waitFor(() => expect(view.getByText("classified")).toBeTruthy());

    // Unmount while the query stays fresh in the QueryClient cache.
    view.rerender(
      <page.wrapper>
        <p>elsewhere</p>
      </page.wrapper>,
    );
    await drop(app, page.connection());
    grants.set(board.cy, {});
    const before = records.length;
    await reconnect(page.connection());
    await tick(100);
    // Inactive query is not read while unmounted.
    expect(countCalls(records, "secret", before)).toBe(0);

    // Remounting reads it again and sees FORBIDDEN instead of the cached value.
    view.rerender(
      <page.wrapper>
        <Secret />
      </page.wrapper>,
    );
    await waitFor(() => expect(view.getByText("refused FORBIDDEN")).toBeTruthy());
    expect(countCalls(records, "secret", before)).toBe(1);
  });

  it("costs not one read more when grants stay the same after a reconnect", async () => {
    const board = env.board();
    const { app, records } = await env.start({
      [board.ada]: { vaultService: "Read" },
    });
    const page = wrapperFor({
      url: app.url,
      auth: { principal: { userId: board.ada } },
      reconnectJitterMs: 0,
    });
    const { result } = renderHook(
      () => ({
        secret: qd.vault.secret.useQuery({}),
        watched: qd.task.countOnBoard.useQuery({ projectId: board.p1 }),
      }),
      { wrapper: page.wrapper },
    );
    await waitFor(() => {
      expect(result.current.secret.data).toBe("classified");
      expect(result.current.watched.data).toBe(1);
    });
    await tick(100);
    await drop(app, page.connection());
    const before = records.length;

    const { measured } = await expectBudget(
      async () => {
        await reconnect(page.connection());
        await until(() => countCalls(records, "countOnBoard", before) === 1);
        await tick(150);
      },
      { name: "reconnect with unchanged grants" },
    );
    expect(measured.calls.map((entry) => entry.call)).toEqual(["taskService.countOnBoard"]);
    expect(countCalls(records, "secret", before)).toBe(0);
  });

  it("shows another user on the connection nothing of the one before and reads once", async () => {
    const board = env.board();
    const { app, grants, cookies, records } = await env.start({
      [board.ada]: { vaultService: "Moderate", taskService: "Admin" },
      [board.cy]: { vaultService: "Read" },
    });
    cookies.set("s1", board.ada);
    const seen: [string | null, string][] = [];
    const page = wrapperFor({
      url: app.url,
      auth: { cookie: "s1" },
      reconnectJitterMs: 0,
    });
    function View() {
      const { userId } = useQuickdraw();
      const secret = qd.vault.level.useQuery({});
      const task = qd.task.get.useQuery({ id: board.t1 });
      const count = qd.task.countOnBoard.useQuery({ projectId: board.p1 });
      const shown = `${secret.data ?? "-"}:${task.data?.notes ?? "-"}:${count.data ?? "-"}`;
      seen.push([userId, shown]);
      return <p>{`${userId ?? "-"}:${shown}`}</p>;
    }
    const view = render(
      <page.wrapper>
        <View />
      </page.wrapper>,
    );
    await waitFor(() => expect(view.getByText(`${board.ada}:Moderate:SECRET-P1:1`)).toBeTruthy());

    await drop(app, page.connection());
    // Session cookie switches from Ada to Cy while the line is down.
    cookies.set("s1", board.cy);
    grants.set(board.cy, { vaultService: "Read" });
    const before = records.length;
    await reconnect(page.connection());
    await waitFor(() => expect(view.getByText(`${board.cy}:Read:-:1`)).toBeTruthy());
    await tick(150);

    const shownToCy = seen.filter(([user]) => user === board.cy).map(([, text]) => text);
    expect(
      shownToCy.filter((text) => text.includes("SECRET-P1") || text.includes("Moderate")),
    ).toEqual([]);
    const after = records.slice(before);
    expect(after.filter((record) => record.method === "level")).toHaveLength(1);
    expect(after.filter((record) => record.method === "get")).toHaveLength(1);
    expect(after.filter((record) => record.method === "countOnBoard")).toHaveLength(1);
  });
});

describe("React-free QueryClient with refetchOnAccessChanges", () => {
  it("reloads queries when grants are taken away, given, and changed both ways while away", async () => {
    const board = env.board();
    const { app, grants } = await env.start({
      [board.cy]: { vaultService: "Moderate" },
    });
    const connection = env.track(
      createQuickdrawConnection({
        url: app.url,
        auth: { principal: { userId: board.cy } },
        transports: ["websocket"],
      }),
    );
    const queryClient = freshClient();
    sessionOf(connection, queryClient);
    const coordinator = createInvalidationCoordinator(queryClient);
    const stopAccess = refetchOnAccessChanges(connection, coordinator, { jitterMs: 0 });
    const key = methodKey("vaultService", "level", {});
    const observer = new QueryObserver<string>(queryClient, {
      queryKey: key,
      queryFn: ({ signal }) =>
        fetchMethodQuery<string>(
          connection,
          queryClient,
          { service: "vaultService", method: "level", input: {}, key },
          signal,
        ),
      retry: false,
    });
    const stopObserver = observer.subscribe(() => undefined);
    connection.open();
    try {
      await until(() => observer.getCurrentResult().data === "Moderate");

      for (const next of ["Read", undefined, "Read", "Moderate"] as (AccessLevel | undefined)[]) {
        await drop(app, connection);
        grants.set(board.cy, next === undefined ? {} : { vaultService: next });
        await reconnect(connection);
        await until(() => observer.getCurrentResult().data === (next ?? "none"));
      }
    } finally {
      stopObserver();
      stopAccess();
      coordinator.dispose();
    }
  });
});

describe("50 pages coming back at once when grants changed", () => {
  it("spreads their reads over the jitter window and sends each query once per page", async () => {
    const board = env.board();
    const { app, grants, records } = await env.start({
      [board.ada]: { vaultService: "Moderate" },
    });
    const count = 50;
    const jitterMs = 600;
    const levelKey = methodKey("vaultService", "level", {});
    const watchedKey = methodKey("taskService", "countOnBoard", { projectId: board.p1 });
    const pages = Array.from({ length: count }, () => {
      const connection = env.track(
        createQuickdrawConnection({
          url: app.url,
          auth: { principal: { userId: board.ada } },
          transports: ["websocket"],
        }),
      );
      const queryClient = freshClient();
      sessionOf(connection, queryClient);
      const coordinator = createInvalidationCoordinator(queryClient);
      const stopReconnect = connection.onReconnect(() => {
        coordinator.refetchAfterReconnect({
          watched: (q) => q.queryKey[3] === "countOnBoard",
          jitterMs,
        });
      });
      const stopAccess = refetchOnAccessChanges(connection, coordinator, { jitterMs });
      const level = new QueryObserver<string>(queryClient, {
        queryKey: levelKey,
        queryFn: ({ signal }) =>
          fetchMethodQuery<string>(
            connection,
            queryClient,
            { service: "vaultService", method: "level", input: {}, key: levelKey },
            signal,
          ),
        retry: false,
      });
      const watched = new QueryObserver<number>(queryClient, {
        queryKey: watchedKey,
        queryFn: ({ signal }) =>
          fetchMethodQuery<number>(
            connection,
            queryClient,
            {
              service: "taskService",
              method: "countOnBoard",
              input: { projectId: board.p1 },
              key: watchedKey,
            },
            signal,
          ),
        retry: false,
      });
      const stops = [
        level.subscribe(() => undefined),
        watched.subscribe(() => undefined),
        stopReconnect,
        stopAccess,
        () => coordinator.dispose(),
      ];
      connection.open();
      return { connection, level, watched, stop: () => stops.forEach((fn) => fn()) };
    });

    try {
      await until(
        () =>
          pages.every(
            (page) =>
              page.level.getCurrentResult().data === "Moderate" &&
              page.watched.getCurrentResult().data === 1,
          ),
        10_000,
      );

      await Promise.all(pages.map((page) => drop(app, page.connection)));
      grants.set(board.ada, { vaultService: "Read" });

      const arrivedAt: number[] = [];
      const startedAt = Date.now();
      const origPush = records.push.bind(records);
      records.push = (...items: CallRecord[]) => {
        for (const item of items) {
          if (item.method === "level") {
            arrivedAt.push(Date.now() - startedAt);
          }
        }
        return origPush(...items);
      };
      const before = records.length;

      await Promise.all(pages.map((page) => reconnect(page.connection)));
      await until(
        () =>
          pages.every((page) => page.level.getCurrentResult().data === "Read") &&
          countCalls(records, "countOnBoard", before) === count,
        10_000,
      );
      await tick(200);

      // Every page read each query once, never twice.
      expect(countCalls(records, "level", before)).toBe(count);
      expect(countCalls(records, "countOnBoard", before)).toBe(count);
      // Reads are spread over the jitter window rather than landing in one burst.
      const min = Math.min(...arrivedAt);
      const max = Math.max(...arrivedAt);
      expect(max - min).toBeGreaterThan(jitterMs / 2);
      expect(arrivedAt.filter((ms) => ms - min < jitterMs / 3).length).toBeGreaterThan(0);
      expect(arrivedAt.filter((ms) => ms - min > jitterMs / 2).length).toBeGreaterThan(0);
    } finally {
      for (const page of pages) {
        page.stop();
      }
    }
  }, 30_000);
});
