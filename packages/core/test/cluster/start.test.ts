// What a node counts right after its start, behind a real Valkey: the Redis
// adapter takes its own node off the subscribers Valkey counts, so before the
// node's own subscription reached Valkey it would take off another one. The
// first request waits for that subscription (`src/server/cluster/acks.ts`).
// A slow line between the node's subscribing connection and Valkey makes the
// moment last.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "../../src/prisma/__tests__/harness";
import { as, projectService, seedBoard, type Board } from "../../src/server/access/__tests__/board";
import {
  defineLiveService,
  liveContract,
  received,
  streamSub,
} from "../../src/server/realtime/__tests__/fixture";
import type * as Testing from "../../src/testing/createTestApp";
import {
  startNode,
  stopNodes,
  type ClusterNode,
  type ClusterSettings,
  type CreateTestApp,
} from "./nodes";
import { startValkeyProxy, type ValkeyProxy } from "./proxy";
import { uniquePrefix } from "./valkey";

// The single-server `createTestApp`: these tests boot each node themselves.
const { createTestApp } = await vi.importActual<typeof Testing>("../../src/testing/createTestApp");

let h: Harness;
let board: Board;
const running: ClusterNode[] = [];
const proxies: ValkeyProxy[] = [];

beforeAll(async () => {
  h = await createHarness();
  board = await seedBoard(h.prisma);
}, 60_000);

afterAll(async () => {
  await h.close();
});

afterEach(async () => {
  await stopNodes(running.splice(0));
  await Promise.all(proxies.splice(0).map((proxy) => proxy.close()));
});

/** One more node of the cluster `settings` name. */
async function node(settings: ClusterSettings): Promise<ClusterNode> {
  const started = await startNode(
    createTestApp as CreateTestApp,
    { services: [projectService, defineLiveService(received())], db: h.db },
    settings,
  );
  running.push(started);
  return started;
}

/** The delay on the starting node's subscribing connection, well over every other round trip here. */
const DELAY_MS = 150;

describe("a node whose own subscription is not there yet", () => {
  it("counts the other node's subscriber and finds its user online right after its start", async () => {
    const prefix = uniquePrefix("start");
    const a = await node({ prefix });
    const reader = await a.app.connect(as(board.cy));
    await streamSub(reader, "ticks");
    const proxy = await startValkeyProxy({ delayMs: DELAY_MS });
    proxies.push(proxy);
    const b = await node({ prefix, subscribeUrl: proxy.url });
    const ticks = b.app.server.stream(liveContract, "ticks");
    const { presence } = b.app.server;
    const read = () => Promise.all([ticks.subscribers(), presence.isOnline(board.cy)]);
    expect(await read()).toEqual([1, true]);
    // And once the subscription is there, as before.
    expect(await read()).toEqual([1, true]);
    reader.close();
  });
});
