// A test's pages, over windows that only say what was asked of them. The
// real ones are in `index.test.ts`.

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createPageOpener, launchOptionsFor, type PageOpenerOptions } from "./open";

/** A browser window that nobody sees. */
class FakeWindow extends EventEmitter {
  public readonly calls: unknown[] = [];
  public tell: (refusal: string) => void = () => undefined;
  private readonly page = {
    goto: (url: string) => this.say("goto", url),
    unrouteAll: (options: unknown) => this.say("unrouteAll", options),
  };

  public addCookies = (cookies: unknown): Promise<void> => this.say("addCookies", cookies);
  public addInitScript = (): Promise<void> => this.say("addInitScript");
  public newPage = (): Promise<unknown> => Promise.resolve(this.page);
  public pages = (): unknown[] => [this.page];
  public close = (): Promise<void> => this.say("close");
  public exposeBinding = (_name: string, tell: (source: null, refusal: string) => void): void => {
    this.tell = (refusal) => {
      tell(null, refusal);
    };
  };

  public logs(type: string, text: string): void {
    this.emit("console", { type: () => type, text: () => text });
  }
  public throws(message: string): void {
    this.emit("weberror", { error: () => new Error(message) });
  }
  private say(...call: unknown[]): Promise<void> {
    this.calls.push(call);
    return Promise.resolve();
  }
}

function opener(apiUrl = "http://localhost:4000") {
  const windows: FakeWindow[] = [];
  const check = vi.fn();
  const pages = createPageOpener({
    browser: {
      newContext: () => {
        const window = new FakeWindow();
        windows.push(window);
        return Promise.resolve(window);
      },
    } as unknown as PageOpenerOptions["browser"],
    server: { sessionFor: (who) => Promise.resolve(`session of ${String(who)}`) },
    webUrl: "http://localhost:3000",
    apiUrl,
    check,
  });
  /** Opens a page, and gives its window. */
  const open = async (...args: Parameters<typeof pages.open>): Promise<FakeWindow> => {
    await pages.open(...args);
    return windows.at(-1) as FakeWindow;
  };
  return { open, finish: pages.finish, check };
}

const cookie = (domain: string) => ({
  name: "session",
  value: "session of ada",
  domain,
  path: "/",
  httpOnly: true,
  sameSite: "Lax",
});

describe("a page", () => {
  it("is in a window of its own, for somebody who is signed in, and closes in the end", async () => {
    const { open, finish } = opener();
    const ada = await open("ada", "/tasks?done=1");
    const visitor = await open(null, "/");
    await finish();
    const end = [["unrouteAll", { behavior: "ignoreErrors" }], ["close"]];
    expect(ada.calls).toEqual([
      ["addCookies", [cookie("localhost")]],
      ["addInitScript"],
      ["goto", "http://localhost:3000/tasks?done=1"],
      ...end,
    ]);
    expect(visitor.calls).toEqual([["addInitScript"], ["goto", "http://localhost:3000/"], ...end]);
  });

  it("is signed in where the API is, too", async () => {
    const { open } = opener("http://api.localhost:4000");
    const { calls } = await open("ada", "/");
    expect(calls[0]).toEqual(["addCookies", [cookie("localhost"), cookie("api.localhost")]]);
  });

  it("fails its test by every error, and by what its policy refuses, once", async () => {
    const { open, finish, check } = opener();
    const window = await open("ada", "/");
    window.throws("broke");
    window.logs("error", "complained");
    window.tell("refused");
    window.tell("refused");
    await finish();
    expect(check.mock.calls).toEqual([[["broke", "complained", "refused"], []]]);
  });

  it("is empty without a path, and signed in and heard already", async () => {
    const { open, finish, check } = opener();
    const window = await open("ada");
    expect(window.calls).toEqual([["addCookies", [cookie("localhost")]], ["addInitScript"]]);
    window.throws("broke");
    (await open("ada", undefined, "expected")).throws("as expected");
    await finish();
    expect(check.mock.calls).toEqual([[["broke"], []]]);
  });

  it("may log what is no error of its own", async () => {
    const { open, finish, check } = opener();
    const window = await open("ada", "/");
    window.logs("warning", "a warning");
    window.logs("error", "Failed to load resource: net::ERR_CONNECTION_REFUSED");
    window.logs("error", "WebSocket connection to 'ws://localhost:4000' failed");
    window.logs("error", "WebSocket is already in CLOSING or CLOSED state.");
    window.logs("error", `Executing inline script violates the following Content Security Policy`);
    await finish();
    expect(check.mock.calls).toEqual([[[], []]]);
  });

  it("has to log what the test expects, and nothing else", async () => {
    const { open, finish, check } = opener();
    (await open("ada", "/", "broke")).throws("It broke here");
    const other = await open("ada", "/", { expectError: "never said" });
    other.throws("It broke here");
    await finish();
    expect(check.mock.calls).toEqual([[["It broke here"], ["never said"]]]);
  });
});

describe("launchOptionsFor", () => {
  it("leads the browser from the API's address to the worker's server", () => {
    const options = { headless: true, args: ["--mute-audio"] };
    const rule = (apiUrl: string): unknown =>
      launchOptionsFor("chromium", options, { apiUrl, port: 23_456 });
    expect(rule("http://localhost:4000")).toEqual({
      headless: true,
      args: ["--mute-audio", "--host-resolver-rules=MAP localhost:4000 127.0.0.1:23456"],
    });
    expect(rule("http://localhost")).toMatchObject({
      args: ["--mute-audio", "--host-resolver-rules=MAP localhost:80 127.0.0.1:23456"],
    });
  });

  it.each(["firefox", "webkit"])("refuses %s, which can't be led there", (name) => {
    const server = { apiUrl: "http://localhost:4000", port: 1 };
    expect(() => launchOptionsFor(name, {}, server)).toThrow(`not in ${name}`);
  });
});
