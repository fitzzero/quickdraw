// A mutation without React end to end (RFC 0003 section 11.4), in the
// `client-core` project: React and TanStack Query are refused in this
// process (scripts/refuse-react.mjs). What `mutationOf` sends shows at once
// in what the same live store holds, and becomes of it what becomes of it
// in the hooks: the cases are `test/e2e/mutation.test.tsx`'s, but the one
// about a render, against the same app (`test/fixtures/app.ts`).
//
// Each board writes down every snapshot its listener gets, in words, and the
// tests look at all of them: from the moment somebody sends a message, it
// is never missing, and never there twice.

import { describe, expect, it, vi } from "vitest";
import * as core from "../../src/client/core";
import type { CollectionEntry } from "../../src/client/live/collectionLoads";
// What a live store keeps, which ./client/core does not export.
import { liveCacheOf, liveOverlaysOf } from "../../src/client/live/liveStore";
import { as, e2eApp, tick } from "../fixtures/app";
import { taskContract, thingContract } from "../fixtures/forPages";
import { thingService } from "../fixtures/things";
import {
  breakLines,
  bringBack,
  drop,
  holdHellos,
  liveStores,
  loseNextAnswer,
  type App,
} from "./live";

const e2e = e2eApp();
const lives = liveStores();

type Card = core.CollectionSnapshot<{ readonly id: string; readonly title: string }, unknown>;

/** A snapshot in words: each card and how it stands, then each refused one with its error's code. */
function wordsOf({ items, pending, checking, refused }: Card): string[] {
  const stands = (id: string): string => {
    if (checking.has(id)) {
      return "checking";
    }
    return pending.has(id) ? "sending" : "card";
  };
  return [
    ...items.map((item) => `${stands(item.id)} ${item.title}`),
    ...refused.map(({ item, error }) => `failed ${item.title} ${error.code}`),
  ];
}

/** `seen` without a snapshot that reads as the one before it (only the count of its cards changed, say). */
function steps(seen: readonly string[][]): string[][] {
  return seen.filter((words, at) => at === 0 || words.join() !== seen[at - 1]?.join());
}

/** Holds the board of project `scope` in `live`; `seen` is every snapshot its listener gets. */
function boardOf(live: core.LiveStore, scope: string) {
  const seen: string[][] = [];
  const board = core.holdCollection(
    live,
    { contract: taskContract, collection: "board", scope },
    (snapshot) => {
      seen.push(wordsOf(snapshot));
    },
  );
  /** Waits until the last snapshot told reads `words`. */
  const shows = async (words: string[]): Promise<void> => {
    await vi.waitFor(() => {
      expect(seen.at(-1)).toEqual(words);
    }, 5000);
  };
  return { board, seen, shows };
}

/** A new card as its creator sees it at once; without an `id`, as a server that makes the ids needs it. */
const newCard = (input: {
  readonly id?: string | undefined;
  readonly projectId: string;
  readonly title: string;
  readonly ordinal?: number | undefined;
}) => ({
  ...(input.id === undefined ? {} : { id: input.id }),
  projectId: input.projectId,
  title: input.title,
  status: "open",
  ordinal: input.ordinal ?? 0,
  assigneeId: null,
});

/** The create of `live` whose card shows at once, and stays when it is refused. */
const createOn = (live: core.LiveStore) =>
  core.mutationOf(live, {
    contract: taskContract,
    method: "create",
    optimistic: (input, cache) => {
      cache.addItem("board", input.projectId, newCard(input), { onRefused: "keep" });
    },
  });

/** `userId`'s live store with P1's board loaded in it; `seen` starts at the loaded board. */
async function loadedAs(
  app: App,
  userId: string,
  options: Partial<core.QuickdrawConnectionOptions> = {},
) {
  const { p1 } = e2e.board();
  const live = lives.as(app, userId, options);
  const held = boardOf(live, p1);
  await held.shows(["card T1"]);
  held.seen.splice(0, held.seen.length - 1);
  return { live, p1, create: createOn(live), ...held };
}

/** The rows of P1 titled `title`: what the server wrote. */
async function written(title: string) {
  return await e2e.prisma().task.findMany({ where: { projectId: e2e.board().p1, title } });
}

/** Lets di, who may only read P1, create there. */
async function letDiCreate(): Promise<void> {
  const { p1, di } = e2e.board();
  await e2e.prisma().project.update({
    where: { id: p1 },
    data: { acl: [{ userId: di, level: "Moderate" }] },
  });
}

describe("a change without React", () => {
  it("shows before the server answers on the row and in its list, then settles to the server's data", async () => {
    const { app, gate } = await e2e.start();
    const { t1, ada, bo } = e2e.board();
    const { live, seen, shows } = await loadedAs(app, bo);
    const titles: (string | undefined)[] = [];
    const row = core.holdEntity(live, { contract: taskContract, id: t1 }, ({ data }) => {
      titles.push(data?.title);
    });
    await vi.waitFor(() => {
      expect(row.current().data?.title).toBe("T1");
    });
    // The input has `id` and the output is the entity: shown at once without an update of its own.
    const rename = core.mutationOf(live, { contract: taskContract, method: "rename" });
    const release = gate.hold();
    const renamed = rename.mutateAsync({ id: t1, title: "Renamed" });
    expect(row.current().data?.title).toBe("Renamed");
    await shows(["card Renamed"]);
    // Nothing is written yet: the server holds the call at the gate.
    expect(await written("Renamed")).toEqual([]);
    release();
    expect((await renamed).title).toBe("Renamed");
    await app.frames.waitFor({ event: "qd:c", userId: bo });
    expect(await written("Renamed")).toHaveLength(1);
    // The server's data has caught up, so the edit no longer covers it.
    await app.as(as(ada)).taskService.rename({ id: t1, title: "By Ada" });
    await shows(["card By Ada"]);
    await vi.waitFor(() => {
      expect(titles.at(-1)).toBe("By Ada");
    });
    // Told of each title once: the server's own copy of the edit showed nothing new.
    expect(titles).toEqual([undefined, "T1", "Renamed", "By Ada"]);
    expect(seen).toEqual([["card T1"], ["card Renamed"], ["card By Ada"]]);
  });

  it("shows also in rows and lists held long before the first mutation was made, and never an older title", async () => {
    const { app, gate } = await e2e.start();
    const { p1, t1, ada, bo } = e2e.board();
    const live = lives.as(app, bo);
    const { seen, shows } = boardOf(live, p1);
    const titles: (string | undefined)[] = [];
    const row = core.holdEntity(live, { contract: taskContract, id: t1 }, ({ data }) => {
      titles.push(data?.title);
    });
    await shows(["card T1"]);
    // Others change it, and this store has no mutation yet: it only remembers the revisions.
    for (const title of ["By Ada", "By Ada again"]) {
      await app.as(as(ada)).taskService.rename({ id: t1, title });
      await shows([`card ${title}`]);
      await vi.waitFor(() => {
        expect(row.current().data?.title).toBe(title);
      });
    }
    const rename = core.mutationOf(live, { contract: taskContract, method: "rename" });
    app.frames.clear();
    const release = gate.hold();
    const renamed = rename.mutateAsync({ id: t1, title: "By Bo" });
    expect(row.current().data?.title).toBe("By Bo");
    await shows(["card By Bo"]);
    release();
    await renamed;
    await app.frames.waitFor({ event: "qd:c", userId: bo });
    // The server's data has it now, so the next change of somebody else shows.
    await app.as(as(ada)).taskService.rename({ id: t1, title: "By Ada last" });
    await shows(["card By Ada last"]);
    await vi.waitFor(() => {
      expect(titles.at(-1)).toBe("By Ada last");
    });
    const all = ["T1", "By Ada", "By Ada again", "By Bo", "By Ada last"];
    expect(titles).toEqual([undefined, ...all]);
    expect(steps(seen)).toEqual([[], ...all.map((title) => [`card ${title}`])]);
  });

  it("goes back when the server refuses it", async () => {
    const { app } = await e2e.start();
    const { t1, bo } = e2e.board();
    const { live, seen, shows } = await loadedAs(app, bo);
    const row = core.holdEntity(live, { contract: taskContract, id: t1 }, () => undefined);
    await vi.waitFor(() => {
      expect(row.current().data?.title).toBe("T1");
    });
    const rename = core.mutationOf(live, { contract: taskContract, method: "rename" });
    const refused = rename.mutateAsync({ id: t1, title: "conflict" });
    expect(row.current().data?.title).toBe("conflict");
    await expect(refused).rejects.toMatchObject({ code: "CONFLICT" });
    expect(row.current().data?.title).toBe("T1");
    await shows(["card T1"]);
    expect(seen).toEqual([["card T1"], ["card conflict"], ["card T1"]]);
    expect(await written("conflict")).toEqual([]);
  });

  it("goes back at once when the answer is a no, and a yes stays", async () => {
    const { app } = await e2e.start({ services: [thingService] });
    const { t1, bo } = e2e.board();
    const live = lives.as(app, bo);
    const titles: (string | undefined)[] = [];
    const row = core.holdEntity(live, { contract: thingContract, id: t1 }, ({ data }) => {
      titles.push(data?.title);
    });
    await vi.waitFor(() => {
      expect(row.current().data?.title).toBe("T1");
    });
    const claim = core.mutationOf(live, {
      contract: thingContract,
      method: "claim",
      optimistic: ({ id, title }, cache) => {
        cache.patchEntity(id, { title });
      },
      isRefused: (answer) => "error" in answer,
    });
    const claimed = claim.mutateAsync({ id: t1, title: "taken" });
    expect(row.current().data?.title).toBe("taken");
    // For whoever called, that is an answer like any other.
    expect(await claimed).toEqual({ error: "taken" });
    expect(row.current().data?.title).toBe("T1");
    expect(await claim.mutateAsync({ id: t1, title: "Free" })).toMatchObject({ title: "Free" });
    expect(row.current().data?.title).toBe("Free");
    await tick(50);
    expect(titles).toEqual([undefined, "T1", "taken", "T1", "Free"]);
  });

  it("shows nothing at once with optimistic: false", async () => {
    const { app } = await e2e.start();
    const { t1, bo } = e2e.board();
    const { live, board, shows } = await loadedAs(app, bo);
    const rename = core.mutationOf(live, {
      contract: taskContract,
      method: "rename",
      optimistic: false,
    });
    const renamed = rename.mutateAsync({ id: t1, title: "Later" });
    expect(board.current().items.map((card) => card.title)).toEqual(["T1"]);
    await renamed;
    await shows(["card Later"]);
  });
});

describe("a delete without React", () => {
  it.each([
    ["is gone at once, and stays gone", "bo", undefined],
    ["is back when the server refuses it", "di", "FORBIDDEN"],
  ] as const)("%s", async (_what, who, refusal) => {
    const { app } = await e2e.start();
    const { t1, [who]: userId } = e2e.board();
    const { live, board, seen, shows } = await loadedAs(app, userId);
    const row = core.holdEntity(live, { contract: taskContract, id: t1 }, () => undefined);
    await vi.waitFor(() => {
      expect(row.current().data?.title).toBe("T1");
    });
    const remove = core.mutationOf(live, {
      contract: taskContract,
      method: "remove",
      optimistic: ({ id }, cache) => {
        cache.removeEntity(id);
      },
    });
    const removed = remove.mutateAsync({ id: t1 });
    expect(board.current().items).toEqual([]);
    expect(row.current()).toMatchObject({ data: undefined, isRemoved: true });
    if (refusal === undefined) {
      expect(await removed).toBeNull();
      await app.frames.waitFor({ event: "qd:c", userId });
      await vi.waitFor(() => {
        expect(board.current().totalCount).toBe(0);
      });
    } else {
      await expect(removed).rejects.toMatchObject({ code: refusal });
      await shows(["card T1"]);
    }
    expect(row.current().isRemoved).toBe(refusal === undefined);
    expect(await written("T1")).toHaveLength(refusal === undefined ? 0 : 1);
    expect(steps(seen)).toEqual(
      refusal === undefined ? [["card T1"], []] : [["card T1"], [], ["card T1"]],
    );
  });
});

describe("a create without React", () => {
  it.each([
    ["last, with the id its sender made", "made-1", 99],
    ["first, with the id the server made", undefined, -1],
  ])("shows its card at once, %s, then the server's card in its place", async (_how, id, at) => {
    const { app, gate } = await e2e.start();
    const { ada, bo } = e2e.board();
    const { p1, create, board, seen, shows } = await loadedAs(app, bo);
    const placed = (card: string): string[] => (at < 0 ? [card, "card T1"] : ["card T1", card]);
    const release = gate.hold();
    create.mutate({
      ...(id === undefined ? {} : { id }),
      projectId: p1,
      title: "Added",
      ordinal: at,
    });
    // At once: nothing was awaited.
    expect(wordsOf(board.current())).toEqual(placed("sending Added"));
    await shows(placed("sending Added"));
    expect(await written("Added")).toEqual([]);

    release();
    await shows(placed("card Added"));
    await vi.waitFor(() => {
      // The scope's own copy arrived.
      expect(board.current().totalCount).toBe(2);
    });
    // From the moment it was sent, every snapshot had it once, in its place.
    expect(steps(seen)).toEqual([["card T1"], placed("sending Added"), placed("card Added")]);
    const [row] = await written("Added");
    expect(await written("Added")).toHaveLength(1);
    expect(board.current().byId.has(row?.id ?? "")).toBe(true);
    if (id !== undefined) {
      expect(row?.id).toBe(id);
    }
    // The card shown now is the server's: its frames keep it current.
    await app.as(as(ada)).taskService.rename({ id: row?.id ?? "", title: "Renamed" });
    await shows(placed("card Renamed"));
  });

  it("takes its card away when the server refuses it", async () => {
    const { app } = await e2e.start();
    const { live, p1, seen, shows } = await loadedAs(app, e2e.board().bo);
    const create = core.mutationOf(live, {
      contract: taskContract,
      method: "create",
      optimistic: (input, cache) => {
        cache.addItem("board", input.projectId, newCard(input));
      },
    });
    const refused = create.mutateAsync({ projectId: p1, title: "conflict", ordinal: 99 });
    await expect(refused).rejects.toMatchObject({ code: "CONFLICT" });
    await shows(["card T1"]);
    expect(seen).toEqual([["card T1"], ["card T1", "sending conflict"], ["card T1"]]);
  });

  it("shows its card when the list loads, when it was sent before that", async () => {
    const { app, gate } = await e2e.start();
    const { p1, bo } = e2e.board();
    const release = gate.hold();
    const live = lives.as(app, bo);
    const { board, seen, shows } = boardOf(live, p1);
    // Not even the server's hello is there yet.
    expect(live.connection.getState().hello).toBeNull();
    createOn(live).mutate({ id: "made-1", projectId: p1, title: "Early", ordinal: 99 });
    expect(board.current()).toMatchObject({ items: [], isLoading: true });
    await shows(["card T1", "sending Early"]);
    release();
    await shows(["card T1", "card Early"]);
    expect(steps(seen)).toEqual([[], ["card T1", "sending Early"], ["card T1", "card Early"]]);
    expect(await written("Early")).toHaveLength(1);
  });
});

describe("a refused create without React, kept", () => {
  it("leaves the list with its error, until it is dismissed or sent again", async () => {
    const { app } = await e2e.start();
    // Di reads P1 through its access list, and may not create there.
    const { p1, create, board, seen, shows } = await loadedAs(app, e2e.board().di);
    create.mutate({ projectId: p1, title: "First", ordinal: 98 });
    await shows(["card T1", "failed First FORBIDDEN"]);
    const [first] = board.current().refused;
    create.mutate({ projectId: p1, title: "Second", ordinal: 99 });
    await shows(["card T1", "failed First FORBIDDEN", "failed Second FORBIDDEN"]);
    // The same object as long as it is refused, whatever happens beside it.
    expect(board.current().refused[0]).toBe(first);
    board.current().refused[1]?.dismiss();
    await shows(["card T1", "failed First FORBIDDEN"]);

    await letDiCreate();
    await board.current().refused[0]?.retry();
    await shows(["card T1", "card First"]);
    expect(steps(seen)).toEqual([
      ["card T1"],
      ["card T1", "sending First"],
      ["card T1", "failed First FORBIDDEN"],
      ["card T1", "sending Second", "failed First FORBIDDEN"],
      ["card T1", "failed First FORBIDDEN", "failed Second FORBIDDEN"],
      ["card T1", "failed First FORBIDDEN"],
      ["card T1", "sending First"],
      ["card T1", "card First"],
    ]);
    expect(await written("First")).toHaveLength(1);
    expect(await written("Second")).toEqual([]);
  });

  it("waits for its sender while nobody holds the list, also when it is refused meanwhile", async () => {
    const { app } = await e2e.start();
    const { live, p1, create, board } = await loadedAs(app, e2e.board().di);
    const refused = create.mutateAsync({ projectId: p1, title: "First", ordinal: 99 });
    // Let go while the call is on its way: the store forgets the list a tick later.
    board.release();
    await expect(refused).rejects.toMatchObject({ code: "FORBIDDEN" });
    await vi.waitFor(() => {
      const key = core.collectionKey("taskService", "board", p1);
      expect(liveCacheOf(live).get(key)).toBeUndefined();
    });

    const again = boardOf(live, p1);
    await again.shows(["card T1", "failed First FORBIDDEN"]);
    await letDiCreate();
    await again.board.current().refused[0]?.retry();
    await again.shows(["card T1", "card First"]);
    expect(await written("First")).toHaveLength(1);
  });

  it("is sent once by two retry() at once, which no id its sender made tells apart", async () => {
    const { app } = await e2e.start();
    const { p1, create, board, seen, shows } = await loadedAs(app, e2e.board().di);
    create.mutate({ projectId: p1, title: "First", ordinal: 99 });
    await shows(["card T1", "failed First FORBIDDEN"]);
    await letDiCreate();
    const [first] = board.current().refused;
    await Promise.all([first?.retry(), first?.retry()]);
    await shows(["card T1", "card First"]);
    await vi.waitFor(() => {
      expect(board.current().totalCount).toBe(2);
    });
    expect(await written("First")).toHaveLength(1);
    expect(steps(seen).slice(3)).toEqual([
      ["card T1", "sending First"],
      ["card T1", "card First"],
    ]);
  });

  it("is sent once more by a retry() still in hand when its last one was refused too", async () => {
    const { app } = await e2e.start();
    const { p1, create, board, shows } = await loadedAs(app, e2e.board().di);
    create.mutate({ id: "made-1", projectId: p1, title: "First", ordinal: 99 });
    await shows(["card T1", "failed First FORBIDDEN"]);
    const [first] = board.current().refused;
    await first?.retry();
    // Refused again: shown as another item, with the new error.
    await shows(["card T1", "failed First FORBIDDEN"]);
    expect(board.current().refused[0]).not.toBe(first);
    await letDiCreate();
    await first?.retry();
    await shows(["card T1", "card First"]);
    expect(await written("First")).toHaveLength(1);
  });

  it("is refused again, CANCELLED, when its retry() starts while its sender's new credentials await their hello", async () => {
    const { app } = await e2e.start();
    const { di } = e2e.board();
    const { live, p1, create, board, seen, shows } = await loadedAs(app, di);
    create.mutate({ projectId: p1, title: "First", ordinal: 99 });
    await shows(["card T1", "failed First FORBIDDEN"]);
    const [first] = board.current().refused;
    // Di's token is refreshed, and the retry starts before the new credentials' hello is let in.
    const letIn = holdHellos(live.connection.socket);
    live.connection.setAuth({ principal: as(di), refreshed: true });
    await first?.retry();
    expect(live.connection.getState().hello).toBeNull();
    // Whose board this is nobody knows yet: it shows nothing of what was sent.
    expect(wordsOf(board.current())).toEqual([]);
    letIn();
    // The hello names di again: the card is back, refused with what stopped it, never sent.
    await shows(["card T1", "failed First CANCELLED"]);
    expect(await written("First")).toEqual([]);
    await letDiCreate();
    await board.current().refused[0]?.retry();
    await shows(["card T1", "card First"]);
    expect(steps(seen).slice(2)).toEqual([
      ["card T1", "failed First FORBIDDEN"],
      [],
      ["card T1", "failed First CANCELLED"],
      ["card T1", "sending First"],
      ["card T1", "card First"],
    ]);
    expect(await written("First")).toHaveLength(1);
  });
});

describe("the next person who signs in", () => {
  it("sees nothing of a refused create, and its retry(), still in hand, is never sent as them", async () => {
    const { app } = await e2e.start();
    const { di, bo } = e2e.board();
    const { live, p1, create, board, seen, shows } = await loadedAs(app, di);
    create.mutate({ projectId: p1, title: "First", ordinal: 99 });
    await shows(["card T1", "failed First FORBIDDEN"]);
    const [first] = board.current().refused;
    // Bo may create in P1: di's card sent again as bo would be bo's write.
    live.connection.setAuth({ principal: as(bo) });
    expect(wordsOf(board.current())).toEqual([]);
    await vi.waitFor(() => {
      expect(live.connection.getState().hello?.userId).toBe(bo);
    });
    await first?.retry();
    await shows(["card T1"]);
    await tick(50);
    expect(await written("First")).toEqual([]);
    // From the switch on, no snapshot had it.
    expect(steps(seen).slice(3)).toEqual([[], ["card T1"]]);
  });

  it("sees nothing of a retry() that was on its way when their hello came", async () => {
    const { app } = await e2e.start();
    const { di, bo } = e2e.board();
    const { live, p1, create, board, seen, shows } = await loadedAs(app, di);
    create.mutate({ projectId: p1, title: "First", ordinal: 99 });
    await shows(["card T1", "failed First FORBIDDEN"]);
    // The line is down, so the retry waits for the next hello, as di's.
    await drop(app, live.connection);
    const retried = board.current().refused[0]?.retry();
    await shows(["card T1", "sending First"]);
    live.connection.socket.io.reconnection(true);
    live.connection.setAuth({ principal: as(bo) });
    await retried;
    await vi.waitFor(() => {
      expect(live.connection.getState().hello?.userId).toBe(bo);
    });
    await shows(["card T1"]);
    await tick(50);
    expect(await written("First")).toEqual([]);
    expect(steps(seen).slice(4)).toEqual([[], ["card T1"]]);
  });
});

describe("a create without React whose line breaks before the answer", () => {
  /** Bo's board, with a create of `title` that waits at the server's gate. */
  async function sendingAtGate(title: string) {
    const started = await e2e.start();
    const loaded = await loadedAs(started.app, e2e.board().bo);
    const release = started.gate.hold();
    loaded.create.mutate({ id: `made-${title}`, projectId: loaded.p1, title, ordinal: 99 });
    await loaded.shows(["card T1", `sending ${title}`]);
    return { ...started, ...loaded, release };
  }

  it("is checking until the next load finds it: the server's one card", async () => {
    const { app, live, seen, shows, release } = await sendingAtGate("First");
    await drop(app, live.connection);
    // Whether the server made it nobody knows: still there, and not offered for a retry.
    await shows(["card T1", "checking First"]);
    // The server goes on, and writes the row while the line is down.
    release();
    await vi.waitFor(async () => {
      expect(await written("First")).toHaveLength(1);
    });
    await bringBack(live.connection);
    await shows(["card T1", "card First"]);
    expect(steps(seen)).toEqual([
      ["card T1"],
      ["card T1", "sending First"],
      ["card T1", "checking First"],
      ["card T1", "card First"],
    ]);
    expect(await written("First")).toHaveLength(1);
  });

  it("is refused by a load that answers without it, and a retry() with its id writes nothing twice", async () => {
    const { app, board, seen, shows, release } = await sendingAtGate("conflict");
    // The client reconnects by itself.
    breakLines(app);
    await shows(["card T1", "failed conflict INTERNAL"]);
    expect(core.isUnknownOutcome(board.current().refused[0]?.error)).toBe(true);
    // The held handler refuses it (its title is taken): nothing was written.
    release();
    await board.current().refused[0]?.retry();
    await shows(["card T1", "failed conflict CONFLICT"]);
    expect(steps(seen)).toEqual([
      ["card T1"],
      ["card T1", "sending conflict"],
      ["card T1", "checking conflict"],
      ["card T1", "failed conflict INTERNAL"],
      ["card T1", "sending conflict"],
      ["card T1", "failed conflict CONFLICT"],
    ]);
    expect(await written("conflict")).toEqual([]);
  });

  it("is the server's one card, and nothing to retry, when its first call wrote it during the retry()", async () => {
    const { app, gate, board, seen, shows, release } = await sendingAtGate("First");
    breakLines(app);
    await shows(["card T1", "failed First INTERNAL"]);
    // The first call still waits at its gate; the second one waits at the next.
    const releaseRetry = gate.hold();
    const retried = board.current().refused[0]?.retry();
    await shows(["card T1", "sending First"]);
    await tick(50);
    release();
    // The first call's row is in the list, while the second call is on its way.
    await vi.waitFor(() => {
      expect(board.current().totalCount).toBe(2);
    });
    // The second one finds that row: CONFLICT.
    releaseRetry();
    await retried;
    await shows(["card T1", "card First"]);
    expect(steps(seen).slice(3)).toEqual([
      ["card T1", "failed First INTERNAL"],
      ["card T1", "sending First"],
      ["card T1", "card First"],
    ]);
    expect(await written("First")).toHaveLength(1);
  });

  it("is a card again, once a load brings nothing new, when only its answer was lost (finding F11.1)", async () => {
    const { app } = await e2e.start();
    const { live, p1, create, seen, shows } = await loadedAs(app, e2e.board().bo);
    loseNextAnswer(app, "create");
    const key = core.collectionKey("taskService", "board", p1);
    const entry = () => liveCacheOf(live).get(key) as CollectionEntry | undefined;
    create.mutate({ id: "made-First", projectId: p1, title: "First", ordinal: 99 });
    // Its frame arrived: the scope holds the server's row, and the call is still in flight.
    await vi.waitFor(() => {
      expect(entry()?.state?.byId.has("made-First")).toBe(true);
    });
    await shows(["card T1", "sending First"]);
    await drop(app, live.connection);
    await shows(["card T1", "checking First"]);
    await bringBack(live.connection);
    // Ended in the store, so ended on the board, though the scope's state did not change.
    await shows(["card T1", "card First"]);
    expect(liveOverlaysOf(live).view("taskService").added("board", p1)).toEqual([]);
    expect(steps(seen)).toEqual([
      ["card T1"],
      ["card T1", "sending First"],
      ["card T1", "checking First"],
      ["card T1", "card First"],
    ]);
    expect(await written("First")).toHaveLength(1);
  });

  it.each([
    ["confirms a stored row", true, "First"],
    ["refuses an unstored row", false, "conflict"],
  ] as const)(
    "retries a transiently refused outcome-check load after a TIMEOUT mutation and %s",
    async (_label, persisted, title) => {
      const { app } = await e2e.start();
      const { p1, create, board, shows } = await loadedAs(app, e2e.board().bo);
      let timedOutOnce = false;
      let refusedCheckOnce = false;
      let dropFrames = false;
      const interceptPacket = (packet: unknown[], next: () => void): void => {
        const ack = packet[2];
        const call = packet[1] as { readonly m?: unknown } | undefined;
        if (
          !timedOutOnce &&
          packet[0] === "qd:call" &&
          call?.m === "create" &&
          typeof ack === "function"
        ) {
          timedOutOnce = true;
          if (persisted) {
            dropFrames = true;
            void app
              .as(as(e2e.board().bo))
              .taskService.create({
                id: `made-${title}`,
                projectId: p1,
                title,
                ordinal: 99,
              })
              .then(() => {
                (ack as (reply: unknown) => void)({
                  ok: false,
                  e: { code: "TIMEOUT", message: "No answer" },
                });
              });
          } else {
            (ack as (reply: unknown) => void)({
              ok: false,
              e: { code: "TIMEOUT", message: "No answer" },
            });
          }
          return;
        }
        if (
          timedOutOnce &&
          !refusedCheckOnce &&
          packet[0] === "qd:col:sub" &&
          typeof ack === "function"
        ) {
          refusedCheckOnce = true;
          dropFrames = false;
          (ack as (reply: unknown) => void)({
            ok: false,
            e: { code: "INTERNAL", message: "Database recovering" },
          });
          return;
        }
        next();
      };
      const wrapSocket = (socket: {
        emit: (event: string, ...args: unknown[]) => boolean;
        use: (fn: (packet: unknown[], next: () => void) => void) => void;
      }): void => {
        const emit = socket.emit.bind(socket);
        socket.emit = (event, ...args) =>
          dropFrames && event === "qd:c" ? false : emit(event, ...args);
        socket.use(interceptPacket);
      };
      for (const socket of app.server.io.sockets.sockets.values()) {
        wrapSocket(socket as unknown as Parameters<typeof wrapSocket>[0]);
      }

      create.mutate({ id: `made-${title}`, projectId: p1, title, ordinal: 99 });
      await shows(["card T1", `checking ${title}`]);
      await vi.waitFor(() => {
        expect(refusedCheckOnce).toBe(true);
      });
      if (persisted) {
        await shows(["card T1", `card ${title}`]);
        expect(board.current().refused).toEqual([]);
      } else {
        await shows(["card T1", `failed ${title} TIMEOUT`]);
        expect(board.current().refused).toHaveLength(1);
      }
      board.release();
    },
    10_000,
  );
});

describe("a create without React while the line is down", () => {
  it("shows at once, goes out when the line is back, and is there once", async () => {
    const { app } = await e2e.start();
    const { live, p1, create, seen, shows } = await loadedAs(app, e2e.board().bo);
    await drop(app, live.connection);
    create.mutate({ id: "made-1", projectId: p1, title: "Down", ordinal: 99 });
    await shows(["card T1", "sending Down"]);
    await bringBack(live.connection);
    await shows(["card T1", "card Down"]);
    expect(steps(seen)).toEqual([
      ["card T1"],
      ["card T1", "sending Down"],
      ["card T1", "card Down"],
    ]);
    expect(await written("Down")).toHaveLength(1);
  });

  it("is refused when that takes longer than a call may, and its retry() goes out later", async () => {
    const { app } = await e2e.start();
    const { live, p1, create, board, seen, shows } = await loadedAs(app, e2e.board().bo, {
      // For the retry too, whose answer has to come in time on a busy machine.
      timeoutMs: 1000,
    });
    await drop(app, live.connection);
    create.mutate({ id: "made-1", projectId: p1, title: "Late", ordinal: 99 });
    await shows(["card T1", "failed Late INTERNAL"]);
    // It was never sent, so nothing is unknown about it.
    expect(core.isUnknownOutcome(board.current().refused[0]?.error)).toBe(false);
    await bringBack(live.connection);
    expect(await written("Late")).toEqual([]);
    await board.current().refused[0]?.retry();
    await shows(["card T1", "card Late"]);
    expect(steps(seen)).toEqual([
      ["card T1"],
      ["card T1", "sending Late"],
      ["card T1", "failed Late INTERNAL"],
      ["card T1", "sending Late"],
      ["card T1", "card Late"],
    ]);
    expect(await written("Late")).toHaveLength(1);
  });
});

describe("who hears of what is sent", () => {
  it("the list it is sent to, and no other list or row, though they have work of their own on its way", async () => {
    const { app, gate } = await e2e.start();
    const { p3, t1, ada } = e2e.board();
    const { live, p1, create, shows } = await loadedAs(app, ada);
    const other = boardOf(live, p3);
    let rowCalls = 0;
    core.holdEntity(live, { contract: taskContract, id: t1 }, () => {
      rowCalls += 1;
    });
    const release = gate.hold();
    // P3's board has a card on its way, and T1 an edit.
    create.mutate({ id: "made-3", projectId: p3, title: "Third", ordinal: 1 });
    core
      .mutationOf(live, { contract: taskContract, method: "rename" })
      .mutate({ id: t1, title: "Edited" });
    await other.shows(["sending Third"]);
    await shows(["card Edited"]);
    await vi.waitFor(() => {
      expect(rowCalls).toBeGreaterThan(0);
    });
    await tick(50);
    const before = [other.seen.length, rowCalls];

    create.mutate({ id: "made-1", projectId: p1, title: "First", ordinal: 99 });
    await shows(["card Edited", "sending First"]);
    await tick(20);
    expect([other.seen.length, rowCalls]).toEqual(before);
    // Nor of its end, with their own work done too: P3's list hears that its card was sent.
    release();
    await shows(["card Edited", "card First"]);
    await other.shows(["card Third"]);
    await tick(50);
    expect(steps(other.seen)).toEqual([[], ["sending Third"], ["card Third"]]);
    expect(rowCalls).toBe(before[1]);
  });
});

describe("mutationOf", () => {
  it("is quiet about a refusal, and reports what the update itself throws, sending nothing", async () => {
    const { app, records } = await e2e.start();
    const { t1, di } = e2e.board();
    const { live, p1, seen } = await loadedAs(app, di);
    const reported: unknown[] = [];
    const microtask = vi.spyOn(globalThis, "queueMicrotask").mockImplementation((task) => {
      void Promise.resolve()
        .then(task)
        .catch((error: unknown) => {
          reported.push(error);
        });
    });
    try {
      core
        .mutationOf(live, { contract: taskContract, method: "rename" })
        .mutate({ id: t1, title: "x" });
      await vi.waitFor(() => {
        expect(records.at(-1)).toMatchObject({ method: "rename", outcome: "FORBIDDEN" });
      });
      await tick(20);
      expect(reported).toEqual([]);

      const mistaken = core.mutationOf(live, {
        contract: taskContract,
        method: "create",
        optimistic: (input, cache) => {
          cache.addItem("board", input.projectId, newCard(input));
          throw new TypeError("a mistake of the app's own");
        },
      });
      mistaken.mutate({ projectId: p1, title: "Mistaken" });
      await vi.waitFor(() => {
        expect(reported).toEqual([new TypeError("a mistake of the app's own")]);
      });
      await expect(mistaken.mutateAsync({ projectId: p1, title: "Mistaken" })).rejects.toThrow(
        "a mistake of the app's own",
      );
    } finally {
      microtask.mockRestore();
    }
    await tick(50);
    expect(records.filter((record) => record.method === "create")).toEqual([]);
    // What the update showed before its mistake is taken back.
    expect(seen.at(-1)).toEqual(["card T1"]);
  });

  it("throws for a query, and for a method the contract does not declare", async () => {
    const { app } = await e2e.start();
    const live = lives.as(app, e2e.board().bo);
    expect(() => core.mutationOf(live, { contract: taskContract, method: "get" as never })).toThrow(
      new TypeError("mutationOf: taskService.get is a query"),
    );
    for (const method of ["nope", "toString"]) {
      expect(() =>
        core.mutationOf(live, { contract: taskContract, method: method as never }),
      ).toThrow(new TypeError(`mutationOf: taskService declares no method ${method}`));
    }
  });
});
