// The cache follows the user each `qd:hello` names (RFC 0003 sections 6, 8.1,
// 11.1 and 11.5): another user's hello removes everything quickdraw cached,
// held or not, before anything of it is shown to them or sent on their
// behalf, and the same user on new credentials keeps it. The first block
// drives the session over a fake connection; the others render the hooks
// against a real server, switching the provider's credentials from Ada
// (Admin on P1, who may read a task's `notes`) to Cy (Read on P1) or Ed (no
// access to P1).

import {
  keepPreviousData,
  QueryClient,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { deferred, tick, type Deferred } from "../server/__tests__/fixtures";
import type { QuickdrawConnection } from "./connection";
import { createQuickdrawClient } from "./createClient";
import { collectionKey, entityKey, methodKey } from "./keys";
import type { EntityEntry } from "./live/entities";
import { fakeConnection, fakeHello } from "./live/__tests__/fakeSocket";
import { as, freshClient, liveDataHarness, taskContract } from "./live/__tests__/server";
import { mutateOptimistically } from "./optimisticCall";
import { QuickdrawProvider, useQuickdraw } from "./provider";
import { overlaysOf, storeOf } from "./queryOverlays";
import { renderWithQuickdraw } from "../testing/client";
import { cacheSessionOf } from "./cacheSession";
import { placeholderFromSession } from "./index";
import { sessionOf } from "./session";
import { outgoing, until } from "./__tests__/fixtures";
import { callsOf, framesOf } from "./__tests__/live";

const live = liveDataHarness();
const qd = createQuickdrawClient({ task: taskContract });

describe("the session of a connection and a QueryClient", () => {
  function setup() {
    const fake = fakeConnection();
    fake.setState({ hello: null });
    const queryClient = new QueryClient();
    const session = sessionOf(fake.connection, queryClient);
    const changes: unknown[] = [];
    session.onHello((change) => changes.push(change));
    const keys = [
      methodKey("taskService", "get", { id: "t1" }),
      entityKey("taskService", "t1"),
      collectionKey("taskService", "byProject", "p1"),
    ];
    const fill = (): void => {
      for (const key of keys) {
        queryClient.setQueryData(key, { id: "t1", notes: "SECRET" });
      }
    };
    const cached = (): unknown[] => keys.map((key) => queryClient.getQueryData(key));
    return { fake, queryClient, changes, fill, cached };
  }

  it("empties the cache when the server ends the session or refuses it, as for another user (CLIENT-1)", () => {
    for (const end of [
      (fake: ReturnType<typeof fakeConnection>) => {
        fake.deliver("disconnect", "io server disconnect");
      },
      (fake: ReturnType<typeof fakeConnection>) => {
        fake.deliver(
          "connect_error",
          Object.assign(new Error("Authentication failed"), { data: { code: "UNAUTHENTICATED" } }),
        );
      },
    ]) {
      const { fake, queryClient, changes, fill, cached } = setup();
      fake.setState({ hello: fakeHello("ada") });
      fill();
      const overlays = overlaysOf(queryClient);
      void mutateOptimistically(
        storeOf(queryClient),
        { service: "taskService", entityOutput: true },
        undefined,
        { id: "t1", title: "Pending" },
        () => deferred<unknown>().promise,
      );
      fake.setState({ hello: null, status: "disconnected" });
      end(fake);
      expect(cached()).toEqual([undefined, undefined, undefined]);
      expect(overlays.applyOverlay("taskService", { id: "t1", title: "T1" })).toEqual({
        id: "t1",
        title: "T1",
      });
      expect(changes.at(-1)).toEqual({ switched: true, first: false });
    }
  });

  it("keeps the cache through a refusal that is not the session's, and a failed attempt while reconnecting", () => {
    const { fake, changes, fill, cached } = setup();
    fake.setState({ hello: fakeHello("ada") });
    fill();
    const before = changes.length;
    // Another protocol: the provider reloads the page instead.
    fake.deliver(
      "connect_error",
      Object.assign(new Error("Protocol mismatch"), {
        data: { code: "PROTOCOL_MISMATCH", expected: 6 },
      }),
    );
    // A refusal Socket.IO retries: the socket is still active.
    Object.assign(fake.connection.socket, { active: true });
    fake.deliver(
      "connect_error",
      Object.assign(new Error("Authentication failed"), { data: { code: "UNAUTHENTICATED" } }),
    );
    expect(cached()).toEqual([
      { id: "t1", notes: "SECRET" },
      { id: "t1", notes: "SECRET" },
      { id: "t1", notes: "SECRET" },
    ]);
    expect(changes).toHaveLength(before);
  });

  it("keeps the cache through a dropped transport and the client's own disconnect", () => {
    const { fake, changes, fill, cached } = setup();
    fake.setState({ hello: fakeHello("ada") });
    fill();
    const before = changes.length;
    fake.deliver("disconnect", "transport close");
    fake.deliver("disconnect", "ping timeout");
    fake.deliver("disconnect", "io client disconnect");
    expect(cached()).toEqual([
      { id: "t1", notes: "SECRET" },
      { id: "t1", notes: "SECRET" },
      { id: "t1", notes: "SECRET" },
    ]);
    expect(changes).toHaveLength(before);
  });

  it("removes every quickdraw query and every overlay when a hello names another user", async () => {
    const { fake, queryClient, changes, fill, cached } = setup();
    fake.setState({ hello: fakeHello("ada") });
    fill();
    queryClient.setQueryData(["app", "own"], "kept");
    const overlays = overlaysOf(queryClient);
    void mutateOptimistically(
      storeOf(queryClient),
      { service: "taskService", entityOutput: true },
      undefined,
      { id: "t1", title: "Pending" },
      () => deferred<unknown>().promise,
    );
    expect(overlays.applyOverlay("taskService", { id: "t1", title: "T1" })).toEqual({
      id: "t1",
      title: "Pending",
    });
    // What the overlays' listeners read when told: the queries are removed first.
    const told = vi.fn((): unknown => queryClient.getQueryData(entityKey("taskService", "t1")));
    overlays.subscribe(told);

    fake.setState({ hello: null });
    expect(cached()).not.toContain(undefined);
    fake.setState({ hello: fakeHello("cy") });
    expect(cached()).toEqual([undefined, undefined, undefined]);
    expect(queryClient.getQueryData(["app", "own"])).toBe("kept");
    expect(overlays.applyOverlay("taskService", { id: "t1", title: "T1" })).toEqual({
      id: "t1",
      title: "T1",
    });
    expect(told).toHaveBeenCalled();
    expect(told.mock.results.map((result) => result.value)).toEqual([undefined]);
    expect(changes).toEqual([
      { switched: false, first: true },
      { switched: true, first: true },
    ]);
  });

  it("counts an anonymous socket as a user of its own", () => {
    const { fake, fill, cached } = setup();
    fake.setState({ hello: fakeHello(null) });
    fill();
    fake.setState({ hello: fakeHello("ada") });
    expect(cached()).toEqual([undefined, undefined, undefined]);
    fill();
    fake.setState({ hello: fakeHello(null) });
    expect(cached()).toEqual([undefined, undefined, undefined]);
  });

  it("keeps the cache and refetches it on new credentials for the same user, and does nothing on a reconnect", () => {
    const { fake, queryClient, changes, fill, cached } = setup();
    fake.setState({ hello: fakeHello("ada") });
    fill();
    const held = cached();
    const query = () =>
      queryClient.getQueryCache().find({ queryKey: methodKey("taskService", "get", { id: "t1" }) });
    // A reconnect with the same credentials: a new hello, no null between.
    fake.setState({ hello: fakeHello("ada") });
    expect(query()?.state.isInvalidated).toBe(false);
    // New credentials: the hello is dropped, then the same user's arrives.
    fake.setState({ hello: null });
    fake.setState({ hello: fakeHello("ada") });
    expect(cached()).toEqual(held);
    expect(query()?.state.isInvalidated).toBe(true);
    expect(changes).toEqual([
      { switched: false, first: true },
      { switched: false, first: false },
      { switched: false, first: true },
    ]);
  });

  it("settles a cache loaded for another user when it is made on a connection that has its hello", () => {
    const fake = fakeConnection();
    const queryClient = new QueryClient();
    sessionOf(fake.connection, queryClient);
    queryClient.setQueryData(entityKey("taskService", "t1"), { id: "t1" });
    // A second connection, as another user, on the same cache.
    const other = fakeConnection();
    other.setState({ hello: fakeHello("cy") });
    sessionOf(other.connection, queryClient);
    expect(queryClient.getQueryData(entityKey("taskService", "t1"))).toBeUndefined();
  });

  it("tells its listeners of another user's hello and of a server end once the cache is emptied", () => {
    const { fake, queryClient, fill } = setup();
    fake.setState({ hello: fakeHello("ada") });
    const read: unknown[] = [];
    sessionOf(fake.connection, queryClient).onHello(() => {
      read.push(queryClient.getQueryData(entityKey("taskService", "t1")));
    });
    fill();
    fake.setState({ hello: null });
    fake.setState({ hello: fakeHello("cy") });
    fill();
    fake.setState({ hello: null, status: "disconnected" });
    fake.deliver("disconnect", "io server disconnect");
    expect(read).toEqual([undefined, undefined]);
  });

  it("is one session per connection and cache, however often it is asked for", () => {
    const fake = fakeConnection();
    const queryClient = new QueryClient();
    expect(sessionOf(fake.connection, queryClient)).toBe(sessionOf(fake.connection, queryClient));
    const owner = {};
    const effects = { empty: vi.fn(), refresh: vi.fn() };
    const session = cacheSessionOf(fake.connection, owner, effects);
    expect(cacheSessionOf(fake.connection, owner, effects)).toBe(session);
    expect(cacheSessionOf(fake.connection, {}, effects)).not.toBe(session);
    expect(cacheSessionOf(fakeConnection().connection, owner, effects)).not.toBe(session);
  });
});

/** A provider whose credentials the test switches, the frames its connection sends, and its cache. */
function switchable(url: string) {
  const queryClient = freshClient();
  const grabbed: { connection?: QuickdrawConnection; sent: unknown[][] } = { sent: [] };
  function Grab() {
    const { connection, userId } = useQuickdraw();
    if (grabbed.connection === undefined) {
      grabbed.connection = connection;
      grabbed.sent = outgoing(connection);
    }
    return <p>{`as ${userId ?? "-"}`}</p>;
  }
  const tree = (auth: Record<string, unknown>, children: React.ReactNode) => (
    <QuickdrawProvider
      client={qd}
      url={url}
      auth={auth}
      transports={["websocket"]}
      queryClient={queryClient}
    >
      <Grab />
      {children}
    </QuickdrawProvider>
  );
  return { tree, grabbed, queryClient };
}

/** What each render showed, with the user the connection acted for then. */
type Seen = [user: string | null, shown: string][];

function shownTo(seen: Seen, user: string): string[] {
  return seen.filter(([who]) => who === user).map(([, shown]) => shown);
}

describe("switching users on one provider", () => {
  async function started() {
    const { app } = await live.start();
    const board = live.board();
    await live.prisma().task.update({ where: { id: board.t1 }, data: { notes: "SECRET" } });
    return { app, board };
  }

  function TaskQuery({ id, seen }: { readonly id: string; readonly seen: Seen }) {
    const { userId } = useQuickdraw();
    const { data, error } = qd.task.get.useQuery({ id });
    const shown =
      error === null
        ? `get ${data === undefined ? "none" : `${data.title}/${String(data.notes)}`}`
        : `get refused ${error.code}`;
    seen.push([userId, shown]);
    return <p>{shown}</p>;
  }

  it("shows the next user nothing a query read as the last one, and reads it without its version", async () => {
    const { app, board } = await started();
    const { tree, grabbed } = switchable(app.url);
    const seen: Seen = [];
    const ui = (who: string) =>
      tree({ principal: as(who) }, <TaskQuery id={board.t1} seen={seen} />);
    const view = render(ui(board.ada));
    await screen.findByText("get T1/SECRET");
    view.rerender(ui(board.cy));
    await screen.findByText(`as ${board.cy}`);
    await screen.findByText("get T1/undefined");
    expect(shownTo(seen, board.cy).filter((shown) => shown.includes("SECRET"))).toEqual([]);
    const gets = callsOf(grabbed.sent, "get");
    expect(gets).toHaveLength(2);
    expect(gets[1]).not.toHaveProperty("v");
  });

  it("shows a user who may not read the row no data next to FORBIDDEN", async () => {
    const { app, board } = await started();
    const { tree } = switchable(app.url);
    const seen: Seen = [];
    const ui = (who: string) =>
      tree({ principal: as(who) }, <TaskQuery id={board.t1} seen={seen} />);
    const view = render(ui(board.ada));
    await screen.findByText("get T1/SECRET");
    view.rerender(ui(board.ed));
    await screen.findByText("get refused FORBIDDEN");
    await tick(200);
    expect(shownTo(seen, board.ed).filter((shown) => shown.includes("T1"))).toEqual([]);
    expect(screen.getByText("get refused FORBIDDEN")).toBeTruthy();
  });

  it("shows a row unmounted before the switch as nothing of the last user's when it mounts again", async () => {
    const { app, board } = await started();
    const { tree, grabbed } = switchable(app.url);
    const seen: Seen = [];
    function Row() {
      const { userId } = useQuickdraw();
      const { data } = qd.task.useEntity(board.t1);
      const shown = `row ${data === undefined ? "none" : `${data.title}/${String(data.notes)}`}`;
      seen.push([userId, shown]);
      return <p>{shown}</p>;
    }
    const ui = (who: string, show: boolean) =>
      tree({ principal: as(who) }, show ? <Row /> : <p>hidden</p>);
    const view = render(ui(board.ada, true));
    await screen.findByText("row T1/SECRET");
    view.rerender(ui(board.ada, false));
    await until(() => framesOf(grabbed.sent, "qd:unsub").length === 1);
    view.rerender(ui(board.cy, false));
    await screen.findByText(`as ${board.cy}`);
    view.rerender(ui(board.cy, true));
    expect(shownTo(seen, board.cy)[0]).toBe("row none");
    await screen.findByText("row T1/undefined");
    expect(shownTo(seen, board.cy).filter((shown) => shown.includes("SECRET"))).toEqual([]);
    // Cy's subscribe named no revision of Ada's row.
    expect(framesOf(grabbed.sent, "qd:sub").at(-1)).toEqual({ s: "taskService", ids: [board.t1] });
  });

  it("shows nothing of the last user's scopes, held or mounted again, before the next user's load", async () => {
    const { app, board } = await started();
    const { tree } = switchable(app.url);
    const seen: Seen = [];
    interface Shown {
      readonly error: { readonly code: string } | null;
      readonly items: readonly { readonly title: string }[];
    }
    function useShown(name: string, scope: Shown) {
      const { userId } = useQuickdraw();
      const shown = `${name} ${scope.error?.code ?? scope.items.map((item) => item.title).join(",")}`;
      seen.push([userId, shown]);
      return <p>{shown}</p>;
    }
    function ByProject() {
      return useShown("byProject", qd.task.byProject.useCollection(board.p1));
    }
    function Board() {
      return useShown("board", qd.task.board.useCollection(board.p1));
    }
    const ui = (who: string, show: boolean) =>
      tree(
        { principal: as(who) },
        <>
          <ByProject />
          {show ? <Board /> : null}
        </>,
      );
    const view = render(ui(board.ada, true));
    await screen.findByText("byProject T1");
    await screen.findByText("board T1");
    view.rerender(ui(board.ada, false));
    await tick(50);
    view.rerender(ui(board.ed, false));
    await screen.findByText(`as ${board.ed}`);
    view.rerender(ui(board.ed, true));
    await screen.findByText("byProject FORBIDDEN");
    await screen.findByText("board FORBIDDEN");
    expect(shownTo(seen, board.ed).filter((shown) => shown.includes("T1"))).toEqual([]);
  });

  it("keeps the cache of the same user on new credentials, and refetches it", async () => {
    const { app, board } = await started();
    const { tree, grabbed, queryClient } = switchable(app.url);
    const seen: Seen = [];
    function Row() {
      const { data } = qd.task.useEntity(board.t1);
      return <p>{`row ${data?.title ?? "none"}`}</p>;
    }
    const ui = (auth: Record<string, unknown>) =>
      tree(
        auth,
        <>
          <TaskQuery id={board.t1} seen={seen} />
          <Row />
        </>,
      );
    const view = render(ui({ principal: as(board.ada) }));
    await screen.findByText("get T1/SECRET");
    await screen.findByText("row T1");
    const key = qd.task.get.key({ id: board.t1 });
    const result = queryClient.getQueryData(key);
    const rowKey = entityKey("taskService", board.t1);
    const entry = queryClient.getQueryData<EntityEntry>(rowKey);
    const socket = grabbed.connection?.socket.id;
    const before = seen.length;
    view.rerender(ui({ principal: as(board.ada), refreshed: true }));
    await until(
      () => grabbed.connection?.socket.id !== socket && callsOf(grabbed.sent, "get").length === 2,
    );
    await until(() => framesOf(grabbed.sent, "qd:sub").length === 2);
    await tick(200);
    expect(queryClient.getQueryData(key)).toBe(result);
    // The row names the revision held, and comes whole: its fields depend on the level.
    expect(framesOf(grabbed.sent, "qd:sub")[1]).toHaveProperty("revs", [entry?.rev]);
    const { data, error } = entry ?? {};
    expect(queryClient.getQueryData(rowKey)).toMatchObject({ data, error });
    // While the new credentials awaited their hello the hooks showed nothing; the hello
    // named Ada again, so the kept cache shows again.
    const awaiting = seen.slice(before).filter(([user]) => user === null);
    expect(awaiting.map(([, shown]) => shown)).toContain("get none");
    expect(awaiting.filter(([, shown]) => shown.includes("SECRET"))).toEqual([]);
    expect(seen.at(-1)).toEqual([board.ada, "get T1/SECRET"]);
    expect(screen.getByText("row T1")).toBeTruthy();
  });
});

describe("new credentials awaiting their hello", () => {
  it("show nothing of what is cached in any hook until the hello decides, and the same user's again", async () => {
    let held: Deferred<void> | undefined;
    const { app } = await live.start({
      authenticate: async ({ auth }) => {
        if (auth.hold === true) {
          await held?.promise;
        }
        return (auth.principal as { readonly userId: string } | undefined) ?? null;
      },
    });
    const board = live.board();
    await live.prisma().task.update({ where: { id: board.t1 }, data: { notes: "SECRET" } });
    function View() {
      const query = qd.task.get.useQuery({ id: board.t1 });
      const row = qd.task.useEntity(board.t1);
      const scope = qd.task.byProject.useCollection(board.p1);
      const titles = scope.items.map((item) => item.title).join(",");
      return (
        <p>{`get ${query.data?.notes ?? "none"} row ${row.data?.title ?? "none"} items [${titles}]`}</p>
      );
    }
    const view = await renderWithQuickdraw(<View />, { app, as: as(board.ada), client: qd });
    await view.findByText("get SECRET row T1 items [T1]");
    const key = qd.task.get.key({ id: board.t1 });
    const cached = view.queryClient.getQueryData(key);
    // New credentials for the same user: the handshake waits until released.
    held = deferred();
    await act(async () => {
      view.connection.setAuth({ principal: as(board.ada), hold: true });
      await tick();
    });
    await view.findByText("get none row none items []");
    // Nothing was removed: the hello decides.
    expect(view.queryClient.getQueryData(key)).toBe(cached);
    held.resolve();
    await view.findByText("get SECRET row T1 items [T1]");
    expect(view.queryClient.getQueryData(key)).toBe(cached);
    // Another user: nothing of Ada's shows while their hello is awaited, nor after it.
    held = deferred();
    await act(async () => {
      view.connection.setAuth({ principal: as(board.cy), hold: true });
      await tick();
    });
    await view.findByText("get none row none items []");
    held.resolve();
    await view.findByText("get none row T1 items [T1]");
  });
});

describe("placeholder data across a switch of users", () => {
  async function started() {
    const { app } = await live.start();
    const board = live.board();
    await live.prisma().task.update({ where: { id: board.t1 }, data: { notes: "SECRET" } });
    return { app, board };
  }

  /**
   * `get` with TanStack's `keepPreviousData`, its own or (`byDefault`) the
   * one its `QueryClient` gives every query: the last result stays shown
   * while the next one loads.
   */
  function KeptQuery({
    id,
    enabled = true,
    byDefault = false,
    seen,
  }: {
    readonly id: string;
    readonly enabled?: boolean;
    readonly byDefault?: boolean;
    readonly seen: Seen;
  }) {
    const { userId } = useQuickdraw();
    const { data, error, isPlaceholderData } = qd.task.get.useQuery(
      { id },
      byDefault ? { enabled } : { placeholderData: keepPreviousData, enabled },
    );
    const row = data === undefined ? "none" : `${data.title}/${String(data.notes)}`;
    const shown = error === null ? `get ${row}${isPlaceholderData ? " kept" : ""}` : "get refused";
    seen.push([userId, shown]);
    return <p>{`${userId ?? "-"}: ${shown}`}</p>;
  }

  /** What the renders since `from` showed of the last user's row. */
  const leaked = (seen: Seen, from: number): Seen =>
    seen.slice(from).filter(([, shown]) => shown.includes("SECRET"));

  it("shows the next user nothing a placeholder kept of the last user's result", async () => {
    const { app, board } = await started();
    const seen: Seen = [];
    const view = await renderWithQuickdraw(<KeptQuery id={board.t1} seen={seen} />, {
      app,
      as: as(board.ada),
      client: qd,
    });
    await view.findByText(`${board.ada}: get T1/SECRET`);
    const before = seen.length;
    await act(async () => {
      view.connection.setAuth({ principal: as(board.ed) });
      await tick();
    });
    // Ed may not read T1: the read is refused, and nothing of Ada's shows meanwhile.
    await view.findByText(`${board.ed}: get refused`);
    expect(shownTo(seen, board.ed)).toContain("get none");
    expect(leaked(seen, before)).toEqual([]);
  });

  it("shows the next user nothing of it after a session the server ended, either", async () => {
    const { app, board } = await started();
    const seen: Seen = [];
    const view = await renderWithQuickdraw(<KeptQuery id={board.t1} seen={seen} />, {
      app,
      as: as(board.ada),
      client: qd,
    });
    await view.findByText(`${board.ada}: get T1/SECRET`);
    const before = seen.length;
    app.server.access.disconnectUser(board.ada);
    await view.findByText("-: get none");
    await act(async () => {
      view.connection.setAuth({ principal: as(board.ed) });
      await tick();
    });
    await view.findByText(`${board.ed}: get refused`);
    expect(leaked(seen, before)).toEqual([]);
  });

  it("drops a placeholder already shown at the switch, which TanStack would keep without asking again", async () => {
    const { app, board } = await started();
    const seen: Seen = [];
    const view = await renderWithQuickdraw(<KeptQuery id={board.t1} seen={seen} />, {
      app,
      as: as(board.ada),
      client: qd,
    });
    await view.findByText(`${board.ada}: get T1/SECRET`);
    // Another id, not read yet: Ada's T1 stays shown in its place.
    view.rerender(<KeptQuery id={board.t2} enabled={false} seen={seen} />);
    await view.findByText(`${board.ada}: get T1/SECRET kept`);
    const before = seen.length;
    await act(async () => {
      view.connection.setAuth({ principal: as(board.ed) });
      await tick();
    });
    await view.findByText(`${board.ed}: get none`);
    await tick(100);
    expect(view.getByText(`${board.ed}: get none`)).toBeTruthy();
    expect(leaked(seen, before)).toEqual([]);
  });

  it("treats a placeholder the app's QueryClient gives every query the same way", async () => {
    const { app, board } = await started();
    const seen: Seen = [];
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          staleTime: 5 * 60 * 1000,
          refetchOnWindowFocus: false,
          retry: false,
          placeholderData: keepPreviousData,
        },
      },
    });
    const view = await renderWithQuickdraw(<KeptQuery id={board.t1} byDefault seen={seen} />, {
      app,
      as: as(board.ada),
      client: qd,
      queryClient,
    });
    await view.findByText(`${board.ada}: get T1/SECRET`);
    // The default applies to Ada's own results...
    view.rerender(<KeptQuery id={board.t2} enabled={false} byDefault seen={seen} />);
    await view.findByText(`${board.ada}: get T1/SECRET kept`);
    const before = seen.length;
    await act(async () => {
      view.connection.setAuth({ principal: as(board.ed) });
      await tick();
    });
    // ...and never shows them to Ed.
    await view.findByText(`${board.ed}: get none`);
    await tick(100);
    expect(view.getByText(`${board.ed}: get none`)).toBeTruthy();
    expect(leaked(seen, before)).toEqual([]);
  });
});

describe("live entries under a placeholderData default", () => {
  async function started() {
    const { app } = await live.start();
    const board = live.board();
    await live.prisma().task.update({ where: { id: board.t1 }, data: { notes: "SECRET" } });
    return { app, board };
  }

  /** A `QueryClient` whose every query keeps its last data as a placeholder while the next loads. */
  const keeping = (): QueryClient =>
    new QueryClient({
      defaultOptions: { queries: { placeholderData: keepPreviousData, retry: false } },
    });

  /** A row as a render shows it: `title/notes`, `none`, or the error's code. */
  const rowText = (
    row: { readonly title: string; readonly notes?: string | null } | undefined,
    error: { readonly code: string } | null,
  ): string => {
    if (error !== null) {
      return `refused ${error.code}`;
    }
    return row === undefined ? "none" : `${row.title}/${String(row.notes)}`;
  };

  /**
   * `useEntity` of the row `rowOf` names for the user the connection acts for: the key changes
   * in the render that shows a new hello, as a header showing the signed-in user's row does.
   */
  function UserRow({
    rowOf,
    seen,
  }: {
    readonly rowOf: (userId: string | null) => string | null;
    readonly seen: Seen;
  }) {
    const { userId } = useQuickdraw();
    const id = rowOf(userId);
    const { data, error, isLoading } = qd.task.useEntity(id);
    const shown = `row ${id ?? "-"} ${rowText(data, error)}${isLoading ? " loading" : ""}`;
    seen.push([userId, shown]);
    return <p>{`${userId ?? "-"}: ${shown}`}</p>;
  }

  /** What the renders for `user` showed of the last user's row. */
  const leaked = (seen: Seen, user: string): string[] =>
    shownTo(seen, user).filter((shown) => shown.includes("T1/") || shown.includes("SECRET"));

  it("shows the next user none of the last user's row when its key changes with the hello", async () => {
    const { app, board } = await started();
    const seen: Seen = [];
    const rowOf = (userId: string | null): string | null =>
      userId === board.ada ? board.t1 : userId === board.ed ? board.t2 : null;
    const view = await renderWithQuickdraw(<UserRow rowOf={rowOf} seen={seen} />, {
      app,
      as: as(board.ada),
      client: qd,
      queryClient: keeping(),
    });
    await view.findByText(`${board.ada}: row ${board.t1} T1/SECRET`);
    await act(async () => {
      view.connection.setAuth({ principal: as(board.ed) });
      await tick();
    });
    await view.findByText(new RegExp(`^${board.ed}: row ${board.t2} T2/`));
    expect(leaked(seen, board.ed), JSON.stringify(shownTo(seen, board.ed))).toEqual([]);
  });

  it("shows the next user none of it after a session the server ended, either", async () => {
    const { app, board } = await started();
    const seen: Seen = [];
    const rowOf = (userId: string | null): string | null =>
      userId === board.ada ? board.t1 : userId === board.ed ? board.t2 : null;
    const view = await renderWithQuickdraw(<UserRow rowOf={rowOf} seen={seen} />, {
      app,
      as: as(board.ada),
      client: qd,
      queryClient: keeping(),
    });
    await view.findByText(`${board.ada}: row ${board.t1} T1/SECRET`);
    app.server.access.disconnectUser(board.ada);
    await view.findByText("-: row - none");
    await act(async () => {
      view.connection.setAuth({ principal: as(board.ed) });
      await tick();
    });
    await view.findByText(new RegExp(`^${board.ed}: row ${board.t2} T2/`));
    expect(leaked(seen, board.ed), JSON.stringify(shownTo(seen, board.ed))).toEqual([]);
  });

  it("shows the next user none of the last user's scope when its key changes with the hello", async () => {
    const { app, board } = await started();
    const seen: Seen = [];
    function UserScope() {
      const { userId } = useQuickdraw();
      const scope = userId === board.ada ? board.p1 : userId === board.ed ? board.p2 : null;
      const { items, error, isLoading } = qd.task.byProject.useCollection(scope);
      const titles = error === null ? items.map((item) => item.title).join(",") : error.code;
      const shown = `scope ${scope ?? "-"} [${titles}]${isLoading ? " loading" : ""}`;
      seen.push([userId, shown]);
      return <p>{`${userId ?? "-"}: ${shown}`}</p>;
    }
    const view = await renderWithQuickdraw(<UserScope />, {
      app,
      as: as(board.ada),
      client: qd,
      queryClient: keeping(),
    });
    await view.findByText(`${board.ada}: scope ${board.p1} [T1]`);
    await act(async () => {
      view.connection.setAuth({ principal: as(board.ed) });
      await tick();
    });
    await view.findByText(`${board.ed}: scope ${board.p2} [T2]`);
    const toEd = shownTo(seen, board.ed);
    expect(
      toEd.filter((shown) => shown.includes("T1")),
      JSON.stringify(toEd),
    ).toEqual([]);
  });

  it("shows no other row under a new id of the same user's, and loads it", async () => {
    const { app, board } = await started();
    const t3 = await live.prisma().task.create({ data: { projectId: board.p1, title: "T3" } });
    const seen: Seen = [];
    function Row({ id }: { readonly id: string }) {
      const { userId } = useQuickdraw();
      const { data, error, isLoading } = qd.task.useEntity(id);
      const shown = `row ${id} ${rowText(data, error)}${isLoading ? " loading" : ""}`;
      seen.push([userId, shown]);
      return <p>{shown}</p>;
    }
    const view = await renderWithQuickdraw(<Row id={board.t1} />, {
      app,
      as: as(board.ada),
      client: qd,
      queryClient: keeping(),
    });
    await view.findByText(`row ${board.t1} T1/SECRET`);
    view.rerender(<Row id={t3.id} />);
    await view.findByText(new RegExp(`^row ${t3.id} T3/`));
    const asT3 = shownTo(seen, board.ada).filter((shown) => shown.startsWith(`row ${t3.id} `));
    expect(asT3[0], JSON.stringify(asT3)).toBe(`row ${t3.id} none loading`);
    expect(
      asT3.filter((shown) => shown.includes("T1/")),
      JSON.stringify(asT3),
    ).toEqual([]);
  });
});

describe("placeholder data of an app's own TanStack hook across a switch of users", () => {
  async function started() {
    const { app } = await live.start();
    const board = live.board();
    await live.prisma().task.update({ where: { id: board.t1 }, data: { notes: "SECRET" } });
    return { app, board };
  }

  /**
   * An app's own `useInfiniteQuery` over `get`'s key and call (one page per
   * read), with TanStack's `keepPreviousData`, given through
   * `placeholderFromSession` on every render when `guarded`. It reads, and
   * shows its pages, only while the hello on the current credentials named
   * the user (`isKnown`): until then the cache still holds the last user's
   * results, which a hook of the app's own does not hide.
   */
  function KeptPages({
    id,
    guarded,
    enabled = true,
    seen,
  }: {
    readonly id: string;
    readonly guarded: boolean;
    readonly enabled?: boolean;
    readonly seen: Seen;
  }) {
    const { userId, isKnown } = useQuickdraw();
    const queryClient = useQueryClient();
    const pages = useInfiniteQuery({
      queryKey: [...qd.task.get.key({ id }), "pages"],
      queryFn: ({ signal }) => qd.task.get.call({ id }, { signal }),
      initialPageParam: 0,
      getNextPageParam: () => undefined,
      placeholderData: guarded
        ? placeholderFromSession(queryClient, keepPreviousData)
        : keepPreviousData,
      enabled: isKnown && enabled,
      retry: false,
    });
    const rows = pages.data?.pages.map((row) => `${row.title}/${String(row.notes)}`) ?? [];
    const kept = pages.isPlaceholderData ? " kept" : "";
    const result = pages.error === null ? `pages [${rows.join(", ")}]${kept}` : "pages refused";
    const shown = isKnown ? result : "waiting";
    seen.push([userId, shown]);
    return <p>{`${userId ?? "-"}: ${shown}`}</p>;
  }

  /** What the renders since `from` showed of the last user's row. */
  const leaked = (seen: Seen, from: number): Seen =>
    seen.slice(from).filter(([, shown]) => shown.includes("SECRET"));

  /** Ada reads T1, then the provider switches to Ed, who may not read it; returns what was seen since. */
  async function switchFromAdaToEd(guarded: boolean) {
    const { app, board } = await started();
    const seen: Seen = [];
    const view = await renderWithQuickdraw(
      <KeptPages id={board.t1} guarded={guarded} seen={seen} />,
      { app, as: as(board.ada), client: qd },
    );
    await view.findByText(`${board.ada}: pages [T1/SECRET]`);
    const before = seen.length;
    await act(async () => {
      view.connection.setAuth({ principal: as(board.ed) });
      await tick();
    });
    await view.findByText(`${board.ed}: pages refused`);
    return { board, leaked: leaked(seen, before), ed: shownTo(seen, board.ed) };
  }

  it("shows the next user none of the last user's pages through placeholderFromSession", async () => {
    const { leaked: shown, ed } = await switchFromAdaToEd(true);
    expect(shown).toEqual([]);
    expect(ed).toContain("pages []");
  });

  it("shows them to the next user as a placeholder without it, as TanStack keeps them", async () => {
    const { board, leaked: shown } = await switchFromAdaToEd(false);
    expect(shown).toContainEqual([board.ed, "pages [T1/SECRET] kept"]);
  });

  it("drops a placeholder already shown at the switch, since it is asked again on every render", async () => {
    const { app, board } = await started();
    const seen: Seen = [];
    const view = await renderWithQuickdraw(<KeptPages id={board.t1} guarded seen={seen} />, {
      app,
      as: as(board.ada),
      client: qd,
    });
    await view.findByText(`${board.ada}: pages [T1/SECRET]`);
    // Another id, not read yet: Ada's T1 page stays shown in its place.
    view.rerender(<KeptPages id={board.t2} guarded enabled={false} seen={seen} />);
    await view.findByText(`${board.ada}: pages [T1/SECRET] kept`);
    const before = seen.length;
    await act(async () => {
      view.connection.setAuth({ principal: as(board.ed) });
      await tick();
    });
    await view.findByText(`${board.ed}: pages []`);
    await tick(100);
    expect(view.getByText(`${board.ed}: pages []`)).toBeTruthy();
    expect(leaked(seen, before)).toEqual([]);
  });
});
