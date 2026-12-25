// A user's grants across nodes behind a real Valkey, changed twice while the
// first change is held up on its way: whatever order the two reach the other
// node in, it ends with the grants the database has (it reads them itself:
// `src/server/transports/pushes.ts`). The first change is held up in the
// three ways a node can be: Valkey hangs past `cluster.timeoutMs` with the
// node's subscription up, and with it away, and the publishing connection
// drops while the first change after a start waits for the subscription.
// `src/server/transports/grants.test.ts` has the orders on one node.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "../../src/prisma/__tests__/harness";
import { as, seedBoard, type Board } from "../../src/server/access/__tests__/board";
import { defineTaskService, projectService, sub } from "../../src/server/emit/__tests__/live";
import type { ServiceGrants } from "../../src/server/index";
import type * as Testing from "../../src/testing/createTestApp";
import {
  createBarrier,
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
}, 60_000);

afterAll(async () => {
  await h.close();
});

beforeEach(async () => {
  await h.database.reset();
  board = await seedBoard(h.prisma);
});

afterEach(async () => {
  // A node closes its Valkey connections gracefully: let them reconnect after a cut first.
  for (const proxy of proxies) {
    proxy.release();
    await proxy.restore().catch(() => undefined);
  }
  await vi
    .waitFor(() => {
      expect(running.flatMap((n) => n.clients).every((client) => client.isReady)).toBe(true);
    }, 10_000)
    .catch(() => undefined);
  await stopNodes(running.splice(0));
  await Promise.all(proxies.splice(0).map((proxy) => proxy.close()));
});

async function line(options?: Parameters<typeof startValkeyProxy>[0]): Promise<ValkeyProxy> {
  const proxy = await startValkeyProxy(options);
  proxies.push(proxy);
  return proxy;
}

const stored = async (userId: string): Promise<ServiceGrants> => {
  const user = await h.prisma.user.findUniqueOrThrow({ where: { id: userId } });
  return (user.serviceAccess ?? {}) as ServiceGrants;
};

/** One more node, whose app reads grants from the database. */
async function node(settings: ClusterSettings, timeoutMs: number): Promise<ClusterNode> {
  const started = await startNode(
    createTestApp as CreateTestApp,
    {
      services: [projectService, defineTaskService()],
      db: h.db,
      auth: { loadServiceAccess: stored },
      cluster: { timeoutMs },
    },
    settings,
  );
  running.push(started);
  return started;
}

const ADMIN: ServiceGrants = { taskService: "Admin", projectService: "Admin" };

/** Stores di's grants, and has `writer` reload them everywhere. */
async function give(writer: ClusterNode, grants: ServiceGrants): Promise<void> {
  await h.prisma.user.update({ where: { id: board.di }, data: { serviceAccess: grants } });
  await writer.app.server.access.refresh(board.di);
}

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** di holds nothing on `on`: not in their principal, not for a call, and not for a subscription. */
async function expectNoGrants(on: ClusterNode, di: Awaited<ReturnType<typeof connectDi>>) {
  const held = on.app.server.io.sockets.sockets.get(di.socket.id ?? "")?.data.principal;
  expect(held?.serviceAccess).toEqual({});
  const calls = di.call as unknown as { taskService: { get(input: object): Promise<unknown> } };
  // Only a service-wide grant lets di read T2.
  await expect(calls.taskService.get({ id: board.t2 })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  expect(await sub(di, "taskService", [board.t2])).toMatchObject({ r: [{ ok: false }] });
}

const connectDi = (on: ClusterNode) => on.app.connect(as(board.di, {}));

describe("two changes of a user's grants, the first held up", () => {
  it.each([
    ["up", false],
    ["away", true],
  ] as const)(
    "end with the newer on the other node when Valkey hangs, with the node's subscription %s",
    async (_name, away) => {
      const timeoutMs = 300;
      const prefix = uniquePrefix("grants");
      const publishing = await line();
      const subscribing = await line();
      const other = await node({ prefix }, timeoutMs);
      const settings = { prefix, url: publishing.url, subscribeUrl: subscribing.url };
      const writer = await node(settings, timeoutMs);
      const di = await connectDi(other);
      // A first change, so nothing is new to either node.
      await give(writer, {});
      if (away) {
        await subscribing.cut();
        await vi.waitFor(() => {
          expect(writer.clients[1]?.isReady).toBe(false);
        }, 5000);
      }
      publishing.hold();
      const first = give(writer, ADMIN);
      // Past the first change's deadline, so the second goes out without waiting.
      await first;
      await give(writer, {});
      publishing.release();
      await createBarrier(writer.app.server.io, other.app.server.io)();
      await pause(200);
      await expectNoGrants(other, di);
      di.close();
    },
  );

  it.each([2, 3])(
    "end with the newer on the others of %d nodes when it was made right after a start",
    async (count) => {
      const timeoutMs = 1000;
      const prefix = uniquePrefix("grants");
      const publishing = await line();
      const subscribing = await line({ delayMs: 500 });
      const other = await node({ prefix }, timeoutMs);
      if (count === 3) {
        await node({ prefix }, timeoutMs);
      }
      const di = await connectDi(other);
      const settings = { prefix, url: publishing.url, subscribeUrl: subscribing.url };
      const writer = await node(settings, timeoutMs);
      // The first change waits for the writer's own subscription; its publishing connection drops meanwhile.
      const first = give(writer, ADMIN);
      await pause(100);
      await publishing.cut();
      await vi.waitFor(() => {
        expect(writer.clients[0]?.isReady).toBe(false);
      }, 5000);
      const second = give(writer, {});
      await Promise.all([first, second]);
      await publishing.restore();
      await vi.waitFor(() => {
        expect(writer.clients[0]?.isReady).toBe(true);
      }, 10_000);
      await createBarrier(writer.app.server.io, other.app.server.io)();
      await pause(200);
      await expectNoGrants(other, di);
      di.close();
    },
  );
});
