/* eslint-disable */
// The reviewer's single facts for pull request #209, on real servers against PGlite, with the
// real client's rules for what a page shows. Untracked, never for the repository.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  applyEntityFrame,
  applyEntityResult,
  EMPTY_ENTITY,
  entityResultOf,
  heldRevision,
  revokedEntity,
  type EntityEntry,
} from "../../client/live/entities";
import { defineContract } from "../../index";
import { createHarness, type Harness } from "../../prisma/__tests__/harness";
import { createTestApp, emitWithAck, type TestApp } from "../../testing/index";
import { captureLogger, deferred, type Deferred } from "../__tests__/fixtures";
import { as, seedBoard, type Board } from "../access/__tests__/board";
import { inherit, type ServiceGrants } from "../index";
import { settle } from "../realtime/__tests__/fixture";
import { peeredCluster } from "../transports/__tests__/harness";
import { isTaskRowRead, projectContract, projectService, qd, recordingStorage, type Read } from "./__tests__/live";

const deskContract = defineContract("deskService", {
  entity: z.object({ id: z.string(), title: z.string(), notes: z.string().nullable() }),
  fields: { notes: "Admin" },
});
const deskService = qd.defineService(deskContract, {
  model: "task",
  access: inherit({ from: projectContract, via: "projectId" }),
  methods: {},
});

let h: Harness;
let board: Board;
let grants: ServiceGrants;
const apps: TestApp[] = [];
/** Reads of a row itself, and of the members, that wait: each takes the gate that is set when it is made. */
let rowGate: Deferred<void> | undefined;
let memberGate: Deferred<void> | undefined;
let rowReads = 0;
let memberReads = 0;

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.database.reset();
  board = await seedBoard(h.prisma);
  grants = {};
  rowGate = undefined;
  memberGate = undefined;
  rowReads = 0;
  memberReads = 0;
});
afterEach(async () => {
  await Promise.all(apps.splice(0).map(async (app) => await app.close()));
});

async function serve(cluster?: ReturnType<typeof peeredCluster>) {
  const { storage, reads } = recordingStorage(h.storage, async (read: Read) => {
    if (isTaskRowRead(read)) {
      const gate = rowGate;
      rowReads += 1;
      await gate?.promise;
    } else if (read.model === "projectMember") {
      const gate = memberGate;
      memberReads += 1;
      await gate?.promise;
    }
  });
  const app = await createTestApp({
    services: [projectService, deskService],
    db: h.db,
    storage,
    logger: captureLogger(),
    auth: { loadServiceAccess: () => grants },
    ...(cluster === undefined ? {} : { socket: { adapter: cluster.adapter }, cluster: { timeoutMs: 10_000 } }),
  });
  cluster?.servers.push(app.server.io);
  apps.push(app as unknown as TestApp);
  return { ...app, reads };
}
type App = Awaited<ReturnType<typeof serve>>;

/** A page that holds rows as the real client does. */
async function openPage(app: App, ids: readonly string[] = [board.t1]) {
  const page = await app.connect(as(board.bo, grants));
  const entries = new Map<string, EntityEntry>();
  const log: string[] = [];
  const entry = (id: string): EntityEntry => entries.get(id) ?? EMPTY_ENTITY;
  const say = (d: any): string => (d === undefined ? "-" : `${Object.keys(d).sort().join("+")}`);
  page.socket.on("qd:e", (frame: any) => {
    const before = entry(frame.id);
    const { entry: next } = applyEntityFrame(before, frame);
    log.push(`${frame.t} ${say(frame.d)}${next === before ? " (dropped: older than what it shows)" : ""}`);
    entries.set(frame.id, next);
  });
  page.socket.on("qd:revoked", (frame: any) => {
    log.push("revoked");
    entries.set(frame.id, revokedEntity(entry(frame.id)));
  });
  const sub = async (asked: readonly string[]) => {
    const revs = asked.map((id) => heldRevision(entry(id)));
    const reply: any = await emitWithAck(page.socket, "qd:sub", { s: "deskService", ids: asked, revs });
    asked.forEach((id, n) => {
      const result = entityResultOf(reply.r?.[n]);
      log.push(`answer ${(result as any).ok ? ((result as any).nm ? "not modified" : say((result as any).d)) : (result as any).e.code}`);
      entries.set(id, applyEntityResult(entry(id), result, 0).entry);
    });
    return reply;
  };
  await sub(ids);
  log.length = 0;
  const socket = app.server.io.sockets.sockets.get(page.socket.id ?? "");
  return {
    page, log, sub,
    unsub: (asked: readonly string[]) => emitWithAck(page.socket, "qd:unsub", { s: "deskService", ids: asked }),
    shows: (id = board.t1) => entry(id).data as Record<string, unknown> | undefined,
    error: (id = board.t1) => entry(id).error?.code,
    rooms: () => [...(socket?.rooms ?? [])].filter((room) => room.startsWith("qd:e")).map((room) => room.split("@")[1]),
  };
}

const member = (projectId: string) => ({ projectId_userId: { projectId, userId: board.bo } });
const role = (app: App, to: string, projectId = board.p1) => () =>
  app.server.dispatcher.run(() => h.db.projectMember.update({ where: member(projectId), data: { role: to } }));
const reload = (app: App) => () => app.server.access.refresh(board.bo);
const write = (app: App, data: object, id = board.t1) => () =>
  app.server.dispatcher.run(() => h.db.task.update({ where: { id }, data }));
const counted = async (what: () => number, atLeast: number) => {
  await vi.waitFor(() => { expect(what()).toBeGreaterThanOrEqual(atLeast); });
};

describe("facts", () => {
  it("A: a role is lowered beside a reload; the flush that lowered it is through, a write of the row overtakes the re-send", async () => {
    await h.prisma.projectMember.update({ where: member(board.p1), data: { role: "Admin" } });
    const app = await serve();
    const bo = await openPage(app);
    expect(bo.shows()).toHaveProperty("notes");
    const first = deferred();
    const second = deferred();
    rowReads = 0;
    rowGate = first;
    const lowered = role(app, "Read")(); // its check answers, its re-send reads the row and waits
    await counted(() => rowReads, 1);
    rowGate = second;
    const reloaded = reload(app)(); // its check answers too: the row is owed for its record now
    // Either it reads the row too, or it finds nothing to send and is through.
    await Promise.race([counted(() => rowReads, 2).catch(() => undefined), reloaded]);
    rowGate = undefined;
    first.resolve();
    await lowered; // answered: is the page at the fields of its level?
    await settle(bo.page);
    const whenThrough = Object.keys(bo.shows() ?? {}).sort();
    await write(app, { title: "New" })();
    second.resolve();
    await reloaded;
    await settle(bo.page);
    console.log(`A: when the lowering flush was through: ${whenThrough}; at the end at ${bo.rooms()}: ${Object.keys(bo.shows() ?? {})}; frames: ${bo.log.join(" | ")}`);
    expect(bo.rooms()).toEqual(["Read"]);
    expect(bo.shows()).not.toHaveProperty("notes");
  });

  it.each([["Admin", ""], ["", "Admin"]] as const)("B: a grant goes from '%s' to '%s' by a reload, a write of the row overtakes the re-send", async (from, to) => {
    const as_ = (level: string): ServiceGrants => (level === "" ? {} : ({ deskService: level } as ServiceGrants));
    grants = as_(from);
    const app = await serve();
    const bo = await openPage(app);
    grants = as_(to);
    rowReads = 0;
    rowGate = deferred();
    const gate = rowGate;
    const reloaded = reload(app)();
    await counted(() => rowReads, 1);
    rowGate = undefined;
    await write(app, { title: "New" })();
    gate.resolve();
    await reloaded;
    await settle(bo.page);
    console.log(`B ${from || "none"}>${to || "none"}: at the end at ${bo.rooms()}: ${Object.keys(bo.shows() ?? {})}; frames: ${bo.log.join(" | ")}`);
    expect("notes" in (bo.shows() ?? {})).toBe(bo.rooms()[0] === "Admin");
  });

  it("C: the level falls while the page doesn't hold the row, and it opens it again with what it had", async () => {
    await h.prisma.projectMember.update({ where: member(board.p1), data: { role: "Admin" } });
    const app = await serve();
    const bo = await openPage(app);
    await bo.unsub([board.t1]);
    await role(app, "Read")();
    await bo.sub([board.t1]);
    await settle(bo.page);
    console.log(`C: at ${bo.rooms()} the page shows ${Object.keys(bo.shows() ?? {})}; ${bo.log.join(" | ")}`);
    expect(bo.rooms()).toEqual(["Read"]);
    expect(bo.shows()).not.toHaveProperty("notes");
  });

  it("D: a page asks for two rows; one moves and is lost before the answer", async () => {
    const cluster = peeredCluster();
    const here = await serve(cluster);
    const there = await serve(cluster);
    await h.prisma.projectMember.create({ data: { projectId: board.p2, userId: board.bo, role: "Read" } });
    const t3 = (await h.prisma.task.create({ data: { projectId: board.p1, title: "T3" } })).id;
    const bo = await openPage(here, [t3]);
    await bo.unsub([t3]);
    memberReads = 0;
    const gates = Array.from({ length: 12 }, () => deferred());
    /** Each read of the members takes the next gate. */
    let next = 0;
    const held = (): void => { memberGate = gates[next++]; };
    const cyChanges = () => there.server.dispatcher.run(() => h.db.projectMember.updateMany({ where: { userId: board.cy }, data: { role: "Moderate" } }));
    // The first authorization is held, while somebody else's role changes: the batch checks once more.
    held();
    const asked = bo.sub([board.t1, t3]);
    await counted(() => memberReads, 1);
    await cyChanges();
    held(); // gate 1: the batch's own second check
    gates[0]?.resolve();
    await counted(() => memberReads, 2);
    memberGate = undefined;
    // T1 moves to P2, where bo is a reader: the check of it answers at once and records T1 there.
    await there.server.dispatcher.run(() => h.db.task.update({ where: { id: board.t1 }, data: { projectId: board.p2 } }));
    held(); // gate 2: the batch's third check, of T3 alone
    gates[1]?.resolve();
    await counted(() => memberReads, 4);
    memberGate = undefined;
    // Bo leaves P2: the subscription to T1 is over, and the page is told.
    await there.server.dispatcher.run(() => h.db.projectMember.delete({ where: member(board.p2) }));
    await settle(bo.page);
    for (const gate of gates) gate.resolve();
    await asked;
    await settle(bo.page);
    console.log(`D: rooms ${bo.rooms()}; the page shows T1 as ${JSON.stringify(bo.shows())}, error ${bo.error()}; ${bo.log.join(" | ")}`);
    expect(bo.shows()).toBeUndefined();
  });

  it("E: the page waits for its row as long as checks keep coming faster than the row is read", async () => {
    await h.prisma.projectMember.update({ where: member(board.p1), data: { role: "Admin" } });
    const app = await serve();
    const bo = await openPage(app);
    const gates: Deferred<void>[] = [];
    rowReads = 0;
    const running: Promise<unknown>[] = [];
    for (let n = 0; n < 12; n += 1) {
      const gate = deferred();
      gates.push(gate);
      rowGate = gate;
      const change = n === 0 ? role(app, "Read")() : reload(app)();
      running.push(change);
      await Promise.race([counted(() => rowReads, n + 1).catch(() => undefined), change]);
      // The read before this one arrives now.
      gates[n - 1]?.resolve();
      await settle(bo.page);
    }
    const during = bo.log.length;
    gates.at(-1)?.resolve();
    await Promise.all(running);
    await settle(bo.page);
    console.log(`E: ${during} frames while 12 checks followed one another, ${bo.log.length} in all; the row was read ${rowReads} times`);
    expect([during, rowReads]).toEqual([1, 1]);
  });
});
