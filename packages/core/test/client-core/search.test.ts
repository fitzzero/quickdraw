// Searching while somebody types, without React, end to end (RFC 0003
// sections 11.5 and 12.2), in the `client-core` project: React and TanStack
// Query are refused in this process (scripts/refuse-react.mjs). `holdSearch`
// waits for a pause, cancels what a newer text replaced, keeps the last
// results meanwhile, and follows a held scope, a lost connection, another
// user, a refusal, and a `release()` in the middle of it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuickdrawError } from "../../src/index";
import * as core from "../../src/client/core";
import { deferred } from "../../src/server/__tests__/fixtures";
import { as, e2eApp, tick } from "../fixtures/app";
import { officeContract, taskContract } from "../fixtures/forPages";
import { bringBack, drop, liveStores } from "./live";
import { startOffice } from "./office";

const e2e = e2eApp();
const lives = liveStores();

beforeEach(() => {
  // What waits at random after a reconnect waits no longer than it must.
  vi.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(() => {
  vi.restoreAllMocks();
});

type Found = core.SearchSnapshot<{ id: string; title: string }>;

/** A search held in `live`, and every snapshot its listener heard. */
function holdFound(
  live: core.LiveStore,
  options: { readonly scope?: string; readonly debounceMs?: number } = {},
) {
  const heard: Found[] = [];
  const target = { contract: officeContract, method: "search", debounceMs: 0, ...options } as const;
  const held = core.holdSearch(live, target, (snapshot) => {
    heard.push(snapshot);
  });
  return {
    held,
    heard,
    titles: () => held.current().items.map(({ title }) => title),
    /** Types `text`, and waits until its results are there. */
    async find(text: string): Promise<void> {
      held.type(text);
      await vi.waitFor(() => expect(held.current().isSearching).toBe(false));
    },
  };
}

const NOTHING = { items: [], hasMore: false, isSearching: false, isLoading: false, error: null };

/** What the listener heard, one line for each. */
const lines = (heard: readonly Found[]): string[] =>
  heard.map(
    ({ items, isLoading, isSearching }) =>
      `${isLoading ? "loading" : isSearching ? "searching" : "done"}: ${items.map(({ title }) => title).join(", ")}`,
  );

describe("holdSearch", () => {
  it("sends one search once typing pauses, trimmed, and none for a text that is too short", async () => {
    const { app, board, outcomes, addTasks } = await startOffice(e2e);
    await addTasks("Task 1", "Task 2");
    const sent: string[] = [];
    const live = lives.as(app, board.ada);
    live.connection.socket.onAnyOutgoing((event: string, frame: { m?: string; i?: unknown }) => {
      if (event === "qd:call" && frame.m === "search") {
        sent.push(JSON.stringify(frame.i));
      }
    });
    const { held, heard } = holdFound(live, { debounceMs: 100 });
    expect(held.current()).toEqual(NOTHING);
    held.type(" t ");
    await tick(150);
    expect(held.current()).toEqual(NOTHING);
    for (const text of ["ta", "tas", "task", "task "]) {
      held.type(text);
    }
    expect(held.current()).toEqual({ ...NOTHING, isSearching: true, isLoading: true });
    await vi.waitFor(() => expect(held.current().isSearching).toBe(false));
    expect(lines(heard)).toEqual(["done: ", "loading: ", "done: Task 1, Task 2"]);
    expect(sent).toEqual(['{"q":"task"}']);
    expect(outcomes("search")).toEqual(["ok"]);
    // Changed and changed back within the pause: nothing to ask.
    held.type("task 1");
    held.type("task");
    await tick(150);
    expect(sent).toHaveLength(1);
  });

  it("cancels the searches that typing replaced, and shows the last results until the next ones", async () => {
    const { app, board, onSearch, outcomes, addTasks } = await startOffice(e2e);
    await addTasks("Task 1", "Task 2");
    const { held, heard, find, titles } = holdFound(lives.as(app, board.ada));
    await find("task");
    const gate = deferred();
    onSearch(async () => await gate.promise);
    for (const [at, text] of ["task 1", "task 2"].entries()) {
      held.type(text);
      await vi.waitFor(() => expect(outcomes("search")).toHaveLength(1 + at));
      await tick(30);
    }
    expect(titles()).toEqual(["Task 1", "Task 2"]);
    expect(held.current()).toMatchObject({ isSearching: true, isLoading: false });
    gate.resolve();
    await vi.waitFor(() => expect(titles()).toEqual(["Task 2"]));
    expect(outcomes("search")).toEqual(["ok", "CANCELLED", "ok"]);
    // An emptied field shows nothing at once.
    held.type("");
    expect(held.current()).toEqual(NOTHING);
    await tick(20);
    expect(lines(heard)).toEqual([
      "loading: ",
      "done: Task 1, Task 2",
      "searching: Task 1, Task 2",
      "done: Task 2",
      "done: ",
    ]);
  });

  it("follows the scope that somebody holds, also from later on, without asking again", async () => {
    const { app, board, write, outcomes, addTasks } = await startOffice(e2e);
    const [first = "", second = ""] = await addTasks("Task 1", "Task 2");
    const live = lives.as(app, board.cy);
    const { find, titles } = holdFound(live, { scope: board.p1 });
    await find("task");
    const rename = async (id: string, title: string) =>
      await write(async (db) => await db.task.update({ where: { id }, data: { title } }));
    await rename(first, "Unseen");
    await tick(50);
    expect(titles()).toEqual(["Task 1", "Task 2"]);
    // The board loads one task at a time: these two are no items of it but for the search.
    const target = { contract: officeContract, collection: "board", scope: board.p1 } as const;
    const scope = core.holdCollection(live, target, () => undefined);
    await vi.waitFor(() => expect(scope.current().totalCount).toBe(3));
    await rename(second, "Renamed");
    await vi.waitFor(() => expect(titles()).toContain("Renamed"));
    await write(async (db) => await db.task.delete({ where: { id: second } }));
    await vi.waitFor(() => expect(titles()).toHaveLength(1));
    expect(outcomes("search")).toEqual(["ok"]);
  });

  it("shows at once what a mutation will change in a result", async () => {
    const { app, board, gate } = await startOffice(e2e);
    const live = lives.as(app, board.ada);
    const titles: string[] = [];
    const target = { contract: taskContract, method: "search", debounceMs: 0 } as const;
    const held = core.holdSearch(live, target, ({ items }) => {
      titles.push(items.map(({ title }) => title).join());
    });
    held.type("t1");
    await vi.waitFor(() => expect(titles).toContain("T1"));
    const open = gate.hold();
    const rename = core.mutationOf(live, { contract: taskContract, method: "rename" });
    const refused = rename.mutateAsync({ id: board.t1, title: "conflict" });
    expect(held.current().items[0]?.title).toBe("conflict");
    open();
    await expect(refused).rejects.toMatchObject({ code: "CONFLICT" });
    await vi.waitFor(() => expect(held.current().items[0]?.title).toBe("T1"));
  });

  it("shows another user nothing of the last one's, and searches again as them", async () => {
    const { app, board, onSearch, outcomes } = await startOffice(e2e);
    const live = lives.as(app, board.ada);
    const { held, heard, find, titles } = holdFound(live);
    await find("t1");
    expect(titles()).toEqual(["T1"]);
    const before = heard.length;
    const gate = deferred();
    onSearch(async () => await gate.promise);
    live.connection.setAuth({ principal: as(board.ed) });
    // From the moment the credentials change, and while a search of theirs is on its way.
    expect(held.current()).toMatchObject({ items: [], isLoading: true });
    await vi.waitFor(() => expect(live.connection.getState().hello).not.toBeNull());
    held.type("t2");
    await tick(50);
    expect(held.current()).toMatchObject({ items: [], isLoading: true });
    gate.resolve();
    await vi.waitFor(() => expect(titles()).toEqual(["T2"]));
    expect(lines(heard.slice(before)).filter((line) => line.includes("T1"))).toEqual([]);
    expect(outcomes("search").at(-1)).toBe("ok");
  });

  it("sends what was typed without a connection once there is one, and asks again after a lost one", async () => {
    const { app, board, addTasks } = await startOffice(e2e);
    const live = lives.as(app, board.ada);
    const { held, find, titles } = holdFound(live);
    await find("t1");
    await drop(app, live.connection);
    await addTasks("T1 again");
    expect(titles()).toEqual(["T1"]);
    await bringBack(live.connection);
    await vi.waitFor(() => expect(titles()).toEqual(["T1", "T1 again"]));
    const unopened = lives.unopened(app, board.ada);
    const later = holdFound(unopened);
    later.held.type("again");
    await tick(20);
    expect(later.held.current()).toMatchObject({ isSearching: true, isLoading: true });
    unopened.connection.open();
    await vi.waitFor(() => expect(later.titles()).toEqual(["T1 again"]));
    expect(held.current().error).toBeNull();
  });

  it("shows why a search failed, with no results beside it, and the next one's again", async () => {
    const { app, board, onSearch } = await startOffice(e2e);
    const { held, find, titles } = holdFound(lives.as(app, board.ada));
    await find("t1");
    onSearch(() => {
      throw new QuickdrawError("CONFLICT", "Not now");
    });
    await find("t1 ?");
    expect(held.current()).toMatchObject({ ...NOTHING, error: { code: "CONFLICT" } });
    onSearch(async () => undefined);
    await find("t1");
    expect(held.current().error).toBeNull();
    expect(titles()).toEqual(["T1"]);
  });

  it("reads again what another holding has already", async () => {
    const { app, board, outcomes, addTasks } = await startOffice(e2e);
    const live = lives.as(app, board.ada);
    const first = holdFound(live);
    await first.find("t1");
    await addTasks("T1 again");
    await tick(260);
    const second = holdFound(live);
    second.held.type("t1");
    await vi.waitFor(() => expect(second.titles()).toEqual(["T1", "T1 again"]));
    expect(outcomes("search")).toHaveLength(2);
  });

  it("is let go of in the middle of a pause or a search: the server hears it, and the listener nothing", async () => {
    const { app, board, onSearch, outcomes } = await startOffice(e2e);
    const live = lives.as(app, board.ada);
    const pausing = holdFound(live, { debounceMs: 30 });
    pausing.held.type("t1");
    pausing.held.release();
    await tick(60);
    expect(outcomes("search")).toEqual([]);
    const reached = deferred();
    onSearch(async () => {
      reached.resolve();
      await deferred().promise;
    });
    const { held, heard } = holdFound(live);
    held.type("t1");
    await reached.promise;
    const before = heard.length;
    held.release();
    held.release();
    await vi.waitFor(() => expect(outcomes("search")).toEqual(["CANCELLED"]));
    held.type("t2");
    await tick(30);
    expect(heard).toHaveLength(before);
    expect(outcomes("search")).toHaveLength(1);
  });

  it("refuses a method that is no search", async () => {
    const { app, board } = await startOffice(e2e);
    const live = lives.as(app, board.ada);
    const hold = (method: string) =>
      core.holdSearch(
        live,
        { contract: officeContract, method: method as "search" },
        () => undefined,
      );
    expect(() => hold("nope")).toThrow("holdSearch: officeService declares no method nope");
    expect(() => hold("adminList")).toThrow(
      "holdSearch: officeService.adminList is no method of the search kit",
    );
  });
});
