// Inputs that save, end to end and without React (RFC 0003 section 11.4), in the `client-core` project, and once more with what
// a page has of the contracts (`client-core-page`). What becomes of a letter in every order is `src/client/edits.test.ts`'s;
// this is about what only a real server, a real line and somebody else can do to it: no word that somebody was done with is
// lost, sent twice where that does harm, or sent as somebody else.
//
// Each page writes down all that it shows, each time that it hears of something: what somebody sees for a moment is in there.

import { describe, expect, it, vi } from "vitest";
import type { EntityOf } from "../../src/index";
import * as core from "../../src/client/core";
import { as, e2eApp, tick } from "../fixtures/app";
import { taskContract, thingContract } from "../fixtures/forPages";
import { thingService } from "../fixtures/things";
import { bringBack, drop, holdHellos, liveStores, loseNextAnswer, type App } from "./live";

const e2e = e2eApp();
const lives = liveStores();

type Options = Partial<core.QuickdrawConnectionOptions>;
type Task = EntityOf<typeof taskContract>;
type Thing = EntityOf<typeof thingContract>;

/** `all` without what is the same as the one before it. */
const steps = <T>(all: readonly T[]): T[] =>
  all.filter((one, at) => at === 0 || one !== all[at - 1]);

/** Waits until `edits` says `stands`. It gives up before the test does, so a failure says what it was. */
async function untilIs(
  edits: { current(): { readonly is: core.Stands } },
  stands: core.Stands,
): Promise<void> {
  await vi.waitFor(() => {
    expect(edits.current().is).toBe(stands);
  }, 4000);
}

/** T1 as the server has it. */
async function stored(id = e2e.board().t1) {
  return await e2e.prisma().task.findUnique({ where: { id } });
}

/** `userId`'s page with the title of T1 in a field, as its heading and on its card in the list. */
async function titlePage(app: App, userId: string, live = lives.as(app, userId)) {
  const { p1, t1 } = e2e.board();
  const edits = core.editsOf(live, { contract: taskContract, method: "rename" });
  const seen: { field: string; heading?: string; card?: string; is: core.Stands }[] = [];
  let me: Task | undefined;
  let card: string | undefined;
  const its = () => edits.current().of(me);
  const title = (): core.TextInput => its().text("title");
  const draw = (): void => {
    const heading = me?.title;
    seen.push({
      field: title().value,
      is: edits.current().is,
      ...(heading !== undefined && { heading }),
      ...(card !== undefined && { card }),
    });
  };
  const row = core.holdEntity(live, { contract: taskContract, id: t1 }, ({ data }) => {
    me = data;
    draw();
  });
  const list = { contract: taskContract, collection: "board", scope: p1 } as const;
  const board = core.holdCollection(live, list, ({ byId }) => {
    card = byId.get(t1)?.title;
    draw();
  });
  const leave = edits.subscribe(draw);
  await vi.waitFor(() => {
    expect(seen.at(-1)).toMatchObject({ field: "T1", heading: "T1", card: "T1" });
  });
  return {
    live,
    edits,
    its,
    title,
    /** What the page showed, one column of it, without what stayed the same. */
    saw: <K extends keyof (typeof seen)[number]>(column: K) =>
      steps(seen.map((shown) => shown[column])),
    now: () => seen.at(-1),
    enter(text: string): void {
      title().onType?.(text);
      title().onEnter?.();
    },
    is: (stands: core.Stands) => untilIs(edits, stands),
    leave: (): void => {
      leave();
      row.release();
      board.release();
    },
    comeBack: (): (() => void) => edits.subscribe(draw),
  };
}

/** `userId`'s page with T1 as a thing: all of its fields, and `edits` for them. */
async function thingPage<T>(live: core.LiveStore, edits: core.LiveEdits<T>, id = e2e.board().t1) {
  let me: Thing | undefined;
  const seen: Thing[] = [];
  core.holdEntity(live, { contract: thingContract, id }, ({ data }) => {
    me = data;
    seen.push(...(data === undefined ? [] : [data]));
  });
  const leave = edits.subscribe(() => undefined);
  await vi.waitFor(() => {
    expect(me?.id).toBe(id);
  });
  return {
    its: () => edits.current().of(me as Parameters<core.Edits<T>["of"]>[0]),
    row: () => me,
    /** What one field of the row was, step by step. */
    saw: <K extends keyof Thing>(field: K) => steps(seen.map((row) => row[field])),
    leave,
    is: (stands: core.Stands) => untilIs(edits, stands),
  };
}

/** The app with things, and Bo's live store. */
async function startThings(
  options: Options = {},
  rateLimit?: { windowMs: number; maxRequests: number },
) {
  const started = await e2e.start({
    services: [thingService],
    ...(rateLimit !== undefined && { rateLimit }),
  });
  const calls = (method: string): number =>
    started.records.filter((record) => record.method === method).length;
  return { ...started, calls, live: lives.as(started.app, e2e.board().bo, options) };
}

describe("a title that saves itself", () => {
  it("is there at once, everywhere, and nobody ever sees the old one again", async () => {
    const { app, gate } = await e2e.start();
    const page = await titlePage(app, e2e.board().bo);
    const release = gate.hold();
    page.title().onType?.("Renamed");
    expect(page.now()).toEqual({ field: "Renamed", heading: "T1", card: "T1", is: null });
    page.title().onEnter?.();
    await vi.waitFor(() => {
      expect(page.now()).toEqual({
        field: "Renamed",
        heading: "Renamed",
        card: "Renamed",
        is: "saving",
      });
    });
    // The server still holds it at the gate
    expect((await stored())?.title).toBe("T1");
    release();
    await page.is("saved");
    await app.frames.waitFor({ event: "qd:c", userId: e2e.board().bo });
    await tick(50);
    expect((await stored())?.title).toBe("Renamed");
    expect(page.saw("field").filter((text) => text !== "")).toEqual(["T1", "Renamed"]);
    for (const column of ["heading", "card"] as const) {
      expect(page.saw(column).filter((text) => text !== undefined)).toEqual(["T1", "Renamed"]);
    }
    expect(page.saw("is")).toEqual([null, "saving", "saved"]);
  });

  it("goes back in the list when it's refused, and stays in the field with the server's words", async () => {
    const { app, calls } = await startThings();
    const page = await titlePage(app, e2e.board().bo);
    page.enter("conflict");
    await vi.waitFor(() => {
      expect(page.title().wrong).toBe("That title is taken");
    });
    await vi.waitFor(() => {
      expect(page.now()).toEqual({ field: "conflict", heading: "T1", card: "T1", is: null });
    });
    expect(page.saw("card").filter((text) => text !== undefined)).toEqual(["T1", "conflict", "T1"]);
    // Whoever leaves it so asks for nothing, and the next letter takes the words away
    page.title().onLeave?.();
    page.title().onType?.("conflicts");
    expect(page.title().wrong).toBeUndefined();
    page.title().onEnter?.();
    await page.is("saved");
    expect((await stored())?.title).toBe("conflicts");
    expect(calls("rename")).toBe(2);
  });

  it("doesn't change under somebody's hands when somebody else saves another one, and the last one wins", async () => {
    const { app } = await e2e.start();
    const { ada, bo } = e2e.board();
    const [mine, theirs] = [await titlePage(app, bo), await titlePage(app, ada)];
    mine.title().onType?.("Mine");
    theirs.enter("Theirs");
    await vi.waitFor(() => {
      expect(mine.now()).toMatchObject({ field: "Mine", heading: "Theirs", card: "Theirs" });
    });
    // Escape shows theirs
    mine.title().onEscape?.();
    expect(mine.title().value).toBe("Theirs");
    mine.enter("Mine");
    await vi.waitFor(() => {
      expect(theirs.now()).toMatchObject({ field: "Mine", heading: "Mine", card: "Mine" });
    });
    expect((await stored())?.title).toBe("Mine");
    expect(mine.saw("field").filter((text) => text !== "")).toEqual([
      "T1",
      "Mine",
      "Theirs",
      "Mine",
    ]);
  });

  it("keeps the words about a row that somebody deletes meanwhile, until the page goes", async () => {
    const { app } = await e2e.start();
    const { ada, bo, t1 } = e2e.board();
    const live = lives.as(app, bo);
    const row = { id: t1, title: "T1" };
    const edits = core.editsOf(live, { contract: taskContract, method: "rename" });
    const leave = edits.subscribe(() => undefined);
    const title = () => edits.current().of(row).text("title");
    title().onType?.("Too late");
    await app.as(as(ada)).taskService.remove({ id: t1 });
    title().onEnter?.();
    await vi.waitFor(() => {
      expect(title().wrong).toBeDefined();
    });
    expect([title().value, edits.current().is]).toEqual(["Too late", null]);
    leave();
    expect([title().value, title().wrong]).toEqual(["T1", undefined]);
  });
});

describe("what changes quickly", () => {
  it("makes a few calls and not sixty, and the server ends with what one sees", async () => {
    const { live, calls } = await startThings();
    const edits = core.editsOf(live, { contract: thingContract, method: "update" });
    const page = await thingPage(live, edits);
    for (let step = 1; step <= 60; step += 1) {
      page
        .its()
        .choice("ordinal")
        .onChoose?.(step % 8);
      expect(page.its().choice("ordinal").value).toBe(step % 8);
      await tick(8);
    }
    expect(edits.current().is).toBe("saving");
    await page.is("saved");
    expect((await stored())?.ordinal).toBe(60 % 8);
    // Two, on a machine that isn't held up in between
    expect(calls("update")).toBeLessThan(6);
  });

  it("isn't lost when the page goes right after it", async () => {
    const { live } = await startThings();
    const edits = core.editsOf(live, { contract: thingContract, method: "update" });
    const page = await thingPage(live, edits);
    page.its().toggle("pinned").onToggle?.(true);
    page.its().toggle("pinned").onToggle?.(false);
    page.its().toggle("pinned").onToggle?.(true);
    page.its().choice("ordinal").onChoose?.(3);
    page.its().choice("ordinal").onChoose?.(4);
    page.its().long("notes", null).onType?.("Two pegs are missing");
    page.leave();
    await vi.waitFor(async () => {
      expect(await stored()).toMatchObject({
        pinned: true,
        ordinal: 4,
        notes: "Two pegs are missing",
      });
    });
  });
});

describe("without a line", () => {
  it("what somebody entered waits, and goes when it's back, without the letters after it", async () => {
    const { app, records } = await e2e.start();
    const page = await titlePage(app, e2e.board().bo);
    await drop(app, page.live.connection);
    page.enter("Entered");
    page.title().onType?.("Entered, and typed on");
    expect(page.now()).toMatchObject({
      field: "Entered, and typed on",
      heading: "T1",
      card: "T1",
      is: "waiting",
    });
    await tick(50);
    await bringBack(page.live.connection);
    await vi.waitFor(async () => {
      expect((await stored())?.title).toBe("Entered");
    });
    expect(page.title().value).toBe("Entered, and typed on");
    page.title().onLeave?.();
    await page.is("saved");
    expect((await stored())?.title).toBe("Entered, and typed on");
    expect(records.filter(({ method }) => method === "rename")).toHaveLength(2);
  });

  it("the last page may go, and it's sent all the same when the line is back", async () => {
    const { app } = await e2e.start();
    const page = await titlePage(app, e2e.board().bo);
    await drop(app, page.live.connection);
    page.title().onType?.("Typed, and never entered");
    page.leave();
    await tick(50);
    await bringBack(page.live.connection);
    await vi.waitFor(async () => {
      expect((await stored())?.title).toBe("Typed, and never entered");
    });
  });

  it("what the server had, though its answer got lost, is sent once more", async () => {
    const { app, records } = await e2e.start();
    const page = await titlePage(app, e2e.board().bo);
    loseNextAnswer(app, "rename");
    page.enter("Renamed");
    await vi.waitFor(async () => {
      expect((await stored())?.title).toBe("Renamed");
    });
    // The page has the new title from the server by now, and doesn't know that this was the answer
    expect(page.edits.current().is).toBe("saving");
    await drop(app, page.live.connection);
    await page.is("waiting");
    await bringBack(page.live.connection);
    await page.is("saved");
    expect((await stored())?.title).toBe("Renamed");
    expect(records.filter(({ method }) => method === "rename")).toHaveLength(2);
    expect(page.title().wrong).toBeUndefined();
  });

  it("the old title that somebody typed back is sent, when the server was done with the new one only after the line broke", async () => {
    const { app, gate } = await e2e.start();
    const page = await titlePage(app, e2e.board().bo);
    const release = gate.hold();
    page.enter("Renamed");
    await drop(app, page.live.connection);
    release();
    await vi.waitFor(async () => {
      expect((await stored())?.title).toBe("Renamed");
    });
    // Nobody told the page: for all that it knows, there would be nothing to save
    expect(page.now()).toMatchObject({ heading: "T1", card: "T1", is: "waiting" });
    page.enter("T1");
    await bringBack(page.live.connection);
    await page.is("saved");
    expect((await stored())?.title).toBe("T1");
  });

  it("a switch that waits longer for its hello than a call may stays as it was pressed, and goes then", async () => {
    // As long as the answer may take, too, once the call goes
    const { app, live, calls } = await startThings({ timeoutMs: 1000 });
    const edits = core.editsOf(live, { contract: thingContract, method: "update" });
    const page = await thingPage(live, edits);
    const letIn = holdHellos(live.connection.socket);
    await drop(app, live.connection);
    live.connection.socket.io.reconnection(true);
    live.connection.socket.connect();
    await vi.waitFor(() => {
      expect(live.connection.getState().status).toBe("connected");
    });
    // The socket is there, and nobody knows yet whom it speaks for: the call waits for that, and no longer than it may
    page.its().toggle("pinned").onToggle?.(true);
    expect(edits.current().is).toBe("saving");
    await page.is("waiting");
    const { on, wrong } = page.its().toggle("pinned");
    expect([on, wrong, calls("update")]).toEqual([true, undefined, 0]);
    letIn();
    await page.is("saved");
    expect((await stored())?.pinned).toBe(true);
    expect(calls("update")).toBe(1);
  });

  it("goes on after the break that a server asks for, and nobody reads a word of it", async () => {
    const { live, calls } = await startThings({}, { windowMs: 400, maxRequests: 3 });
    let rests = 0;
    live.connection.subscribe(() => {
      rests += live.connection.backoffRemaining("mutation") > 0 ? 1 : 0;
    });
    const edits = core.editsOf(live, { contract: thingContract, method: "update" });
    const page = await thingPage(live, edits);
    const words: unknown[] = [];
    edits.subscribe((now) => {
      const its = now.of(page.row());
      words.push(its.text("title").wrong, its.toggle("pinned").wrong, its.wrong);
    });
    page.its().text("title").onType?.("Tent");
    page.its().choice("ordinal").onChoose?.(5);
    page.its().toggle("pinned").onToggle?.(true);
    page.its().choice("status").onChoose?.("doing");
    page.its().long("notes", null).onType?.("Two pegs are missing");
    page.its().save?.();
    expect(edits.current().is).toBe("saving");
    await page.is("saved");
    expect(rests).toBeGreaterThan(0);
    expect(await stored()).toMatchObject({
      title: "Tent",
      ordinal: 5,
      pinned: true,
      status: "doing",
      notes: "Two pegs are missing",
    });
    expect(words.filter((word) => word !== undefined)).toEqual([]);
    // What the limiter turned away never reached the method, and each came once
    expect(calls("update")).toBe(5);
    expect(page.saw("pinned")).toEqual([false, true]);
  });

  it("nothing is left running when the connection closes before the answer", async () => {
    const { app, gate } = await e2e.start();
    const page = await titlePage(app, e2e.board().bo);
    const release = gate.hold();
    page.enter("Closing");
    page.enter("Closing time");
    page.live.connection.close();
    await page.is("waiting");
    release();
    await tick(400);
    expect(page.title()).toMatchObject({ value: "Closing time", wrong: undefined });
    page.leave();
    expect(page.edits.current().is).toBe("waiting");
  });
});

/** A page that has T1 by itself, as a list has that was loaded once: it's there whoever is, and before anybody is. */
function keptPage(live: core.LiveStore) {
  const edits = core.editsOf(live, { contract: taskContract, method: "rename" });
  const row = { id: e2e.board().t1, title: "T1" };
  const its = () => edits.current().of(row);
  const title = (): core.TextInput => its().text("title");
  const leave = edits.subscribe(() => undefined);
  return {
    title,
    leave,
    is: (stands: core.Stands) => untilIs(edits, stands),
    /** What stands there and what's wrong with it, how it stands with the row and with all of them. */
    shown: () => [title().value, title().wrong, its().is, edits.current().is],
  };
}

/** Waits until the server has said hello to `userId`. */
async function isHere(live: core.LiveStore, userId: string): Promise<void> {
  await vi.waitFor(() => {
    const { status, hello } = live.connection.getState();
    expect([status, hello?.userId]).toEqual(["connected", userId]);
  });
}

describe("who somebody is", () => {
  it("nobody sends or sees what somebody else has typed on the same connection", async () => {
    const { app, records } = await e2e.start();
    const { ada, bo } = e2e.board();
    const page = await titlePage(app, bo);
    await drop(app, page.live.connection);
    page.enter("Bo's");
    page.live.connection.socket.io.reconnection(true);
    page.live.connection.setAuth({ principal: as(ada) });
    await vi.waitFor(() => {
      expect(page.live.connection.getState().hello?.userId).toBe(ada);
      expect(page.now()).toMatchObject({ field: "T1", is: null });
    });
    // Nor does it come out when Bo is back
    page.live.connection.setAuth({ principal: as(bo) });
    await vi.waitFor(() => {
      expect(page.live.connection.getState().hello?.userId).toBe(bo);
    });
    await tick(100);
    expect(page.edits.current().is).toBeNull();
    expect((await stored())?.title).toBe("T1");
    expect(records.filter(({ method }) => method === "rename")).toEqual([]);
  });

  it("what waits for a quiet moment doesn't go as the next one who signs in", async () => {
    const { app } = await e2e.start();
    const { ada, bo } = e2e.board();
    const page = await titlePage(app, bo);
    page.enter("First");
    await page.is("saved");
    page.enter("Second");
    // Its 300 ms aren't over, and Ada may rename T1 as well
    page.live.connection.setAuth({ principal: as(ada) });
    await vi.waitFor(() => {
      expect(page.live.connection.getState().hello?.userId).toBe(ada);
    });
    await tick(400);
    expect((await stored())?.title).toBe("First");
    expect(page.now()).toMatchObject({ field: "First", is: null });
  });

  it("the same one with a new token goes on", async () => {
    const { app } = await e2e.start();
    const { bo } = e2e.board();
    const page = await titlePage(app, bo);
    await drop(app, page.live.connection);
    page.enter("Bo's");
    page.live.connection.socket.io.reconnection(true);
    page.live.connection.setAuth({ principal: as(bo), refreshed: true });
    // It may be somebody else's token
    expect([page.title().value, page.edits.current().is]).toEqual(["T1", null]);
    await page.is("saved");
    expect((await stored())?.title).toBe("Bo's");
  });

  it("the same one has what they typed before the new token, and what they typed since", async () => {
    const { live, calls } = await startThings();
    const { bo, t1 } = e2e.board();
    const edits = core.editsOf(live, { contract: thingContract, method: "update" });
    const its = () => edits.current().of({ id: t1, title: "T1", notes: "", pinned: false });
    edits.subscribe(() => undefined);
    await isHere(live, bo);
    its().text("title").onType?.("Tent");
    its().long("notes", null).onType?.("Two pegs");
    const letIn = holdHellos(live.connection.socket);
    live.connection.setAuth({ principal: as(bo), refreshed: true });
    its().long("notes", null).onType?.("Two pegs are missing");
    its().toggle("pinned").onToggle?.(true);
    expect([its().text("title").value, its().is]).toEqual(["T1", "waiting"]);
    letIn();
    await isHere(live, bo);
    expect(its().text("title").value).toBe("Tent");
    await vi.waitFor(async () => {
      expect(await stored()).toMatchObject({ notes: "Two pegs are missing", pinned: true });
    });
    expect((await stored())?.title).toBe("T1");
    its().text("title").onEnter?.();
    await untilIs(edits, "saved");
    expect((await stored())?.title).toBe("Tent");
    // The older note never went by itself
    expect(calls("update")).toBe(3);
  });

  it("the next one keeps what they type before the server's hello, and sees nothing of the last one's", async () => {
    const { app } = await e2e.start();
    const { ada, bo } = e2e.board();
    const live = lives.as(app, bo);
    const page = keptPage(live);
    await isHere(live, bo);
    page.title().onType?.("Bo's");
    const letIn = holdHellos(live.connection.socket);
    live.connection.setAuth({ principal: as(ada) });
    expect(page.shown()).toEqual(["T1", undefined, null, null]);
    page.title().onType?.("Ada's");
    expect(page.title().value).toBe("Ada's");
    letIn();
    await isHere(live, ada);
    expect(page.title().value).toBe("Ada's");
    page.title().onEnter?.();
    await page.is("saved");
    expect((await stored())?.title).toBe("Ada's");
  });

  it.each<[string, string, string | undefined, core.Stands, core.Stands]>([
    ["typed", "Bo's", undefined, null, null],
    ["refused", "conflict", "That title is taken", null, null],
    ["saved", "T1", undefined, "saved", "saved"],
  ])(
    "nobody sees what was %s once somebody has signed out and the connection is closed, but they find it again",
    async (_what, ...shown) => {
      const [value, , is] = shown;
      const { app } = await e2e.start();
      const { ada, bo } = e2e.board();
      const live = lives.as(app, bo);
      const page = keptPage(live);
      await isHere(live, bo);
      page.title().onType?.(is === "saved" ? "Bo's" : value);
      if (value !== "Bo's") {
        page.title().onEnter?.();
      }
      await vi.waitFor(() => {
        expect(page.shown()).toEqual(shown);
      });
      const signIn = async (userId: string): Promise<void> => {
        live.connection.setAuth({ principal: as(userId) });
        live.connection.open();
        await isHere(live, userId);
      };
      live.connection.setAuth(null);
      live.connection.close();
      expect(page.shown()).toEqual(["T1", undefined, null, null]);
      await signIn(bo);
      expect(page.shown()).toEqual(shown);
      live.connection.close();
      // Closed first and then signed out makes no difference
      live.connection.setAuth(null);
      expect(page.shown()).toEqual(["T1", undefined, null, null]);
      await signIn(ada);
      expect(page.shown()).toEqual(["T1", undefined, null, null]);
    },
  );

  it("what was typed before any hello is nobody's once the credentials are others", async () => {
    const { app, records } = await e2e.start();
    const { ada, bo } = e2e.board();
    const live = lives.unopened(app, bo);
    const page = keptPage(live);
    page.title().onType?.("Whose?");
    page.title().onEnter?.();
    expect(page.shown()).toEqual(["Whose?", undefined, "waiting", "waiting"]);
    live.connection.setAuth({ principal: as(ada) });
    expect(page.shown()).toEqual(["T1", undefined, null, null]);
    live.connection.open();
    await isHere(live, ada);
    await tick(100);
    expect(page.shown()).toEqual(["T1", undefined, null, null]);
    expect(records.filter(({ method }) => method === "rename")).toEqual([]);
  });

  it.each([true, false])(
    "what somebody types after the server has ended their session goes only as the same one: %s",
    async (isSame) => {
      const { app, records } = await e2e.start();
      const { ada, bo } = e2e.board();
      // As a cookie would, the same credentials may name somebody else at the next connect
      const auth = { principal: as(bo) };
      const live = lives.as(app, bo, { auth });
      const page = keptPage(live);
      await isHere(live, bo);
      app.server.access.disconnectUser(bo);
      await vi.waitFor(() => {
        expect(live.connection.getState().hello).toBeNull();
      });
      page.title().onType?.("Bo's");
      page.title().onEnter?.();
      auth.principal = as(isSame ? bo : ada);
      live.connection.open();
      await isHere(live, isSame ? bo : ada);
      await tick(200);
      expect((await stored())?.title).toBe(isSame ? "Bo's" : "T1");
      expect(records.filter(({ method }) => method === "rename")).toHaveLength(isSame ? 1 : 0);
      expect(page.shown()).toEqual([
        "T1",
        undefined,
        ...(isSame ? ["saved", "saved"] : [null, null]),
      ]);
    },
  );

  it.each<[string, boolean]>([
    ["the same one", true],
    ["somebody else", false],
  ])(
    "what somebody types waits through an ended session and a look at who is here, for %s",
    async (_who, isSame) => {
      const view = new EventTarget();
      vi.stubGlobal("window", view);
      try {
        const { app, records } = await e2e.start();
        const { ada, bo } = e2e.board();
        // Whomever the cookie names at the next connect
        const auth: { principal?: ReturnType<typeof as> } = { principal: as(bo) };
        const live = lives.as(app, bo, { auth });
        const here = core.whoIsHere(live.connection, { onOtherUser: () => undefined });
        const stop = here.subscribe(() => undefined);
        const page = keptPage(live);
        await isHere(live, bo);
        page.title().onType?.("Bo");
        app.server.access.disconnectUser(bo);
        await vi.waitFor(() => {
          expect(here.current().is).toBe("signed out");
        });
        expect(page.shown()).toEqual(["Bo", undefined, null, null]);
        page.title().onType?.("Bo's");
        // They come back to the page, and haven't signed in yet
        delete auth.principal;
        view.dispatchEvent(new Event("focus"));
        await vi.waitFor(() => {
          expect(live.connection.getState()).toMatchObject({
            status: "connected",
            hello: { userId: null },
          });
        });
        page.title().onEnter?.();
        await tick(400);
        expect(page.shown()).toEqual(["Bo's", undefined, "waiting", "waiting"]);
        expect(records.filter(({ method }) => method === "rename")).toEqual([]);
        auth.principal = as(isSame ? bo : ada);
        view.dispatchEvent(new Event("focus"));
        await isHere(live, isSame ? bo : ada);
        if (isSame) {
          await page.is("saved");
        } else {
          expect(page.shown()).toEqual(["T1", undefined, null, null]);
          await tick(400);
        }
        expect((await stored())?.title).toBe(isSame ? "Bo's" : "T1");
        expect(records.filter(({ method }) => method === "rename")).toHaveLength(isSame ? 1 : 0);
        stop();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("a form that its page has left when the session ended is gone once somebody else was here", async () => {
    const { app } = await e2e.start();
    const { ada, bo } = e2e.board();
    // Whomever the cookie names at the next connect
    const auth = { principal: as(bo) };
    const live = lives.as(app, bo, { auth });
    const edits = core.editsOf(live, {
      contract: taskContract,
      method: "rename",
      saves: "together",
    });
    const title = () => edits.current().of({ id: e2e.board().t1, title: "T1" }).text("title");
    const leave = edits.subscribe(() => undefined);
    await isHere(live, bo);
    title().onType?.("Bo's draft");
    app.server.access.disconnectUser(bo);
    await vi.waitFor(() => {
      expect(live.connection.getState().hello).toBeNull();
    });
    leave();
    for (const next of [ada, bo]) {
      auth.principal = as(next);
      live.connection.close();
      live.connection.open();
      await isHere(live, next);
    }
    expect(title().value).toBe("T1");
  });

  it("a new token after the session has ended brings back what was typed, and a sign-out leaves nothing", async () => {
    const { app } = await e2e.start();
    const { bo } = e2e.board();
    const live = lives.as(app, bo);
    const page = keptPage(live);
    await isHere(live, bo);
    page.title().onType?.("Bo's");
    app.server.access.disconnectUser(bo);
    await vi.waitFor(() => {
      expect(live.connection.getState().hello).toBeNull();
    });
    live.connection.setAuth({ principal: as(bo), refreshed: true });
    expect(page.title().value).toBe("T1");
    await isHere(live, bo);
    expect(page.title().value).toBe("Bo's");
    live.connection.setAuth(null);
    await vi.waitFor(() => {
      expect(live.connection.getState().hello?.userId).toBeNull();
    });
    expect(page.shown()).toEqual(["T1", undefined, null, null]);
    live.connection.setAuth({ principal: as(bo) });
    await isHere(live, bo);
    expect(page.shown()).toEqual(["T1", undefined, null, null]);
  });

  it("a token that is replaced before its hello takes along what was typed under it, and nothing older", async () => {
    const { app } = await e2e.start();
    const { ada, bo } = e2e.board();
    const live = lives.as(app, bo);
    const page = keptPage(live);
    await isHere(live, bo);
    page.title().onType?.("Bo's");
    live.connection.setAuth({ principal: as(ada) });
    page.title().onType?.("Ada's");
    live.connection.setAuth({ principal: as(bo), refreshed: true });
    expect(page.shown()).toEqual(["T1", undefined, null, null]);
    await isHere(live, bo);
    expect(page.title().value).toBe("Bo's");
  });
});

describe("an app that keeps the inputs of its first drawing", () => {
  it("saves with them the first title again, that somebody typed over a newer one", async () => {
    const { app, records } = await e2e.start();
    const page = await titlePage(app, e2e.board().bo);
    const first = page.its();
    page.enter("Renamed");
    await page.is("saved");
    // The page has that from the server by now, and nothing of it is kept any more
    await tick(400);
    expect(page.now()).toMatchObject({ field: "Renamed", heading: "Renamed", card: "Renamed" });
    page.title().onType?.("T1");
    first.save?.();
    await vi.waitFor(async () => {
      expect((await stored())?.title).toBe("T1");
    });
    expect(records.filter(({ method }) => method === "rename")).toHaveLength(2);
  });

  it("the same when the newer one was somebody else's", async () => {
    const { app } = await e2e.start();
    const page = await titlePage(app, e2e.board().bo);
    const first = page.its();
    const theirs = await titlePage(app, e2e.board().ada);
    theirs.enter("Ada's");
    await vi.waitFor(() => {
      expect(page.now()).toMatchObject({ heading: "Ada's", card: "Ada's" });
    });
    page.title().onType?.("T1");
    first.save?.();
    await vi.waitFor(async () => {
      expect((await stored())?.title).toBe("T1");
    });
    await vi.waitFor(() => {
      expect(theirs.now()).toMatchObject({ field: "T1", heading: "T1", card: "T1" });
    });
  });
});

describe("a page that goes", () => {
  it("sends what is typed, and finds what the server said to it when it comes back", async () => {
    const { app } = await e2e.start();
    const page = await titlePage(app, e2e.board().bo);
    page.title().onType?.("conflict");
    page.leave();
    await vi.waitFor(() => {
      expect(page.title()).toMatchObject({ value: "conflict", wrong: "That title is taken" });
    });
    const leave = page.comeBack();
    page.title().onType?.("No conflict");
    leave();
    await vi.waitFor(async () => {
      expect((await stored())?.title).toBe("No conflict");
    });
  });
});

describe("what a server says", () => {
  it.each(["beside id", "in data"])(
    "stands at its field, in the words of the schema and of the handler, with the changes %s",
    async (where) => {
      const { live, calls } = await startThings();
      const edits =
        where === "in data"
          ? core.editsOf(live, { contract: thingContract, method: "edit", key: "data" })
          : core.editsOf(live, { contract: thingContract, method: "update" });
      const page = await thingPage(
        live,
        edits as core.LiveEdits<{ title: string; ordinal: number }>,
      );
      const says = async (field: "title" | "ordinal", text: string, words: string) => {
        const input = () => (field === "title" ? page.its().text(field) : page.its().number(field));
        input().onType?.(text);
        input().onEnter?.();
        await vi.waitFor(() => {
          expect(input().wrong).toBe(words);
        });
        expect(input().value).toBe(text);
      };
      await says("title", " ", "Give it a name");
      await says("title", "taken", "That title is taken");
      await says("ordinal", "12", "Nine at most");
      // Each at its own field
      expect(page.its().text("title").wrong).toBe("That title is taken");
      expect(page.its().wrong).toBeUndefined();
      expect(calls(where === "in data" ? "edit" : "update")).toBe(3);
      expect(await stored()).toMatchObject({ title: "T1", ordinal: 0 });
    },
  );

  it("goes back at once when it's a no that is no error, and not after ten seconds", async () => {
    const { live } = await startThings();
    const edits = core.editsOf(live, {
      contract: thingContract,
      method: "claim",
      refused: (answer) => ("error" in answer ? "Somebody has it already" : undefined),
    });
    const page = await thingPage(live, edits);
    const title = () => page.its().text("title");
    title().onType?.("taken");
    title().onEnter?.();
    await vi.waitFor(() => {
      expect(title().wrong).toBe("Somebody has it already");
    });
    expect(page.saw("title")).toEqual(["T1", "taken", "T1"]);
    // The row was told of it first, so a page that hears of the words has the old title already
    expect([page.row()?.title, title().value]).toEqual(["T1", "taken"]);
    title().onType?.("Free");
    title().onEnter?.();
    await page.is("saved");
    expect((await stored())?.title).toBe("Free");
  });
});

describe("a form with a button", () => {
  it("saves all of it as one call, and shows each sentence at its field", async () => {
    const { live, calls } = await startThings();
    const saved: string[] = [];
    const edits = core.editsOf(live, {
      contract: thingContract,
      method: "edit",
      key: "data",
      saves: "together",
      onSaved: ({ title }) => saved.push(title),
    });
    const page = await thingPage(live, edits);
    page.its().text("title").onType?.("");
    page.its().number("ordinal").onType?.("12");
    page.its().toggle("pinned").onToggle?.(true);
    expect([edits.current().is, calls("edit")]).toEqual([null, 0]);
    page.its().save?.();
    await vi.waitFor(() => {
      expect(page.its().text("title").wrong).toBe("Give it a name");
    });
    expect(page.its().number("ordinal").wrong).toBe("Nine at most");
    // All of it is as somebody left it, the switch as well
    expect(page.its().toggle("pinned")).toMatchObject({ on: true, wrong: undefined });
    page.its().text("title").onType?.("Tent");
    page.its().number("ordinal").onType?.("7");
    page.its().save?.();
    await page.is("saved");
    expect(await stored()).toMatchObject({ title: "Tent", ordinal: 7, pinned: true });
    expect([saved, calls("edit")]).toEqual([["Tent"], 2]);
  });

  it("makes something new once, though the answer got lost and somebody pressed twice", async () => {
    const { app, live, calls } = await startThings();
    const edits = core.editsOf(live, {
      contract: thingContract,
      method: "create",
      saves: "new",
      why: ({ code }) => (code === "CONFLICT" ? "It's there already" : "Nobody knows. Try again"),
    });
    const { p1, t1 } = e2e.board();
    await thingPage(live, edits, t1);
    const blank = { id: core.newId(), projectId: p1, title: "", ordinal: 2 };
    const its = () => edits.current().of(blank);
    its().text("title").onType?.("Stove");
    loseNextAnswer(app, "create");
    its().save?.();
    await vi.waitFor(async () => {
      expect(await stored(blank.id)).toMatchObject({ title: "Stove", ordinal: 2 });
    });
    await drop(app, live.connection);
    await vi.waitFor(() => {
      expect(its().wrong).toBe("Nobody knows. Try again");
    });
    await bringBack(live.connection);
    await tick(100);
    // Nothing goes by itself. Whoever presses again sends it with the same id
    expect([calls("create"), its().text("title").value]).toEqual([1, "Stove"]);
    its().save?.();
    await vi.waitFor(() => {
      expect(its().wrong).toBe("It's there already");
    });
    expect(await e2e.prisma().task.count({ where: { title: "Stove" } })).toBe(1);
  });
});

describe("a list", () => {
  it("saves the same field of two rows at once, each its own", async () => {
    const { app } = await e2e.start();
    const { bo, p1, t1 } = e2e.board();
    const other = await app.as(as(bo)).taskService.create({ projectId: p1, title: "T3" });
    const live = lives.as(app, bo);
    const edits = core.editsOf(live, { contract: taskContract, method: "rename" });
    edits.subscribe(() => undefined);
    const list = { contract: taskContract, collection: "board", scope: p1 } as const;
    const board = core.holdCollection(live, list, () => undefined);
    await vi.waitFor(() => {
      expect(board.current().items).toHaveLength(2);
    });
    for (const card of board.current().items) {
      const title = () => edits.current().of(card).text("title");
      title().onType?.(`${card.title} again`);
      title().onEnter?.();
    }
    expect(
      board
        .current()
        .items.map(({ title }) => title)
        .sort(),
    ).toEqual(["T1 again", "T3 again"]);
    await vi.waitFor(() => {
      expect(edits.current().is).toBe("saved");
    });
    expect([(await stored(t1))?.title, (await stored(other.id))?.title]).toEqual([
      "T1 again",
      "T3 again",
    ]);
  });
});
