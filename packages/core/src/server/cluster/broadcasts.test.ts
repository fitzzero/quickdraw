// A node's answered broadcasts against a server that stands in for Socket.IO
// behind the Redis adapter: they wait for every node's answer while every
// node answers, never while the publishing client is not connected, and
// after one broadcast went unanswered not until a probe is answered again
// (one error, one info). One the adapter counted no node for goes out again,
// unanswered, and the first ones wait for the node's own subscription. Their
// run against a real Valkey is the cluster project's
// (`test/cluster/broadcasts.test.ts`).

import { afterEach, describe, expect, it } from "vitest";
import { beforeAnyTimer, captureLogger, deferred, tick } from "../__tests__/fixtures";
import type { QuickdrawIo } from "../transports/types";
import { answerProbes, createClusterBroadcasts, PROBE_EVENT } from "./broadcasts";

/** A promise that never settles: a node that never answers. */
function never(): Promise<never> {
  return new Promise<never>(() => {
    // Nothing settles it.
  });
}

/** A server whose publishing client and answering nodes the test sets. */
function fakeServer(subClient?: object) {
  const state = {
    ready: true,
    answering: true,
    /** What the nodes the adapter counted answered; none, when it counted no other node. */
    answers: [true] as unknown[],
  };
  const sent: { readonly event: unknown; readonly answered: boolean }[] = [];
  /** What each send carried: the event and its arguments. */
  const payloads: unknown[][] = [];
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const io = {
    sockets: {
      adapter: {
        subClient,
        pubClient: {
          sendCommand: () => Promise.resolve(null),
          get isReady() {
            return state.ready;
          },
        },
      },
    },
    serverSideEmit(event: string, ...args: unknown[]) {
      sent.push({ event, answered: false });
      payloads.push([event, ...args]);
      return true;
    },
    serverSideEmitWithAck(event: string, ...args: unknown[]) {
      sent.push({ event, answered: true });
      payloads.push([event, ...args]);
      return state.answering ? Promise.resolve(state.answers) : never();
    },
    on(event: string, listener: (...args: unknown[]) => void) {
      listeners.set(event, listener);
    },
  };
  return { io: io as unknown as QuickdrawIo, state, sent, payloads, listeners };
}

const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const closing: (() => void)[] = [];

afterEach(() => {
  for (const close of closing.splice(0)) {
    close();
  }
});

function broadcastsOf(io: QuickdrawIo) {
  const logger = captureLogger();
  const broadcasts = createClusterBroadcasts({ io, logger, timeoutMs: 30, probeMs: 10 });
  closing.push(broadcasts.close);
  return { broadcasts, logger };
}

describe("a node's answered broadcasts", () => {
  it("carry the server's deployment, answered or not, and so do probes (RT-2)", async () => {
    const { io, state, payloads } = fakeServer();
    const { broadcasts } = broadcastsOf(io);
    await broadcasts.broadcast("quickdraw:grants", { userId: "u1" });
    state.answering = false;
    await broadcasts.broadcast("quickdraw:grants", { userId: "u2" });
    await broadcasts.broadcast("quickdraw:grants", { userId: "u3" });
    await sleep(20);
    expect(payloads.slice(0, 3)).toEqual([
      ["quickdraw:grants", { userId: "u1", deployment: "quickdraw" }],
      ["quickdraw:grants", { userId: "u2", deployment: "quickdraw" }],
      ["quickdraw:grants", { userId: "u3", deployment: "quickdraw" }],
    ]);
    expect(payloads.find(([event]) => event === PROBE_EVENT)).toEqual([
      PROBE_EVENT,
      { deployment: "quickdraw" },
    ]);
  });

  it("wait for every node's answer while every node answers", async () => {
    const { io, sent } = fakeServer();
    const { broadcasts, logger } = broadcastsOf(io);
    await broadcasts.broadcast("quickdraw:access-changed", { service: "taskService" });
    expect(sent).toEqual([{ event: "quickdraw:access-changed", answered: true }]);
    expect(broadcasts.degraded()).toBe(false);
    expect(logger.entries).toEqual([]);
  });

  it("go out again, unanswered, when the adapter counted no other node, without waiting", async () => {
    const { io, state, sent, payloads } = fakeServer();
    state.answers = [];
    const { broadcasts, logger } = broadcastsOf(io);
    expect(
      await beforeAnyTimer(broadcasts.broadcast("quickdraw:access-changed", { id: "p1" })),
    ).toBe(undefined);
    expect(sent).toEqual([
      { event: "quickdraw:access-changed", answered: true },
      { event: "quickdraw:access-changed", answered: false },
    ]);
    expect(payloads[1]).toEqual(payloads[0]);
    // A node that is alone is not one that failed to answer.
    expect(broadcasts.degraded()).toBe(false);
    expect(logger.entries).toEqual([]);
  });

  it("go out again also when the adapter says it counted no other node after the deadline", async () => {
    const { io, sent } = fakeServer();
    const late = deferred<unknown[]>();
    (io as { serverSideEmitWithAck: unknown }).serverSideEmitWithAck = () => late.promise;
    const { broadcasts } = broadcastsOf(io);
    await broadcasts.broadcast("quickdraw:access-changed", {});
    expect(broadcasts.degraded()).toBe(true);
    expect(sent.filter(({ event }) => event !== PROBE_EVENT)).toEqual([]);
    late.resolve([]);
    await tick();
    expect(sent.filter(({ event }) => event !== PROBE_EVENT)).toEqual([
      { event: "quickdraw:access-changed", answered: false },
    ]);
  });

  it("wait for the node's own subscription right after a start, then go out at once", async () => {
    const pong = deferred<string>();
    let pings = 0;
    const { io, sent } = fakeServer({
      ping: () => {
        pings += 1;
        return pong.promise;
      },
    });
    const { broadcasts } = broadcastsOf(io);
    const first = broadcasts.broadcast("quickdraw:access-changed", { n: 1 });
    await tick();
    expect(sent).toEqual([]);
    pong.resolve("PONG");
    await first;
    expect(sent).toEqual([{ event: "quickdraw:access-changed", answered: true }]);
    void broadcasts.broadcast("quickdraw:access-changed", { n: 2 });
    expect(sent).toHaveLength(2);
    expect(pings).toBe(1);
  });

  it("do not wait while the publishing client is not connected", async () => {
    const { io, state, sent } = fakeServer();
    state.ready = false;
    state.answering = false;
    const { broadcasts, logger } = broadcastsOf(io);
    // It answers before any timer could fire, the 30 ms timeout's included.
    expect(await beforeAnyTimer(broadcasts.broadcast("quickdraw:grants", { userId: "u1" }))).toBe(
      undefined,
    );
    expect(sent).toEqual([{ event: "quickdraw:grants", answered: false }]);
    // Not connected is not a node that failed to answer: nothing is degraded or logged.
    expect(broadcasts.degraded()).toBe(false);
    expect(logger.entries).toEqual([]);
  });

  it("do not wait for the node's own subscription either while the publishing client is not connected", async () => {
    let pings = 0;
    const { io, state, sent } = fakeServer({
      ping: () => {
        pings += 1;
        return never();
      },
    });
    state.ready = false;
    const { broadcasts } = broadcastsOf(io);
    expect(await beforeAnyTimer(broadcasts.broadcast("quickdraw:access-changed", {}))).toBe(
      undefined,
    );
    expect(sent).toEqual([{ event: "quickdraw:access-changed", answered: false }]);
    expect(pings).toBe(0);
  });

  it("stop waiting after one went unanswered, until every node answers a probe", async () => {
    const { io, state, sent } = fakeServer();
    const { broadcasts, logger } = broadcastsOf(io);
    state.answering = false;
    await broadcasts.broadcast("quickdraw:access-changed", { n: 1 });
    expect(broadcasts.degraded()).toBe(true);
    const outage = logger.at("error").map(({ message }) => message);
    expect(outage).toEqual([
      "A node did not answer a broadcast in time; this node sends access changes without waiting for the other nodes until every node answers a probe",
    ]);
    // Degraded: later broadcasts go out at once, unanswered, before any timer could fire.
    expect(await beforeAnyTimer(broadcasts.broadcast("quickdraw:access-changed", { n: 2 }))).toBe(
      undefined,
    );
    expect(await beforeAnyTimer(broadcasts.broadcast("quickdraw:access-changed", { n: 3 }))).toBe(
      undefined,
    );
    expect(sent.slice(1, 3)).toEqual([
      { event: "quickdraw:access-changed", answered: false },
      { event: "quickdraw:access-changed", answered: false },
    ]);
    // Probes go out every 10 ms and stay unanswered: still degraded, still one error.
    await sleep(60);
    expect(sent.filter(({ event }) => event === PROBE_EVENT).length).toBeGreaterThanOrEqual(1);
    expect(broadcasts.degraded()).toBe(true);
    expect(logger.at("error")).toHaveLength(1);
    // Every node answers again: the next probe ends it, once.
    state.answering = true;
    await sleep(40);
    expect(broadcasts.degraded()).toBe(false);
    expect(logger.at("info").map(({ message }) => message)).toEqual([
      "Every node answers broadcasts again; access changes wait for them again",
    ]);
    const probes = sent.filter(({ event }) => event === PROBE_EVENT).length;
    await sleep(30);
    expect(sent.filter(({ event }) => event === PROBE_EVENT)).toHaveLength(probes);
    await broadcasts.broadcast("quickdraw:access-changed", { n: 4 });
    expect(sent.at(-1)).toEqual({ event: "quickdraw:access-changed", answered: true });
  });

  it("probe only while the publishing client is connected, and stop once closed", async () => {
    const { io, state, sent } = fakeServer();
    const { broadcasts } = broadcastsOf(io);
    state.answering = false;
    await broadcasts.broadcast("quickdraw:access-changed", {});
    state.ready = false;
    const before = sent.length;
    await sleep(40);
    expect(sent).toHaveLength(before);
    state.ready = true;
    broadcasts.close();
    await sleep(40);
    expect(sent).toHaveLength(before);
  });
});

describe("answering probes", () => {
  it("answers another node's probe at once", async () => {
    const { io, listeners } = fakeServer();
    answerProbes(io);
    const answers: unknown[] = [];
    listeners.get(PROBE_EVENT)?.((answer: unknown) => answers.push(answer));
    await tick();
    expect(answers).toEqual([true]);
  });
});
