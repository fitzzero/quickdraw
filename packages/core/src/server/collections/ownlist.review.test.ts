/* eslint-disable */
// A person's own list, which pull request #209 leaves out: two overlapping changes. Untracked.
import { appendFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { z } from "zod";
import { applyDeltas } from "../../client/live/collectionStore";
import { defineContract } from "../../index";
import { createHarness, type Harness } from "../../prisma/__tests__/harness";
import { createTestApp, emitWithAck } from "../../testing/index";
import { captureLogger, deferred, type Deferred } from "../__tests__/fixtures";
import { as, projectMembers, seedBoard } from "../access/__tests__/board";
import { settle } from "../realtime/__tests__/fixture";
import { peeredCluster } from "../transports/__tests__/harness";
import { projectService, qd, recordingStorage } from "../emit/__tests__/live";

const tell = (line: string): void => appendFileSync(process.env.OUT ?? "/tmp/ownlist.txt", `${line}\n`);
const ownedContract = defineContract("ownedService", {
  entity: z.object({ id: z.string(), name: z.string(), ownerId: z.string() }),
  methods: {},
  collections: { mine: { scope: "ownerId", item: "entity", order: [["id", "asc"]] } },
});
const ownedService = qd.defineService(ownedContract, {
  model: "project", access: projectMembers, collections: { mine: { scopeAccess: "self" } }, methods: {},
});
let h: Harness;
beforeAll(async () => { h = await createHarness(); }, 60_000);
afterAll(async () => { await h.close(); });

it.each(["older answers last", "older answers first"])("H: ada leaves P1 (heard from another server), comes back and P1 is written here: %s", async (order) => {
  await h.database.reset();
  const board = await seedBoard(h.prisma);
  const key = { projectId_userId: { projectId: board.p1, userId: board.ada } };
  await h.prisma.projectMember.create({ data: { projectId: board.p1, userId: board.ada, role: "Read" } });
  let gate: Deferred<void> | undefined;
  let reads = 0;
  const cluster = peeredCluster();
  const serve = async () => {
    const { storage } = recordingStorage(h.storage, async (read) => {
      if (read.model === "projectMember") { const own = gate; reads += 1; await own?.promise; }
    });
    const app = await createTestApp({ services: [projectService, ownedService], db: h.db, storage, logger: captureLogger(), socket: { adapter: cluster.adapter }, cluster: { timeoutMs: 10_000 } } as never) as any;
    cluster.servers.push(app.server.io);
    return app;
  };
  const here = await serve();
  const there = await serve();
  const page = await here.connect(as(board.ada));
  const log: string[] = [];
  const held = new Map<string, { rev: number; name?: string }>();
  page.socket.on("qd:c", (frame: any) => {
    for (const delta of frame.deltas) {
      const id = delta.id ?? delta.item?.id;
      log.push(`${delta.t}@${frame.rev % 1e7}`);
      if ((held.get(id)?.rev ?? 0) <= frame.rev) held.set(id, { rev: frame.rev, name: delta.item?.name ?? delta.d?.name });
    }
  });
  const first: any = await emitWithAck(page.socket, "qd:col:sub", { s: "ownedService", c: "mine", scope: board.ada });
  expect(first.items).toHaveLength(1);
  gate = deferred();
  const own = gate;
  reads = 0;
  const left = there.server.dispatcher.run(() => h.db.projectMember.delete({ where: key }));
  await vi.waitFor(() => { expect(reads).toBeGreaterThan(0); });
  gate = undefined;
  if (order === "older answers first") { own.resolve(); await left; }
  await here.server.dispatcher.run(async () => {
    await h.db.projectMember.create({ data: { projectId: board.p1, userId: board.ada, role: "Read" } });
    await h.db.project.update({ where: { id: board.p1 }, data: { name: "P1, new" } });
  });
  own.resolve();
  await left;
  await settle(page);
  const now: any = await emitWithAck(page.socket, "qd:col:sub", { s: "ownedService", c: "mine", scope: board.ada });
  tell(`H ${order}: frames ${log.join(" | ")}; the page ends with ${JSON.stringify(held.get(board.p1)?.name ?? "nothing")} for P1; stored for ada: ${now.items.map((i: any) => i.name)}`);
  await here.close();
  await there.close();
}, 30_000);
