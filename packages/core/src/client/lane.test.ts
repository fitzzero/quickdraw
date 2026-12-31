// The client's subscription lane (RFC 0003 section 8.2) on its own, with
// fake timers: what it leaves behind when its connection closes, and what it
// sends for a subscription let go of. Pacing by the server's lane, and the
// rooms a real server keeps, are in `live/live.test.ts`.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSubscriptionLane,
  isLetGo,
  type LaneHost,
  type SubscriptionEvent,
  type UnsubscribeEvent,
} from "./lane";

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
    expect(done).toHaveBeenCalledWith(expect.any(Error), undefined, expect.anything());
    expect(isLetGo(done.mock.calls[0]?.[0] as Error)).toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });
});

interface Sent {
  readonly event: string;
  readonly frame: object;
  readonly ack: ((error: Error | null, reply: unknown) => void) | undefined;
}

/** A lane over a socket that records what is sent, and answers when the test says so. */
function laneOf() {
  const sent: Sent[] = [];
  const emit = (event: string, frame: object, ack?: Sent["ack"]): void => {
    sent.push({ event, frame, ack });
  };
  const socket = { connected: true, id: "s1", timeout: () => ({ emit }), emit };
  let backoffEnd = 0;
  const lane = createSubscriptionLane({
    socket,
    timeoutMs: () => 10_000,
    hello: () => null,
    backoffRemaining: () => Math.max(0, backoffEnd - Date.now()),
  } as unknown as LaneHost);
  return {
    lane,
    sent,
    socket,
    /** What was sent, without the acknowledgements. */
    frames: () => sent.map(({ event, frame }) => [event, frame]),
    backOff: (ms: number) => {
      backoffEnd = Date.now() + ms;
    },
    /** Sends 8 topics' `qd:watch`: every slot is taken. */
    fill: () => {
      for (let index = 0; index < 8; index += 1) {
        lane.send("qd:watch", { s: "filler", topic: `f${index}` }, () => undefined);
      }
      return sent.splice(0);
    },
  };
}

const answerAll = (sent: readonly Sent[]): void => {
  for (const { ack } of sent) {
    ack?.(null, { ok: true });
  }
};

const board = { s: "tasks", c: "board", scope: "p1" };
const feed = { s: "rooms", stream: "ticker", scope: "lobby" };
const news = { s: "rooms", stream: "news" };
const topic = { s: "tasks", topic: "board:p1" };

const SINGLES: readonly (readonly [SubscriptionEvent, object, UnsubscribeEvent, object])[] = [
  ["qd:sub", { s: "tasks", ids: ["a"] }, "qd:unsub", { s: "tasks", ids: ["a"] }],
  ["qd:col:sub", { ...board, limit: 10 }, "qd:col:unsub", board],
  ["qd:col:items", { ...board, ids: ["a"] }, "qd:col:unsub", board],
  ["qd:watch", topic, "qd:unwatch", topic],
  ["qd:stream:sub", feed, "qd:stream:unsub", feed],
  ["qd:stream:sub", news, "qd:stream:unsub", news],
];

describe("leave", () => {
  it.each(SINGLES)("never sends a waiting %s %j, nor its %s", (event, frame, unsubscribe, left) => {
    const { lane, frames, fill } = laneOf();
    const filled = fill();
    const done = vi.fn();
    lane.send(event, frame, done);
    lane.leave(unsubscribe, left);
    expect(lane.waiting()).toBe(0);
    expect(done).toHaveBeenCalledOnce();
    expect(isLetGo(done.mock.calls[0]?.[0] as Error)).toBe(true);
    answerAll(filled);
    expect(frames()).toEqual([]);
    expect(lane.inFlight()).toBe(0);
  });

  it.each(SINGLES)(
    "sends at once what ends a sent %s %j, past what waits and a backoff",
    (event, frame, unsubscribe, left) => {
      const { lane, sent, frames, fill, backOff } = laneOf();
      lane.send(event, frame, () => undefined);
      answerAll(sent.splice(0));
      fill();
      backOff(1000);
      const other = { s: "tasks", topic: "other" };
      lane.send("qd:watch", other, () => undefined);
      // Asked for again, and that still waits: dropped, and the room is left all the same.
      lane.send(event, frame, () => undefined);
      lane.leave(unsubscribe, left);
      expect(frames()).toEqual([[unsubscribe, left]]);
      expect(lane.waiting()).toBe(1);
      lane.leave(unsubscribe, left);
      expect(frames()).toHaveLength(1);
    },
  );

  it("sends what ends a subscribe still in flight", () => {
    const { lane, frames } = laneOf();
    lane.send("qd:watch", topic, () => undefined);
    lane.leave("qd:unwatch", topic);
    expect(frames()).toEqual([
      ["qd:watch", topic],
      ["qd:unwatch", topic],
    ]);
  });

  it("takes the ids and their revisions out of a waiting batch, which keeps its place", () => {
    const { lane, sent, frames, fill } = laneOf();
    lane.send("qd:sub", { s: "tasks", ids: ["sent"] }, () => undefined);
    answerAll(sent.splice(0));
    const filled = fill();
    const done = vi.fn();
    lane.send("qd:sub", { s: "tasks", ids: ["a", "b", "c"], revs: [1, null, 3] }, done);
    lane.send("qd:watch", topic, () => undefined);
    lane.leave("qd:unsub", { s: "tasks", ids: ["sent", "a"] });
    lane.leave("qd:unsub", { s: "others", ids: ["b"] });
    expect(done).not.toHaveBeenCalled();
    answerAll(filled);
    const batch = { s: "tasks", ids: ["b", "c"], revs: [null, 3] };
    expect(frames()).toEqual([
      ["qd:unsub", { s: "tasks", ids: ["sent"] }],
      ["qd:sub", batch],
      ["qd:watch", topic],
    ]);
  });

  it("leaves no timer behind when nothing waits out the backoff any more, and starts one anew", () => {
    const { lane, frames, backOff } = laneOf();
    backOff(1000);
    lane.send("qd:watch", topic, () => undefined);
    vi.advanceTimersByTime(400);
    lane.leave("qd:unwatch", topic);
    expect(vi.getTimerCount()).toBe(0);
    lane.send("qd:watch", topic, () => undefined);
    vi.advanceTimersByTime(599);
    expect(frames()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(frames()).toEqual([["qd:watch", topic]]);
  });

  it("sends nothing for what an earlier socket subscribed", () => {
    const { lane, sent, socket } = laneOf();
    lane.send("qd:watch", topic, () => undefined);
    answerAll(sent.splice(0));
    socket.id = "s2";
    lane.leave("qd:unwatch", topic);
    expect(sent).toEqual([]);
  });

  it("while the socket is down, drops what waits and sends nothing", () => {
    const { lane, sent, socket, backOff } = laneOf();
    backOff(1000);
    lane.send("qd:watch", topic, () => undefined);
    socket.connected = false;
    lane.leave("qd:unwatch", topic);
    socket.connected = true;
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([]);
  });

  it("leaves the server with what is held, whatever the order", () => {
    // A linear congruential generator, so a failing order fails again.
    let seed = 7;
    const random = (below: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * below);
    };
    const ids = Array.from({ length: 20 }, (_, index) => `r${index}`);
    for (let run = 0; run < 200; run += 1) {
      const { lane, sent, backOff } = laneOf();
      const held = new Set<string>();
      const rooms = new Set<string>();
      const wasted: string[] = [];
      let read = 0;
      /** The server reads the next frames, in the order they were sent. */
      const serve = (count: number): void => {
        for (const { event, frame, ack } of sent.slice(read, read + count)) {
          read += 1;
          for (const id of (frame as { readonly ids: readonly string[] }).ids) {
            if (event === "qd:sub") {
              rooms.add(id);
            } else if (!rooms.delete(id)) {
              wasted.push(id);
            }
          }
          ack?.(null, { ok: true });
        }
      };
      for (let step = 0; step < 150; step += 1) {
        const some = ids.filter(() => random(6) === 0);
        const kind = random(10);
        if (kind < 4) {
          const added = some.filter((id) => !held.has(id));
          if (added.length > 0) {
            lane.send("qd:sub", { s: "tasks", ids: added }, () => undefined);
          }
          added.forEach((id) => held.add(id));
        } else if (kind < 8) {
          const left = some.filter((id) => held.delete(id));
          lane.leave("qd:unsub", { s: "tasks", ids: left });
        } else if (kind === 8) {
          serve(random(4));
        } else {
          backOff(random(50));
          vi.advanceTimersByTime(random(40));
        }
      }
      while (lane.waiting() > 0 || read < sent.length) {
        serve(1);
        vi.advanceTimersByTime(50);
      }
      expect(rooms).toEqual(held);
      expect(wasted).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    }
  });
});
