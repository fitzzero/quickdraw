// Access-change broadcasts that a node never answers, on two nodes behind a
// real Valkey (the pack H finale review). The wait for every node's answer is
// in line with a node's flushes, so it must not hold them: after one
// unanswered broadcast a node stops waiting until every node answers a
// probe, and with Valkey down it never waits, so frames to its own sockets
// go out at once. A "zombie" subscriber on the adapter's request channel
// stands for a node that Valkey still counts but that never answers (frozen,
// killed with its connection not dropped yet, an old version).
//
// And access changes of a node whose own subscribing connection is away
// while its publishing one is up: they reach every other node all the same.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EntityFrame } from "../../src/index";
import { createHarness, type Harness } from "../../src/prisma/__tests__/harness";
import { captureLogger, type CapturingLogger } from "../../src/server/__tests__/fixtures";
import { as, seedBoard, type Board } from "../../src/server/access/__tests__/board";
import { defineTaskService, projectService, sub } from "../../src/server/emit/__tests__/live";
import { settle } from "../../src/server/realtime/__tests__/fixture";
import type * as Testing from "../../src/testing/createTestApp";
import type { TestConnection } from "../../src/testing/index";
import {
  createBarrier,
  startNode,
  stopNodes,
  type ClusterNode,
  type ClusterSettings,
  type CreateTestApp,
} from "./nodes";
import { startValkeyProxy, type ValkeyProxy } from "./proxy";
import { closeClient, uniquePrefix, valkeyClient, type ValkeyClient } from "./valkey";

// The single-server `createTestApp`: these tests boot each node themselves.
const { createTestApp } = await vi.importActual<typeof Testing>("../../src/testing/createTestApp");

let h: Harness;
let board: Board;
const running: ClusterNode[][] = [];
const zombies: ValkeyClient[] = [];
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
  for (const proxy of proxies) {
    await proxy.restore().catch(() => undefined);
  }
  // A node closes its Valkey connections gracefully: let them reconnect after a cut first.
  const clients = running.flat().flatMap((node) => node.clients);
  await vi
    .waitFor(() => {
      expect(clients.every((client) => client.isReady)).toBe(true);
    }, 10_000)
    .catch(() => undefined);
  await Promise.all(running.splice(0).map(stopNodes));
  await Promise.all(zombies.splice(0).map(closeClient));
  for (const proxy of proxies.splice(0)) {
    await proxy.close();
  }
});

const TIMEOUT_MS = 300;

/** One node on the test's database; `settings` name its cluster and its Valkey. */
function boot(logger: CapturingLogger, settings: ClusterSettings): Promise<ClusterNode> {
  return startNode(
    createTestApp as CreateTestApp,
    {
      services: [projectService, defineTaskService()],
      db: h.db,
      logger,
      cluster: { timeoutMs: TIMEOUT_MS },
    },
    settings,
  );
}

async function cluster(url?: string) {
  const prefix = uniquePrefix("broadcasts");
  const loggers = { a: captureLogger(), b: captureLogger() };
  const settings: ClusterSettings = { prefix, ...(url === undefined ? {} : { url }) };
  const a = await boot(loggers.a, settings);
  const b = await boot(loggers.b, settings);
  running.push([a, b]);
  return { a, b, prefix, loggers };
}

/** A subscriber on the adapter's request channel that never answers. */
async function zombie(prefix: string): Promise<ValkeyClient> {
  const client = valkeyClient();
  await client.connect();
  await client.subscribe(`${prefix}-request#/#`, () => undefined);
  zombies.push(client);
  return client;
}

type Calls = {
  readonly projectService: {
    setRole(input: { projectId: string; userId: string; role: string }): Promise<number>;
    removeMember(input: { projectId: string; userId: string }): Promise<unknown>;
  };
  readonly taskService: { rename(input: { id: string; title: string }): Promise<null> };
};

/** Records when each entity frame with a title arrived. */
function titles(connection: Pick<TestConnection, "socket">) {
  const arrived = new Map<string, number>();
  connection.socket.on("qd:e", (frame: EntityFrame) => {
    const title = (frame as { d?: { title?: string } }).d?.title;
    if (title !== undefined && !arrived.has(title)) {
      arrived.set(title, performance.now());
    }
  });
  return arrived;
}

/** `count` access changes (bo's role in P1), then a rename of T1; when each call was answered. */
async function accessChangesThenRename(writer: TestConnection, count: number, title: string) {
  const calls = writer.call as unknown as Calls;
  for (let n = 0; n < count; n += 1) {
    await calls.projectService.setRole({
      projectId: board.p1,
      userId: board.bo,
      role: n % 2 === 0 ? "Read" : "Moderate",
    });
  }
  await calls.taskService.rename({ id: board.t1, title });
}

describe("a node that never answers", () => {
  it("costs one timeout, then broadcasts stop waiting until every node answers a probe", async () => {
    const { a, b, prefix, loggers } = await cluster();
    const stuck = await zombie(prefix);
    const reader = await a.app.connect(as(board.cy));
    const arrived = titles(reader);
    await sub(reader, "taskService", [board.t1]);
    const writer = await b.app.connect(as(board.ada));
    const start = performance.now();
    await accessChangesThenRename(writer, 5, "After five");
    await vi.waitFor(() => {
      expect(arrived.has("After five")).toBe(true);
    }, 5000);
    // Five access-changing flushes in a row waited one timeout between them, not five.
    expect((arrived.get("After five") ?? 0) - start).toBeLessThan(3 * TIMEOUT_MS);
    const outage = loggers.b
      .at("error")
      .filter(({ message }) => message.startsWith("A node did not answer a broadcast"));
    expect(outage).toHaveLength(1);

    // The zombie goes: the next probe is answered, and broadcasts wait for answers again.
    await closeClient(stuck);
    await vi.waitFor(() => {
      expect(loggers.b.at("info").map(({ message }) => message)).toContain(
        "Every node answers broadcasts again; access changes wait for them again",
      );
    }, 5000);
    await accessChangesThenRename(writer, 1, "Healthy again");
    await createBarrier(b.app.server.io, a.app.server.io)();
    await vi.waitFor(() => {
      expect(arrived.has("Healthy again")).toBe(true);
    }, 5000);
    expect(
      loggers.b.at("error").filter(({ message }) => message.startsWith("A node")),
    ).toHaveLength(1);
    reader.close();
    writer.close();
  });
});

describe("with Valkey down", () => {
  it("sends a node's frames to its own sockets without waiting on Valkey", async () => {
    const proxy = await startValkeyProxy();
    proxies.push(proxy);
    const { a, b } = await cluster(proxy.url);
    // The reader and the writer are both on node B: nothing needs Valkey to deliver the frame.
    const reader = await b.app.connect(as(board.cy));
    const arrived = titles(reader);
    await sub(reader, "taskService", [board.t1]);
    const writer = await b.app.connect(as(board.ada));
    await proxy.cut();
    await vi.waitFor(() => {
      expect(b.clients.some((client) => client.isReady)).toBe(false);
    }, 5000);
    const start = performance.now();
    await accessChangesThenRename(writer, 3, "Local, Valkey down");
    await vi.waitFor(() => {
      expect(arrived.has("Local, Valkey down")).toBe(true);
    }, 5000);
    // Each access-changing flush used to wait the timeout here: three of them before the rename.
    expect((arrived.get("Local, Valkey down") ?? 0) - start).toBeLessThan(TIMEOUT_MS);
    // Valkey comes back before the client's command timeout drops what waits in its queue.
    await proxy.restore();
    await vi.waitFor(() => {
      expect([...a.clients, ...b.clients].every((client) => client.isReady)).toBe(true);
    }, 10_000);
    reader.close();
    writer.close();
  });
});

describe("a node whose own subscription is away", () => {
  // With two nodes the adapter counts no node to wait for; with three it counts one too few,
  // and no answer can reach it.
  it.each([2, 3])("still tells every other node of %d who lost access", async (count) => {
    const proxy = await startValkeyProxy();
    proxies.push(proxy);
    const prefix = uniquePrefix("uncounted");
    const first = await boot(captureLogger(), { prefix });
    const others = [first];
    for (let n = 2; n < count; n += 1) {
      others.push(await boot(captureLogger(), { prefix }));
    }
    // The writer's subscribing connection alone runs through the proxy.
    const logger = captureLogger();
    const b = await boot(logger, { prefix, subscribeUrl: proxy.url });
    running.push([...others, b]);
    const [pub, own] = b.clients;
    const readers = await Promise.all(others.map((node) => node.app.connect(as(board.bo))));
    const seen = readers.map(titles);
    const revoked = readers.map((reader) => {
      const frames: unknown[] = [];
      reader.socket.on("qd:revoked", (frame: unknown) => frames.push(frame));
      return frames;
    });
    for (const reader of readers) {
      await sub(reader, "taskService", [board.t1]);
    }
    // A member who keeps their access: what they got says which flushes sent their frames.
    const member = await first.app.connect(as(board.cy));
    const kept = titles(member);
    await sub(member, "taskService", [board.t1]);
    const writer = await b.app.connect(as(board.ada));
    const calls = writer.call as unknown as Calls;
    await calls.taskService.rename({ id: board.t1, title: "Before" });
    await vi.waitFor(() => {
      expect(seen.every((titlesSeen) => titlesSeen.has("Before"))).toBe(true);
    }, 5000);

    await proxy.cut();
    await vi.waitFor(() => {
      expect(own?.isReady).toBe(false);
    }, 5000);
    expect(pub?.isReady).toBe(true);
    await calls.projectService.removeMember({ projectId: board.p1, userId: board.bo });
    // The change went out unanswered: a frame sent in the same moment may still slip through
    // (docs/deploying.md), so the next write waits until the other nodes had time to apply it.
    await vi
      .waitFor(() => {
        expect(revoked.every((frames) => frames.length > 0)).toBe(true);
      }, 2000)
      .catch(() => undefined);
    await calls.taskService.rename({ id: board.t1, title: "While it is away" });
    await vi.waitFor(() => {
      expect(kept.has("While it is away")).toBe(true);
    }, 5000);
    await proxy.restore();
    await vi.waitFor(() => {
      expect(own?.isReady).toBe(true);
    }, 10_000);
    await calls.taskService.rename({ id: board.t1, title: "Back again" });
    await vi.waitFor(() => {
      expect(kept.has("Back again")).toBe(true);
    }, 5000);
    for (const node of others) {
      await createBarrier(b.app.server.io, node.app.server.io)();
    }
    await Promise.all(readers.map((reader) => settle(reader)));
    expect(seen.map((titlesSeen) => [...titlesSeen.keys()])).toEqual(others.map(() => ["Before"]));
    expect(revoked.map((frames) => frames.length)).toEqual(others.map(() => 1));
    // With three nodes it waited out one answer, which could not reach it; with two it waited for none.
    const unanswered = logger.at("error").map(({ message }) => message);
    expect(unanswered).toEqual(
      count === 2 ? [] : [expect.stringContaining("A node did not answer a broadcast in time")],
    );
    for (const connection of [...readers, member, writer]) {
      connection.close();
    }
  });
});

describe("a node that is alone", () => {
  it("publishes an access change once, for nobody, and does not wait", async () => {
    const logger = captureLogger();
    const prefix = uniquePrefix("alone");
    const only = await boot(logger, { prefix });
    running.push([only]);
    // A pattern subscription hears the adapter's requests and is not counted as a node.
    const listener = valkeyClient();
    await listener.connect();
    zombies.push(listener);
    const requests: string[] = [];
    await listener.pSubscribe(`${prefix}-request*`, (message) => requests.push(message));
    const reader = await only.app.connect(as(board.cy));
    const arrived = titles(reader);
    await sub(reader, "taskService", [board.t1]);
    const writer = await only.app.connect(as(board.ada));
    await settle(reader);
    requests.length = 0;
    await accessChangesThenRename(writer, 1, "Alone");
    await vi.waitFor(() => {
      expect(arrived.has("Alone")).toBe(true);
    }, 5000);
    const changes = requests.filter((message) => message.includes("quickdraw:access-changed"));
    expect(changes).toHaveLength(1);
    // Nothing was waited out: a broadcast that was would have degraded the node.
    expect(logger.at("error")).toEqual([]);
    reader.close();
    writer.close();
  });
});
