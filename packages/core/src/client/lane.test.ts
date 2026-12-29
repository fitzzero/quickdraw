// The client's subscription lane (RFC 0003 section 8.2) on its own, with
// fake timers: what it leaves behind when its connection closes, and in which
// order an unsubscribe goes out. Pacing by
// the server's lane runs against real servers in `live/live.test.ts`.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSubscriptionLane, type LaneHost } from "./lane";
import { sendUnsubscribe } from "./unsubscribe";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("stop", () => {
  it("answers the events that wait, and leaves no timer behind while a backoff lasts", () => {
    const emit = vi.fn();
    const host = {
      socket: { connected: true, timeout: () => ({ emit }) },
      timeoutMs: () => 10_000,
      hello: () => null,
      backoffRemaining: () => 1000,
    } as unknown as LaneHost;
    const lane = createSubscriptionLane(host);
    const done = vi.fn();
    lane.send("qd:sub", { s: "taskService", ids: ["t1"] }, done);
    expect(lane.waiting()).toBe(1);
    expect(vi.getTimerCount()).toBe(1);

    lane.stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(lane.waiting()).toBe(0);
    expect(done).toHaveBeenCalledWith(expect.any(Error), undefined);
    expect(emit).not.toHaveBeenCalled();
  });
});

describe("an unsubscribe", () => {
  function setup(inLane: { backoff?: number } = {}) {
    const sent: string[] = [];
    const acks: (() => void)[] = [];
    const socket = {
      connected: true,
      emit: (event: string) => sent.push(event),
      timeout: () => ({
        emit: (event: string, _frame: object, ack: (error: null, reply: unknown) => void) => {
          sent.push(event);
          acks.push(() => ack(null, { ok: true }));
        },
      }),
    };
    const host = {
      socket,
      timeoutMs: () => 10_000,
      hello: () => ({ limits: { subscriptions: { maxInFlight: 1 } } }),
      backoffRemaining: () => inLane.backoff ?? 0,
    } as unknown as LaneHost;
    const lane = createSubscriptionLane(host);
    const leave = (): void => {
      sendUnsubscribe(host.socket, lane, "qd:unsub", { s: "taskService", ids: ["t1"] });
    };
    const ask = (): void => lane.send("qd:sub", { s: "taskService", ids: ["t1"] }, () => undefined);
    return { socket, sent, acks, lane, leave, ask };
  }

  it("goes at once when no event waits, whatever is in flight", () => {
    const { sent, ask, leave } = setup();
    ask();
    leave();
    expect(sent).toEqual(["qd:sub", "qd:unsub"]);
  });

  it("keeps its place among the events that wait, and takes no slot", () => {
    const { sent, acks, lane, ask, leave } = setup();
    ask();
    ask();
    leave();
    ask();
    expect(sent).toEqual(["qd:sub"]);
    expect(lane.waiting()).toBe(2);
    acks[0]?.();
    expect(sent).toEqual(["qd:sub", "qd:sub", "qd:unsub"]);
    acks[1]?.();
    expect(sent).toHaveLength(4);
  });

  it("is not sent once the socket is down or the connection closed", () => {
    const { socket, sent, lane, ask, leave } = setup({ backoff: 1000 });
    ask();
    leave();
    lane.stop();
    socket.connected = false;
    leave();
    expect(sent).toEqual([]);
    expect(lane.waiting()).toBe(0);
  });
});
