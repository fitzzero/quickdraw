// Queries that ask again without React end to end (RFC 0003 sections 11.3
// and 11.5), in the `client-core` project: React and TanStack Query are
// refused in this process (scripts/refuse-react.mjs). `holdQuery` keeps the
// answer to a contract's query current against a real server: when what it
// watches changes, after a lost connection, for another user, through a
// refusal, and until a `release()` in the middle of it. Then `refresh()` of a
// row that failed.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuickdrawError } from "../../src/index";
import * as core from "../../src/client/core";
import { deferred } from "../../src/server/__tests__/fixtures";
import { initQuickdraw, type Principal, type ServiceGrants } from "../../src/server/index";
import { as, e2eApp, tick } from "../fixtures/app";
import { noteContract } from "../fixtures/contracts";
import { noteContract as notes, taskContract } from "../fixtures/forPages";
import { bringBack, drop, holdAnswers, liveStores } from "./live";

const e2e = e2eApp();
const lives = liveStores();

type Notes = Readonly<{ lines: { text: string }[] }>;

beforeEach(() => {
  // What waits at random after a reconnect waits no longer than it must.
  vi.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** The app with the notes, whose every reader and answer the test sees and gives. */
async function start() {
  const readers: string[] = [];
  let answer = (_userId: string, _signal: AbortSignal): Promise<Notes> | Notes => ({ lines: [] });
  const service = initQuickdraw<{ principal: Principal }>().defineService(noteContract, {
    methods: {
      read: {
        access: "authenticated",
        handler: async ({ ctx }) => {
          readers.push(ctx.principal.userId);
          return await answer(ctx.principal.userId, ctx.signal);
        },
      },
      write: { access: "authenticated", handler: () => null },
    },
  });
  const started = await e2e.start({ services: [service] });
  return {
    ...started,
    board: e2e.board(),
    readers,
    /** What `read` answers from now on. */
    onRead(next: typeof answer): void {
      answer = next;
    },
    /** How often `method` was asked for over any connection. */
    asked: (method: string): number =>
      started.records.filter((record) => record.method === method).length,
  };
}

/** The notes held in `live`, and every snapshot its listener heard. */
function holdNotes(live: core.LiveStore, about = "today") {
  const heard: core.QuerySnapshot<Notes>[] = [];
  const target = { contract: notes, method: "read", input: { about } } as const;
  const held = core.holdQuery(live, target, (snapshot) => {
    heard.push(snapshot);
  });
  return { held, heard };
}

const said = (...texts: string[]): Notes => ({ lines: texts.map((text) => ({ text })) });

const LOADING = { data: undefined, error: null, isLoading: true };

describe("a query that watches", () => {
  /** How many tasks P1 has, held in `live`, and every count its listener heard. */
  function holdCount(live: core.LiveStore, projectId: string) {
    const heard: (number | undefined)[] = [];
    const target = {
      contract: taskContract,
      method: "countOnBoard",
      input: { projectId },
    } as const;
    const held = core.holdQuery(live, target, ({ data }) => {
      heard.push(data);
    });
    return { held, heard };
  }

  it("asks once at first, and again when what it watches has changed, once for all who hold it", async () => {
    const { app, board, asked } = await start();
    const live = lives.as(app, board.ada);
    const first = holdCount(live, board.p1);
    const second = holdCount(live, board.p1);
    expect(first.held.current()).toEqual(LOADING);
    await vi.waitFor(() => expect(first.held.current().data).toBe(1));
    await app.as(as(board.bo)).taskService.create({ projectId: board.p1, title: "New" });
    await vi.waitFor(() => expect(first.held.current().data).toBe(2));
    // Another project's board is none of its business.
    await app.as(as(board.ed)).taskService.create({ projectId: board.p2, title: "Elsewhere" });
    await tick(300);
    expect(first.heard).toEqual([undefined, 1, 2]);
    expect(second.heard).toEqual([undefined, 1, 2]);
    expect(asked("countOnBoard")).toBe(2);
    // Connected already, it waits until the server tells it of changes, and asks once then too.
    const other = holdCount(live, board.p3);
    await vi.waitFor(() => expect(other.held.current().data).toBe(0));
    await tick(300);
    expect(asked("countOnBoard")).toBe(3);
  });

  it("has one question on its way at a time, and one more after it for all that changed meanwhile", async () => {
    const { app, board, asked } = await start();
    const live = lives.as(app, board.ada);
    await vi.waitFor(() => expect(live.connection.getState().hello).not.toBeNull());
    const answers = holdAnswers(app, "countOnBoard");
    const { held, heard } = holdCount(live, board.p1);
    await vi.waitFor(() => expect(answers.waiting()).toBe(1));
    for (const title of ["A", "B", "C"]) {
      await app.as(as(board.bo)).taskService.create({ projectId: board.p1, title });
    }
    await tick(300);
    expect(asked("countOnBoard")).toBe(1);
    answers.release();
    await vi.waitFor(() => expect(held.current().data).toBe(4));
    await tick(300);
    expect(heard).toEqual([undefined, 1, 4]);
    expect(asked("countOnBoard")).toBe(2);
  });

  it("hears of what changed while nobody was connected", async () => {
    const { app, board } = await start();
    const live = lives.as(app, board.ada);
    const { held, heard } = holdCount(live, board.p1);
    await vi.waitFor(() => expect(held.current().data).toBe(1));
    await drop(app, live.connection);
    await app.as(as(board.bo)).taskService.create({ projectId: board.p1, title: "Meanwhile" });
    await bringBack(live.connection);
    await vi.waitFor(() => expect(held.current().data).toBe(2));
    // Then the server tells it again.
    await app.as(as(board.bo)).taskService.create({ projectId: board.p1, title: "After" });
    await vi.waitFor(() => expect(held.current().data).toBe(3));
    expect(heard).toEqual([undefined, 1, 2, 3]);
  });
});

describe("a held query", () => {
  it("shows an answer once, keeps what is the same in the next one, and asks again on refresh()", async () => {
    const { app, board, readers, onRead } = await start();
    onRead(() => said("one", "two"));
    const live = lives.as(app, board.ada);
    const { held, heard } = holdNotes(live);
    await held.refresh();
    expect(heard).toEqual([LOADING, { data: said("one", "two"), error: null, isLoading: false }]);
    const before = held.current();
    await held.refresh();
    // Asked, and nothing new: the same object, and nobody is called.
    expect(readers).toHaveLength(2);
    expect(held.current()).toBe(before);
    expect(heard).toHaveLength(2);
    onRead(() => said("one", "three"));
    await held.refresh();
    expect(held.current().data).toEqual(said("one", "three"));
    expect(held.current().data?.lines[0]).toBe(before.data?.lines[0]);
    // Another input is another query.
    const other = holdNotes(live, "tomorrow");
    expect(other.held.current()).toEqual(LOADING);
  });

  it("loses the answer with a refusal, keeps it beside any other error, and shows the next one", async () => {
    const { app, board, onRead } = await start();
    const live = lives.as(app, board.ada);
    const refuse = (code: "FORBIDDEN" | "CONFLICT") => () => {
      throw new QuickdrawError(code, "Not now");
    };
    onRead(refuse("FORBIDDEN"));
    const { held, heard } = holdNotes(live);
    await held.refresh();
    expect(held.current()).toMatchObject({ data: undefined, isLoading: false });
    expect(held.current().error).toMatchObject({ code: "FORBIDDEN" });
    onRead(() => said("allowed"));
    await held.refresh();
    expect(held.current()).toEqual({ data: said("allowed"), error: null, isLoading: false });
    // With nothing to show beside the refusal, it was loading again meanwhile.
    expect(heard.map(({ isLoading, error }) => [isLoading, error?.code])).toEqual([
      [true, undefined],
      [false, "FORBIDDEN"],
      [true, undefined],
      [false, undefined],
    ]);
    onRead(refuse("CONFLICT"));
    await held.refresh();
    expect(held.current()).toMatchObject({ data: said("allowed"), error: { code: "CONFLICT" } });
    onRead(refuse("FORBIDDEN"));
    await held.refresh();
    expect(held.current()).toMatchObject({ data: undefined, error: { code: "FORBIDDEN" } });
  });

  it("asks again when the user's grants change", async () => {
    const { app, board, readers, onRead } = await start();
    const live = lives.as(app, board.ada);
    const { held } = holdNotes(live);
    await vi.waitFor(() => expect(held.current().isLoading).toBe(false));
    onRead(() => said("for whoever may"));
    app.server.io.emit("qd:access", { serviceAccess: {} });
    await vi.waitFor(() => expect(held.current().data).toEqual(said("for whoever may")));
    expect(readers).toHaveLength(2);
  });

  it("asks again after a lost connection, in the middle of a question too", async () => {
    const { app, board, readers, onRead } = await start();
    onRead(() => said("before"));
    const live = lives.as(app, board.ada);
    const { held, heard } = holdNotes(live);
    await vi.waitFor(() => expect(held.current().data).toEqual(said("before")));
    onRead(() => said("after"));
    await drop(app, live.connection);
    // The last answer stays while there is no connection, and until the next one.
    expect(held.current().data).toEqual(said("before"));
    await bringBack(live.connection);
    await vi.waitFor(() => expect(held.current().data).toEqual(said("after")));
    // Now the connection goes while the server is still at it.
    const never = deferred<Notes>();
    onRead(() => never.promise);
    const refreshed = held.refresh();
    await vi.waitFor(() => expect(readers).toHaveLength(3));
    await drop(app, live.connection);
    onRead(() => said("at last"));
    await bringBack(live.connection);
    await refreshed;
    expect(held.current()).toEqual({ data: said("at last"), error: null, isLoading: false });
    expect(heard.map(({ data }) => data?.lines[0]?.text)).toEqual([
      undefined,
      "before",
      "after",
      "at last",
    ]);
  });

  it("shows another user nothing of the last one's, not even an answer that was on its way", async () => {
    const { app, board, onRead } = await start();
    const late = deferred<Notes>();
    onRead((userId) => (userId === board.ada ? late.promise : said("for Bo")));
    const live = lives.as(app, board.ada);
    const waiting = holdNotes(live);
    const shown = holdNotes(live, "tomorrow");
    await vi.waitFor(() => expect(live.connection.getState().hello).not.toBeNull());
    late.resolve(said("for Ada"));
    await vi.waitFor(() => expect(shown.held.current().data).toEqual(said("for Ada")));
    const later = deferred<Notes>();
    onRead((userId) => (userId === board.ada ? later.promise : said("for Bo")));
    const refreshed = waiting.held.refresh();
    live.connection.setAuth({ principal: as(board.bo) });
    // From the moment the credentials change.
    expect(shown.held.current()).toEqual(LOADING);
    expect(waiting.held.current()).toEqual(LOADING);
    later.resolve(said("for Ada, too late"));
    await refreshed;
    await vi.waitFor(() => expect(shown.held.current().data).toEqual(said("for Bo")));
    await tick(50);
    for (const { heard } of [waiting, shown]) {
      expect(heard.map(({ data }) => data?.lines[0]?.text)).toEqual([
        undefined,
        "for Ada",
        undefined,
        "for Bo",
      ]);
    }
  });

  it("asks anew as the same user on new credentials, and keeps the answer meanwhile", async () => {
    const { app, board, readers, onRead } = await start();
    onRead(() => said("mine"));
    const live = lives.as(app, board.ada);
    const { held } = holdNotes(live);
    await vi.waitFor(() => expect(held.current().data).toEqual(said("mine")));
    onRead(() => said("mine, by the new token"));
    live.connection.setAuth({ principal: as(board.ada), refreshed: true });
    await vi.waitFor(() => expect(held.current().data).toEqual(said("mine, by the new token")));
    expect(readers).toEqual([board.ada, board.ada]);
  });

  it("is let go of in the middle of a question: the server hears it, and the listener nothing more", async () => {
    const { app, board, readers, onRead } = await start();
    const cancelled = deferred();
    onRead((_userId, signal) => {
      signal.addEventListener("abort", () => {
        cancelled.resolve();
      });
      return deferred<Notes>().promise;
    });
    const live = lives.as(app, board.ada);
    const { held, heard } = holdNotes(live);
    await vi.waitFor(() => expect(readers).toHaveLength(1));
    const refreshed = held.refresh();
    held.release();
    held.release();
    await cancelled.promise;
    await refreshed;
    // Asked for nothing any more.
    await held.refresh();
    await tick(50);
    expect(readers).toHaveLength(1);
    expect(heard).toEqual([LOADING]);
    expect(held.current()).toEqual(LOADING);
  });

  it("shows at once what a mutation will change in the row it returns, and takes back what is refused", async () => {
    const { app, board, gate } = await start();
    const live = lives.as(app, board.ada);
    const titles: (string | undefined)[] = [];
    const target = { contract: taskContract, method: "get", input: { id: board.t1 } } as const;
    const held = core.holdQuery(live, target, ({ data }) => {
      titles.push(data?.title);
    });
    await vi.waitFor(() => expect(held.current().data?.title).toBe("T1"));
    const rename = core.mutationOf(live, { contract: taskContract, method: "rename" });
    const open = gate.hold();
    const refused = rename.mutateAsync({ id: board.t1, title: "conflict" });
    expect(held.current().data?.title).toBe("conflict");
    await tick();
    open();
    await expect(refused).rejects.toMatchObject({ code: "CONFLICT" });
    await vi.waitFor(() => expect(titles).toEqual([undefined, "T1", "conflict", "T1"]));
  });

  it("takes a kit's query too: a search, for the words it was held with", async () => {
    const { app, board } = await start();
    const live = lives.as(app, board.ada);
    const search = (q: string) =>
      core.holdQuery(
        live,
        { contract: taskContract, method: "search", input: { q } },
        () => undefined,
      );
    const [found, none] = [search("t1"), search("nothing of it")];
    await Promise.all([found.refresh(), none.refresh()]);
    expect(found.current().data?.items.map(({ title }) => title)).toEqual(["T1"]);
    expect(none.current().data?.items).toEqual([]);
  });

  it("refuses what the contract does not declare, and what is no query", async () => {
    const { app, board } = await start();
    const live = lives.as(app, board.ada);
    const hold = (method: string) =>
      core.holdQuery(
        live,
        { contract: notes, method: method as "read", input: { about: "x" } },
        () => undefined,
      );
    expect(() => hold("nope")).toThrow("holdQuery: noteService declares no method nope");
    expect(() => hold("write")).toThrow("holdQuery: noteService.write is a mutation");
  });
});

describe("refresh() without a connection", () => {
  it("resolves for a row, a scope and a query when the server ends the session, and after that", async () => {
    const { app, board, onRead } = await start();
    const live = lives.as(app, board.ada);
    const { held } = holdNotes(live);
    const row = core.holdEntity(live, { contract: taskContract, id: board.t1 }, () => undefined);
    const scope = core.holdCollection(
      live,
      { contract: taskContract, collection: "board", scope: board.p1 },
      () => undefined,
    );
    const all = [row, scope, held];
    await Promise.all(all.map(async (each) => await each.refresh()));
    expect(all.map((each) => each.current().isLoading)).toEqual([false, false, false]);
    onRead(() => deferred<Notes>().promise);
    const waiting = held.refresh();
    app.server.io.disconnectSockets();
    // Whoever shows a spinner until then takes it down, and "Try again" ends at once.
    await waiting;
    expect(live.connection.getState().status).toBe("disconnected");
    await Promise.all(all.map(async (each) => await each.refresh()));
    live.connection.close();
    await Promise.all(all.map(async (each) => await each.refresh()));
  });

  it("resolves before the app opens it too, and with the answer from then on", async () => {
    const { app, board } = await start();
    const live = lives.unopened(app, board.ada);
    const all = [
      core.holdEntity(live, { contract: taskContract, id: board.t1 }, () => undefined),
      core.holdCollection(
        live,
        { contract: taskContract, collection: "board", scope: board.p1 },
        () => undefined,
      ),
      holdNotes(live).held,
    ];
    await Promise.all(all.map(async (each) => await each.refresh()));
    expect(all.map((each) => each.current().isLoading)).toEqual([true, true, true]);
    live.connection.open();
    await Promise.all(all.map(async (each) => await each.refresh()));
    expect(all.map((each) => each.current().isLoading)).toEqual([false, false, false]);
  });
});

describe("a row held over a lost connection", () => {
  it("has the fields of the level its user has on the next one", async () => {
    const { app, board, write } = await start();
    const setRole = async (role: string) =>
      await write((db) =>
        db.projectMember.updateMany({ where: { userId: board.bo }, data: { role } }),
      );
    await setRole("Admin");
    const live = lives.as(app, board.bo);
    const row = core.holdEntity(live, { contract: taskContract, id: board.t1 }, () => undefined);
    for (const [now, next] of [
      ["Admin", "Read"],
      ["Read", "Admin"],
    ] as const) {
      await vi.waitFor(() => expect("notes" in (row.current().data ?? {})).toBe(now === "Admin"));
      await drop(app, live.connection);
      await setRole(next);
      await bringBack(live.connection);
      await vi.waitFor(() => expect("notes" in (row.current().data ?? {})).toBe(next === "Admin"));
    }
    row.release();
  });
});

describe("refresh() of a held row", () => {
  it("asks for a row again that was refused, and says when it is answered", async () => {
    const { app, board, write } = await start();
    const live = lives.as(app, board.cy);
    const row = core.holdEntity(live, { contract: taskContract, id: board.t2 }, () => undefined);
    await vi.waitFor(() => expect(row.current().error).toMatchObject({ code: "FORBIDDEN" }));
    // Still not hers to read.
    await row.refresh();
    expect(row.current().error).toMatchObject({ code: "FORBIDDEN" });
    await write((db) =>
      db.project.update({ where: { id: board.p2 }, data: { ownerId: board.cy } }),
    );
    await row.refresh();
    expect(row.current()).toMatchObject({ data: { title: "T2" }, isLoading: false, error: null });
  });

  it("resolves by an answer that was asked for after it, over a lost connection too, or once let go", async () => {
    const { app, board } = await start();
    const live = lives.as(app, board.ada);
    const heard: (string | undefined)[] = [];
    const row = core.holdEntity(live, { contract: taskContract, id: board.t1 }, ({ data }) => {
      heard.push(data?.title);
    });
    // The first question is on its way still.
    await row.refresh();
    expect(row.current().data?.title).toBe("T1");
    const same = row.current();
    await row.refresh();
    expect(row.current()).toBe(same);
    await drop(app, live.connection);
    const refreshed = row.refresh();
    await app.as(as(board.bo)).taskService.rename({ id: board.t1, title: "Meanwhile" });
    await bringBack(live.connection);
    await refreshed;
    expect(row.current().data?.title).toBe("Meanwhile");
    await drop(app, live.connection);
    const unanswered = row.refresh();
    row.release();
    await unanswered;
    await row.refresh();
    expect(heard).toEqual([undefined, "T1", "Meanwhile"]);
  });

  it("is answered for whoever signed in meanwhile, who sees nothing of the last user's row", async () => {
    const { app, board } = await start();
    const live = lives.as(app, board.ada);
    const heard: core.EntitySnapshot<{ title: string }>[] = [];
    const row = core.holdEntity(live, { contract: taskContract, id: board.t1 }, (shown) => {
      heard.push(shown);
    });
    await vi.waitFor(() => expect(row.current().data?.title).toBe("T1"));
    const refreshed = row.refresh();
    live.connection.setAuth({ principal: as(board.ed) });
    expect(row.current()).toMatchObject({ data: undefined, isLoading: true });
    await refreshed;
    expect(row.current()).toMatchObject({ data: undefined, error: { code: "FORBIDDEN" } });
    await tick(50);
    expect(heard.map(({ data, error }) => data?.title ?? error?.code)).toEqual([
      undefined,
      "T1",
      undefined,
      "FORBIDDEN",
    ]);
  });
});

describe("grants that changed while the line was down (client-core)", () => {
  async function startWithGrants(initialGrants: Readonly<Record<string, ServiceGrants>> = {}) {
    const grants = new Map<string, ServiceGrants>(Object.entries(initialGrants));
    const cookies = new Map<string, string>();
    const service = initQuickdraw<{ principal: Principal }>().defineService(noteContract, {
      methods: {
        read: {
          access: { service: "Read" },
          handler: ({ ctx }) => said(ctx.principal.serviceAccess?.noteService ?? "none"),
        },
        write: { access: "authenticated", handler: () => null },
      },
    });
    const started = await e2e.start({
      services: [service],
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
    const board = e2e.board();
    await e2e.prisma().task.update({ where: { id: board.t1 }, data: { notes: "SECRET-P1" } });
    await e2e.prisma().task.update({ where: { id: board.t2 }, data: { notes: "SECRET-P2" } });
    return {
      ...started,
      board,
      grants,
      cookies,
      askedSince: (method: string, since: number): number =>
        started.records.slice(since).filter((record) => record.method === method).length,
    };
  }

  it("takes away, gives, and changes grants both ways to match a newly opened live store", async () => {
    const board = e2e.board();
    const { app, grants, records, askedSince } = await startWithGrants({
      [board.cy]: { noteService: "Moderate", taskService: "Admin" },
    });
    const live = lives.as(app, board.cy);
    const note = holdNotes(live).held;
    const taskP1 = core.holdQuery(
      live,
      { contract: taskContract, method: "get", input: { id: board.t1 } },
      () => undefined,
    );
    const taskP2 = core.holdQuery(
      live,
      { contract: taskContract, method: "get", input: { id: board.t2 } },
      () => undefined,
    );
    const countP2 = core.holdQuery(
      live,
      { contract: taskContract, method: "countOnBoard", input: { projectId: board.p2 } },
      () => undefined,
    );
    const rowP2 = core.holdEntity(live, { contract: taskContract, id: board.t2 }, () => undefined);
    const boardP2 = core.holdCollection(
      live,
      { contract: taskContract, collection: "board", scope: board.p2 },
      () => undefined,
    );

    await vi.waitFor(() => {
      expect(note.current().data).toEqual(said("Moderate"));
      expect(taskP1.current().data?.notes).toBe("SECRET-P1");
      expect(taskP2.current().data?.notes).toBe("SECRET-P2");
      expect(countP2.current().data).toBe(1);
      expect(rowP2.current().data?.notes).toBe("SECRET-P2");
      expect(boardP2.current().items.map((item) => item.title)).toEqual(["T2"]);
    });

    // Lower grants (Moderate -> Read, Admin -> Read).
    await drop(app, live.connection);
    grants.set(board.cy, { noteService: "Read", taskService: "Read" });
    const beforeLower = records.length;
    await bringBack(live.connection);
    await vi.waitFor(() => {
      expect(note.current().data).toEqual(said("Read"));
      expect(taskP1.current().data?.notes).toBeUndefined();
      expect(taskP2.current()).toMatchObject({ data: undefined, error: { code: "FORBIDDEN" } });
      expect(countP2.current()).toMatchObject({ data: undefined, error: { code: "FORBIDDEN" } });
      expect(rowP2.current()).toMatchObject({ data: undefined, error: { code: "FORBIDDEN" } });
      expect(boardP2.current()).toMatchObject({ items: [], error: { code: "FORBIDDEN" } });
    });
    await tick(100);
    // Each query asked once, never twice.
    expect(askedSince("read", beforeLower)).toBe(1);
    expect(askedSince("countOnBoard", beforeLower)).toBe(1);

    // Take remaining grants away completely (Read -> none).
    await drop(app, live.connection);
    grants.set(board.cy, {});
    await bringBack(live.connection);
    await vi.waitFor(() => {
      expect(note.current()).toMatchObject({ data: undefined, error: { code: "FORBIDDEN" } });
    });

    // Give grants back (none -> Read -> Moderate/Admin).
    await drop(app, live.connection);
    grants.set(board.cy, { noteService: "Read", taskService: "Read" });
    await bringBack(live.connection);
    await vi.waitFor(() => {
      expect(note.current().data).toEqual(said("Read"));
    });

    await drop(app, live.connection);
    grants.set(board.cy, { noteService: "Moderate", taskService: "Admin" });
    await bringBack(live.connection);
    await vi.waitFor(() => {
      expect(note.current().data).toEqual(said("Moderate"));
      expect(taskP1.current().data?.notes).toBe("SECRET-P1");
      expect(taskP2.current().data?.notes).toBe("SECRET-P2");
      expect(countP2.current().data).toBe(1);
      expect(rowP2.current().data?.notes).toBe("SECRET-P2");
      expect(boardP2.current().items.map((item) => item.title)).toEqual(["T2"]);
    });

    // Matches a freshly opened live store.
    const fresh = lives.as(app, board.cy);
    const freshNote = holdNotes(fresh).held;
    const freshTask = core.holdQuery(
      fresh,
      { contract: taskContract, method: "get", input: { id: board.t2 } },
      () => undefined,
    );
    await vi.waitFor(() => {
      expect(freshNote.current().data).toEqual(said("Moderate"));
      expect(freshTask.current().data?.notes).toBe("SECRET-P2");
    });
    expect(note.current().data).toEqual(freshNote.current().data);
    expect(taskP2.current().data).toEqual(freshTask.current().data);
  });

  it("shows another user on the connection nothing of the one before and reads once", async () => {
    const board = e2e.board();
    const { app, cookies, records, askedSince } = await startWithGrants({
      [board.ada]: { noteService: "Moderate", taskService: "Admin" },
      [board.cy]: { noteService: "Read" },
    });
    cookies.set("c1", board.ada);
    const live = lives.as(app, board.ada, { auth: { cookie: "c1" } });
    const seen: (string | undefined)[] = [];
    const note = holdNotes(live).held;
    const task = core.holdQuery(
      live,
      { contract: taskContract, method: "get", input: { id: board.t1 } },
      ({ data }) => {
        seen.push(data?.notes ?? undefined);
      },
    );
    await vi.waitFor(() => {
      expect(note.current().data).toEqual(said("Moderate"));
      expect(task.current().data?.notes).toBe("SECRET-P1");
    });

    await drop(app, live.connection);
    cookies.set("c1", board.cy);
    const before = records.length;
    const seenBefore = seen.length;
    await bringBack(live.connection);
    await vi.waitFor(() => {
      expect(note.current().data).toEqual(said("Read"));
      expect(task.current().data?.title).toBe("T1");
      expect(task.current().data?.notes).toBeUndefined();
    });
    await tick(100);
    expect(seen.slice(seenBefore).filter((notesText) => notesText === "SECRET-P1")).toEqual([]);
    expect(askedSince("read", before)).toBe(1);
    expect(askedSince("get", before)).toBe(1);
  });

  it("spreads 50 live stores coming back at once when grants changed and asks each query once", async () => {
    // Use real random jitter for this test instead of the file's Math.random -> 0 mock.
    vi.restoreAllMocks();
    const board = e2e.board();
    const { app, grants, records, askedSince } = await startWithGrants({
      [board.ada]: { noteService: "Moderate" },
    });
    const count = 50;
    const stores = Array.from({ length: count }, () => {
      const live = lives.as(app, board.ada);
      const note = holdNotes(live).held;
      return { live, note };
    });
    await vi.waitFor(
      () => {
        expect(
          stores.every((entry) => entry.note.current().data?.lines[0]?.text === "Moderate"),
        ).toBe(true);
      },
      { timeout: 10_000 },
    );

    await Promise.all(stores.map((entry) => drop(app, entry.live.connection)));
    grants.set(board.ada, { noteService: "Read" });

    const arrivedAt: number[] = [];
    const startedAt = Date.now();
    const origPush = records.push.bind(records);
    records.push = (...items) => {
      for (const item of items) {
        if (item.method === "read") {
          arrivedAt.push(Date.now() - startedAt);
        }
      }
      return origPush(...items);
    };
    const before = records.length;

    await Promise.all(stores.map((entry) => bringBack(entry.live.connection)));
    await vi.waitFor(
      () => {
        expect(stores.every((entry) => entry.note.current().data?.lines[0]?.text === "Read")).toBe(
          true,
        );
      },
      { timeout: 10_000 },
    );
    await tick(200);

    // Each live store asked once, never twice.
    expect(askedSince("read", before)).toBe(count);
    // Spread across the 2,000 ms reconnect jitter window rather than bursting at qd:hello.
    const min = Math.min(...arrivedAt);
    const max = Math.max(...arrivedAt);
    expect(max - min).toBeGreaterThan(800);
    expect(arrivedAt.filter((ms) => ms - min > 800).length).toBeGreaterThan(0);
  }, 30_000);
});
