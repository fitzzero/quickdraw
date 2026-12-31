// `waysToSignIn` with the clock of the test and a server that answers late, wrongly or not at all. It has a file of its own,
// since a real server's sockets would leave timers on that clock. Against the kit's routes: `auth.test.ts`.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waysToSignIn } from "./auth";

describe("waysToSignIn", () => {
  const API = { apiUrl: "https://api.example.com" };
  const GOOGLE = { id: "google", name: "Google", kind: "oauth" };
  const listOf = (...providers: unknown[]) => new Response(JSON.stringify({ providers }));

  /** Answers one request after the other; `undefined` is a server that says nothing until the request ends. */
  function stubServer(...answers: (Response | Error | undefined)[]) {
    const requests: number[] = [];
    vi.stubGlobal("fetch", (_url: string, { signal }: RequestInit) => {
      requests.push(Date.now());
      const answer = answers.shift();
      return new Promise((resolve, reject) => {
        signal?.addEventListener("abort", () => {
          reject(new DOMException("This operation was aborted", "AbortError"));
        });
        if (answer instanceof Response) {
          resolve(answer);
        } else if (answer !== undefined) {
          reject(answer);
        }
      });
    });
    return requests;
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("lists what needs a button of its own", async () => {
    stubServer(listOf(GOOGLE));
    expect(await waysToSignIn(API)).toEqual({
      all: [GOOGLE],
      oauth: [GOOGLE],
      hasDemo: false,
      hasGuest: false,
    });
  });

  it.each([
    ["the server can't be reached", new TypeError("fetch failed"), 1000],
    ["it refuses", new Response("", { status: 503 }), 1000],
    ["it says nothing for 8 seconds", undefined, 9000],
  ])("asks once more after a second when %s", async (_, answer, after) => {
    const requests = stubServer(answer, listOf(GOOGLE));
    const ways = waysToSignIn(API);
    await vi.advanceTimersByTimeAsync(after);
    expect((await ways)?.oauth).toEqual([GOOGLE]);
    expect((requests[1] ?? 0) - (requests[0] ?? 0)).toBe(after);
  });

  it("has nothing to say, and doesn't reject, when no attempt gets an answer", async () => {
    const requests = stubServer();
    const ways = waysToSignIn({ ...API, timeoutMs: 100, retries: 2, retryDelayMs: 50 });
    await vi.advanceTimersByTimeAsync(400);
    expect(await ways).toBeUndefined();
    expect(requests).toHaveLength(3);
  });

  it("ends at once when the page has gone: before it asks, while it does, and between two attempts", async () => {
    const requests = stubServer(undefined, new TypeError("fetch failed"));
    expect(await waysToSignIn({ ...API, signal: AbortSignal.abort() })).toBeUndefined();
    expect(requests).toHaveLength(0);
    for (const asked of [1, 2]) {
      const page = new AbortController();
      const ways = waysToSignIn({ ...API, signal: page.signal });
      await vi.advanceTimersByTimeAsync(10);
      page.abort();
      expect(await ways).toBeUndefined();
      expect(requests).toHaveLength(asked);
    }
  });

  it.each([
    ...[0, -1, Number.NaN, Infinity, 2 ** 31].map((timeoutMs) => ({ timeoutMs })),
    ...[-1, Number.NaN, Infinity, 2 ** 31].map((retryDelayMs) => ({ retryDelayMs })),
    ...[-1, 0.5, Number.NaN, Infinity].map((retries) => ({ retries })),
  ])("rejects for %o before it asks, also when the page has gone", async (wrong) => {
    const requests = stubServer();
    const message = `waysToSignIn: ${Object.keys(wrong).join()} must be`;
    for (const page of [{}, { signal: AbortSignal.abort() }]) {
      const ways = waysToSignIn({ ...API, ...page, ...wrong });
      await expect(ways).rejects.toThrow(TypeError);
      await expect(ways).rejects.toThrow(message);
    }
    expect(requests).toHaveLength(0);
  });

  it("asks again at once with a delay of 0, and never with 0 retries", async () => {
    const requests = stubServer(new TypeError("fetch failed"), listOf(GOOGLE));
    const ways = waysToSignIn({ ...API, retryDelayMs: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect((await ways)?.oauth).toEqual([GOOGLE]);
    stubServer(new TypeError("fetch failed"));
    expect(await waysToSignIn({ ...API, retries: 0 })).toBeUndefined();
    expect(requests).toHaveLength(2);
  });

  it("rejects for options that no server has", async () => {
    await expect(waysToSignIn({ ...API, basePath: "auth" })).rejects.toThrow(TypeError);
  });
});
