// A host-served stream's feed in the stream store (host mode, RFC 0003
// section 12.5), against a host in process: a host that refuses the
// subscribe `RATE_LIMITED` is asked again a little later, the feed loading
// meanwhile, and a scope the server would refuse is refused here, with
// nothing sent. `../host/host.test.ts` runs feeds against a real server.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostMessage } from "../../protocol/envelope";
import { MAX_SCOPE_LENGTH } from "../../protocol/version";
import { tick } from "../../server/__tests__/fixtures";
import { registerLocalHost } from "../host/links";
import { createLocalLink } from "../host/local";
import { controlOf, type LinkControl } from "../peer/core";
import { CACHES } from "./__tests__/caches";
import { fakeConnection } from "./__tests__/fakeSocket";
import { feedKey, HOST_RETRY_MS, type StreamStore, type StreamTarget } from "./streams";

const ROOM = "world:1";

const target: StreamTarget = {
  service: "gameService",
  stream: "world",
  scoped: true,
  host: () => ROOM,
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * Calls `refresh` `times` times from inside a listener, at the next change of
 * the feed only; returns how many of them have resolved.
 */
function refreshOnce(streams: StreamStore, key: string, times = 1): () => number {
  let resolved = 0;
  const count = (): void => {
    resolved += 1;
  };
  const stop = streams.listen(key, () => {
    stop();
    for (let asked = 0; asked < times; asked += 1) {
      void streams.refresh(key).then(count);
    }
  });
  return () => resolved;
}

describe.each(CACHES)("over $name", (kind) => {
  /** A connection whose socket hosts `ROOM`, over its in-process link: what its host hears, and how it answers (`answer`: at once, before the subscribe returns). */
  function hosted(answer?: (message: HostMessage) => HostMessage | undefined) {
    const fake = fakeConnection();
    (fake.connection.socket as { id?: string }).id = "socket-ada";
    const live = kind.make().open(fake.connection);
    const heard: HostMessage[] = [];
    let host: LinkControl | undefined;
    registerLocalHost(
      fake.connection,
      ROOM,
      (link) => {
        host = controlOf(link);
        host?.on((message) => {
          heard.push(message);
          const reply = answer?.(message);
          if (reply !== undefined) {
            host?.send("rel", reply);
          }
        });
      },
      { createLink: createLocalLink, controlOf },
    );
    fake.deliver("qd:host", [ROOM, "socket-ada"]);
    const send = (message: HostMessage): void => {
      host?.send("rel", message);
    };
    return { live, heard, send };
  }

  describe("a host-served feed", () => {
    it("asks a host that refused it RATE_LIMITED again a little later, loading meanwhile", () => {
      vi.useFakeTimers();
      const { live, heard, send } = hosted();
      live.streams.hold(target, "w1", 10);
      expect(heard).toEqual([[4, "gameService", "world", "w1"]]);
      const error = {
        code: "RATE_LIMITED",
        message: "A peer subscribes at most 50 times a second",
      } as const;
      send([8, "gameService", "world", "w1", error]);
      const key = feedKey("gameService", "world", "w1");
      expect(live.streams.state(key)).toMatchObject({ isLoading: true, error: null });
      vi.advanceTimersByTime(HOST_RETRY_MS - 1);
      expect(heard).toHaveLength(1);
      vi.advanceTimersByTime(HOST_RETRY_MS / 2 + 1);
      expect(heard.slice(1)).toEqual([
        [5, "gameService", "world", "w1"],
        [4, "gameService", "world", "w1"],
      ]);
      send([6, "gameService", "world", "w1", [{ tick: 1 }], true]);
      expect(live.streams.state(key)).toMatchObject({
        items: [{ tick: 1 }],
        isLoading: false,
        error: null,
      });
    });

    it("refuses a scope the server would refuse, VALIDATION, and sends the host nothing", () => {
      const { live, heard } = hosted();
      const scope = "s".repeat(MAX_SCOPE_LENGTH + 1);
      live.streams.hold(target, scope, 10);
      expect(live.streams.state(feedKey("gameService", "world", scope))).toMatchObject({
        items: [],
        isLoading: false,
        error: expect.objectContaining({ code: "VALIDATION" }),
      });
      expect(heard).toEqual([]);
    });

    it("retries a host-served feed on non-final refusals while keeping its items, and stops on final refusals", () => {
      vi.useFakeTimers();
      vi.spyOn(Math, "random").mockReturnValue(0.5);
      const { live, heard, send } = hosted();
      const release = live.streams.hold(target, "w1", 10);
      const key = feedKey("gameService", "world", "w1");
      send([6, "gameService", "world", "w1", [{ tick: 1 }], true]);
      expect(live.streams.state(key)).toMatchObject({
        items: [{ tick: 1 }],
        isLoading: false,
        error: null,
      });

      send([8, "gameService", "world", "w1", { code: "INTERNAL", message: "Host recovering" }]);
      expect(live.streams.state(key)).toMatchObject({
        items: [{ tick: 1 }],
        isLoading: false,
        error: { code: "INTERNAL" },
      });
      vi.advanceTimersByTime(999);
      expect(heard).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(heard.slice(1)).toEqual([
        [5, "gameService", "world", "w1"],
        [4, "gameService", "world", "w1"],
      ]);
      send([6, "gameService", "world", "w1", [{ tick: 2 }], true]);
      expect(live.streams.state(key)).toMatchObject({
        items: [{ tick: 2 }],
        isLoading: false,
        error: null,
      });

      send([8, "gameService", "world", "w1", { code: "FORBIDDEN", message: "No" }]);
      expect(live.streams.state(key)).toMatchObject({
        items: [],
        isLoading: false,
        error: { code: "FORBIDDEN" },
      });
      vi.advanceTimersByTime(60_000);
      expect(heard).toHaveLength(3);

      // A seed or final refusal arriving before a pending retry fires cancels the retry timer.
      send([8, "gameService", "world", "w1", { code: "INTERNAL", message: "Busy" }]);
      send([6, "gameService", "world", "w1", [{ tick: 3 }], true]);
      vi.advanceTimersByTime(5_000);
      expect(heard).toHaveLength(3);
      send([8, "gameService", "world", "w1", { code: "INTERNAL", message: "Busy" }]);
      send([8, "gameService", "world", "w1", { code: "FORBIDDEN", message: "No" }]);
      vi.advanceTimersByTime(5_000);
      expect(heard).toHaveLength(3);
      release();
    });

    it("refresh() asks for a new seed, which nothing sent before it follows", async () => {
      const { live, heard, send } = hosted();
      const release = live.streams.hold(target, "w1", 10);
      const key = feedKey("gameService", "world", "w1");
      const ticks = (): unknown => live.streams.state(key).items;
      send([6, "gameService", "world", "w1", [{ tick: 1 }], true]);
      let refreshed = 0;
      const refresh = (): void => {
        void live.streams.refresh(key).then(() => {
          refreshed += 1;
        });
      };
      refresh();
      expect(heard.slice(1)).toEqual([
        [5, "gameService", "world", "w1"],
        [4, "gameService", "world", "w1"],
      ]);
      // Sent before the host heard of it: shown until the seed, which has it already.
      send([7, "gameService", "world", "w1", { tick: 2 }]);
      expect(ticks()).toEqual([{ tick: 1 }, { tick: 2 }]);
      // Asked for while the first is unanswered: once more after it.
      refresh();
      expect(heard).toHaveLength(3);
      send([6, "gameService", "world", "w1", [{ tick: 1 }], false]);
      send([6, "gameService", "world", "w1", [{ tick: 2 }], true]);
      await tick();
      expect(ticks()).toEqual([{ tick: 1 }, { tick: 2 }]);
      expect([heard.length, refreshed]).toEqual([5, 1]);
      send([8, "gameService", "world", "w1", { code: "FORBIDDEN", message: "No" }]);
      await tick();
      expect(live.streams.state(key)).toMatchObject({ items: [], error: { code: "FORBIDDEN" } });
      expect([heard.length, refreshed]).toEqual([5, 2]);
      release();
    });

    it.each([
      ["a seed", [6, "gameService", "world", "w1", [{ tick: 1 }], true]],
      ["a final refusal", [8, "gameService", "world", "w1", { code: "FORBIDDEN", message: "No" }]],
      ["a refusal to retry", [8, "gameService", "world", "w1", { code: "INTERNAL", message: "" }]],
    ] as [string, HostMessage][])(
      "refresh() from a listener that hears %s waits for its own seed",
      async (_name, first) => {
        vi.useFakeTimers();
        const { live, heard, send } = hosted();
        const key = feedKey("gameService", "world", "w1");
        live.streams.hold(target, "w1", 10);
        const refreshed = refreshOnce(live.streams, key);
        send(first);
        await vi.advanceTimersByTimeAsync(5_000);
        expect([heard.length, refreshed()]).toEqual([3, 0]);
        send([6, "gameService", "world", "w1", [{ tick: 2 }], true]);
        await vi.advanceTimersByTimeAsync(5_000);
        expect([heard.length, refreshed()]).toEqual([3, 1]);
        expect(live.streams.state(key)).toMatchObject({ items: [{ tick: 2 }], error: null });
      },
    );

    describe("seeded before its subscribe returns", () => {
      const key = feedKey("gameService", "world", "w1");
      const seedAtOnce = (message: HostMessage): HostMessage | undefined =>
        message[0] === 4 ? [6, "gameService", "world", "w1", [{ tick: 1 }], true] : undefined;

      it("unsubscribes when let go of, also after a listener's refresh() at that seed", async () => {
        const { live, heard } = hosted(seedAtOnce);
        const refreshed = refreshOnce(live.streams, key);
        const release = live.streams.hold(target, "w1", 10);
        await tick();
        expect(refreshed()).toBe(1);
        expect(live.streams.state(key)).toMatchObject({ items: [{ tick: 1 }], isLoading: false });
        expect(heard).toEqual([
          [4, "gameService", "world", "w1"],
          [4, "gameService", "world", "w1"],
        ]);
        release();
        await tick();
        expect(heard.slice(2)).toEqual([[5, "gameService", "world", "w1"]]);
      });

      it("unsubscribes when a listener lets go of its last holder at that seed", async () => {
        const { live, heard } = hosted(seedAtOnce);
        const release = live.streams.hold(target, "w1", 10);
        const stop = live.streams.listen(key, () => {
          stop();
          release();
        });
        void live.streams.refresh(key);
        await tick();
        expect(heard.at(-1)).toEqual([5, "gameService", "world", "w1"]);
      });

      it("unsubscribes when a listener stops the streams at that seed", () => {
        const { live, heard } = hosted(seedAtOnce);
        const stop = live.streams.listen(key, () => {
          stop();
          live.streams.stop();
        });
        live.streams.hold(target, "w1", 10);
        expect(heard).toEqual([
          [4, "gameService", "world", "w1"],
          [5, "gameService", "world", "w1"],
        ]);
      });
    });
  });

  describe("refresh() of a server-served feed", () => {
    const ticker: StreamTarget = { service: "chatService", stream: "ticker", scoped: true };
    const key = feedKey("chatService", "ticker", "lobby");
    const frame = { s: "chatService", stream: "ticker", scope: "lobby" };

    /** A feed with the seed `[1]`, and `refresh`, which returns whether it has resolved. */
    function held() {
      const fake = fakeConnection();
      const live = kind.make().open(fake.connection);
      const release = live.streams.hold(ticker, "lobby", 10);
      fake.answer("qd:stream:sub", 0, { ok: true, seed: [1] });
      return {
        fake,
        live,
        release,
        items: () => live.streams.state(key).items,
        push: (item: number) => {
          fake.deliver("qd:stream", ["chatService", "ticker", "lobby", item]);
        },
        refresh: (): (() => boolean) => {
          let resolved = false;
          void live.streams.refresh(key).then(() => {
            resolved = true;
          });
          return () => resolved;
        },
      };
    }

    it("shows every item once: those sent before the seed are in it, those sent after follow it", async () => {
      const { fake, items, push, refresh } = held();
      const refreshed = refresh();
      expect(fake.emitted.slice(1).map((sent) => [sent.event, sent.frame])).toEqual([
        ["qd:stream:unsub", frame],
        ["qd:stream:sub", frame],
      ]);
      push(2);
      expect(items()).toEqual([1, 2]);
      fake.answer("qd:stream:unsub", 0, { ok: true });
      push(3);
      await tick();
      expect([items(), refreshed()]).toEqual([[1, 2], false]);
      fake.answer("qd:stream:sub", 1, { ok: true, seed: [1, 2] });
      await tick();
      expect([items(), refreshed()]).toEqual([[1, 2, 3], true]);
      push(4);
      expect(items()).toEqual([1, 2, 3, 4]);
    });

    it("sends nothing while a subscribe is unanswered, and one more after it for everyone who asked", async () => {
      const { fake, items, refresh } = held();
      const first = refresh();
      const others = [refresh(), refresh()];
      expect(fake.sent("qd:stream:sub")).toHaveLength(2);
      fake.answer("qd:stream:sub", 1, { ok: true, seed: [2] });
      await tick();
      expect([first(), ...others.map((other) => other())]).toEqual([true, false, false]);
      expect(fake.sent("qd:stream:sub")).toHaveLength(3);
      fake.answer("qd:stream:sub", 2, { ok: true, seed: [3] });
      await tick();
      expect([items(), ...others.map((other) => other())]).toEqual([[3], true, true]);
      expect(fake.sent("qd:stream:sub")).toHaveLength(3);
    });

    it("resolves when the feed is let go of, or its access revoked, and asks no more", async () => {
      const gone = held();
      const letGo = [gone.refresh(), gone.refresh()];
      gone.release();
      await tick();
      await tick();
      expect(letGo.map((each) => each())).toEqual([true, true]);
      gone.fake.answer("qd:stream:sub", 1, { ok: true, seed: [2] });
      expect(gone.fake.sent("qd:stream:sub")).toHaveLength(2);

      const revoked = held();
      const refreshed = revoked.refresh();
      revoked.live.streams.revoked("chatService", "ticker", "lobby");
      await tick();
      expect(refreshed()).toBe(true);
      revoked.fake.answer("qd:stream:sub", 1, { ok: true, seed: [2] });
      expect(revoked.live.streams.state(key)).toMatchObject({
        items: [],
        error: { code: "FORBIDDEN" },
      });
    });

    it("asks at once after a refusal that waits to be tried again, which it takes the place of", async () => {
      vi.useFakeTimers();
      const { fake, items, refresh } = held();
      void refresh();
      const busy = { ok: false, e: { code: "INTERNAL", message: "Busy" } };
      fake.answer("qd:stream:sub", 1, busy);
      expect(vi.getTimerCount()).toBe(1);
      const refreshed = refresh();
      expect([fake.sent("qd:stream:sub").length, vi.getTimerCount()]).toEqual([3, 0]);
      fake.answer("qd:stream:sub", 2, { ok: true, seed: [5] });
      await vi.advanceTimersByTimeAsync(0);
      expect([items(), refreshed()]).toEqual([[5], true]);
    });

    it.each([
      ["a seed", { ok: true, seed: [2] }],
      ["a final refusal", { ok: false, e: { code: "FORBIDDEN", message: "No" } }],
      ["a refusal to retry", { ok: false, e: { code: "INTERNAL", message: "Busy" } }],
    ])("asked by a listener that hears %s, waits for its own seed", async (_name, first) => {
      vi.useFakeTimers();
      const { fake, live, items, refresh } = held();
      const before = refresh();
      const refreshed = refreshOnce(live.streams, key);
      fake.answer("qd:stream:sub", 1, first);
      await vi.advanceTimersByTimeAsync(5_000);
      expect([before(), refreshed(), fake.sent("qd:stream:sub").length]).toEqual([true, 0, 3]);
      fake.answer("qd:stream:sub", 2, { ok: true, seed: [3] });
      await vi.advanceTimersByTimeAsync(5_000);
      expect([items(), refreshed(), fake.sent("qd:stream:sub").length]).toEqual([[3], 1, 3]);
    });

    it("asked by a listener that hears of a revocation, waits for its own seed", async () => {
      const { fake, live, items } = held();
      const refreshed = refreshOnce(live.streams, key);
      live.streams.revoked("chatService", "ticker", "lobby");
      await tick();
      expect([fake.sent("qd:stream:sub").length, refreshed()]).toEqual([2, 0]);
      fake.answer("qd:stream:sub", 1, { ok: true, seed: [2] });
      await tick();
      expect([items(), refreshed()]).toEqual([[2], 1]);
    });

    it("asked twice by one listener, sends one subscribe now and one after its answer", async () => {
      const { fake, live } = held();
      void live.streams.refresh(key);
      const refreshed = refreshOnce(live.streams, key, 2);
      fake.answer("qd:stream:sub", 1, { ok: true, seed: [2] });
      await tick();
      expect([fake.sent("qd:stream:sub").length, refreshed()]).toEqual([3, 0]);
      fake.answer("qd:stream:sub", 2, { ok: true, seed: [3] });
      await tick();
      expect([fake.sent("qd:stream:sub").length, refreshed()]).toEqual([4, 1]);
      fake.answer("qd:stream:sub", 3, { ok: true, seed: [4] });
      await tick();
      expect([fake.sent("qd:stream:sub").length, refreshed()]).toEqual([4, 2]);
    });
  });

  describe("a server-served feed on transient refusals", () => {
    const serverTarget: StreamTarget = {
      service: "chatService",
      stream: "ticker",
      scoped: true,
    };

    it("preserves items and retries with 1 s -> 3 s -> 10 s -> 30 s backoff, honoring retryAfterMs, until recovery", () => {
      vi.useFakeTimers();
      vi.spyOn(Math, "random").mockReturnValue(0.5);
      const fake = fakeConnection();
      const live = kind.make().open(fake.connection);
      const key = feedKey("chatService", "ticker", "lobby");
      const release = live.streams.hold(serverTarget, "lobby", 10);
      fake.answer("qd:stream:sub", 0, { ok: true, seed: [{ n: 1 }] });
      expect(live.streams.state(key)).toMatchObject({
        items: [{ n: 1 }],
        isLoading: false,
        error: null,
      });

      fake.disconnect();
      fake.reconnect();
      expect(fake.sent("qd:stream:sub")).toHaveLength(2);
      fake.answer("qd:stream:sub", 1, {
        ok: false,
        e: { code: "INTERNAL", message: "Internal error" },
      });
      expect(live.streams.state(key)).toMatchObject({
        items: [{ n: 1 }],
        isLoading: false,
        error: { code: "INTERNAL" },
      });

      for (const [sentIndex, delay] of [
        [2, 1_000],
        [3, 3_000],
        [4, 10_000],
        [5, 30_000],
      ] as const) {
        vi.advanceTimersByTime(delay - 1);
        expect(fake.sent("qd:stream:sub")).toHaveLength(sentIndex);
        vi.advanceTimersByTime(1);
        expect(fake.sent("qd:stream:sub")).toHaveLength(sentIndex + 1);
        fake.answer("qd:stream:sub", sentIndex, {
          ok: false,
          e: { code: "TIMEOUT", message: "Busy" },
        });
      }
      vi.advanceTimersByTime(30_000);
      expect(fake.sent("qd:stream:sub")).toHaveLength(7);
      fake.answer("qd:stream:sub", 6, {
        ok: false,
        e: { code: "TIMEOUT", message: "Later", data: { retryAfterMs: 40_000 } },
      });
      vi.advanceTimersByTime(39_999);
      expect(fake.sent("qd:stream:sub")).toHaveLength(7);
      vi.advanceTimersByTime(1);
      expect(fake.sent("qd:stream:sub")).toHaveLength(8);
      fake.answer("qd:stream:sub", 7, { ok: true, seed: [{ n: 1 }, { n: 2 }] });
      expect(live.streams.state(key)).toMatchObject({
        items: [{ n: 1 }, { n: 2 }],
        isLoading: false,
        error: null,
      });
      fake.deliver("qd:stream", ["chatService", "ticker", "lobby", { n: 3 }]);
      expect(live.streams.state(key).items).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
      release();
      vi.advanceTimersByTime(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("does not retry final refusals and cancels retry timers on release or close", () => {
      vi.useFakeTimers();
      vi.spyOn(Math, "random").mockReturnValue(0.5);
      for (const code of ["FORBIDDEN", "NOT_FOUND", "VALIDATION", "UNAUTHENTICATED"] as const) {
        const fake = fakeConnection();
        const live = kind.make().open(fake.connection);
        const key = feedKey("chatService", "ticker", "lobby");
        const release = live.streams.hold(serverTarget, "lobby", 10);
        fake.answer("qd:stream:sub", 0, { ok: false, e: { code, message: code } });
        expect(live.streams.state(key)).toMatchObject({
          items: [],
          isLoading: false,
          error: { code },
        });
        vi.advanceTimersByTime(60_000);
        expect(fake.sent("qd:stream:sub")).toHaveLength(1);
        release();
        vi.advanceTimersByTime(1);
      }

      // Close cancels pending retry timers.
      const fake = fakeConnection();
      const live = kind.make().open(fake.connection);
      live.streams.hold(serverTarget, "lobby", 10);
      fake.answer("qd:stream:sub", 0, { ok: false, e: { code: "INTERNAL", message: "Down" } });
      expect(vi.getTimerCount()).toBe(1);
      fake.close();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
