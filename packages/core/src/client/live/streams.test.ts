// A host-served stream's feed in the stream store (host mode, RFC 0003
// section 12.5), against a host in process: a host that refuses the
// subscribe `RATE_LIMITED` is asked again a little later, the feed loading
// meanwhile, and a scope the server would refuse is refused here, with
// nothing sent. `../host/host.test.ts` runs feeds against a real server.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostMessage } from "../../protocol/envelope";
import { MAX_SCOPE_LENGTH } from "../../protocol/version";
import { registerLocalHost } from "../host/links";
import { createLocalLink } from "../host/local";
import { controlOf, type LinkControl } from "../peer/core";
import { CACHES } from "./__tests__/caches";
import { fakeConnection } from "./__tests__/fakeSocket";
import { feedKey, HOST_RETRY_MS, type StreamTarget } from "./streams";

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

describe.each(CACHES)("over $name", (kind) => {
  /** A connection whose socket hosts `ROOM`, over its in-process link: what its host hears, and how it answers. */
  function hosted() {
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
