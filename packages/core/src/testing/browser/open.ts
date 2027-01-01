// The pages of a browser test: each in a window of its own, for somebody who
// is signed in, and each fails its test when it logs an error or when the
// browser refuses it something.

import type { Browser, BrowserContext, LaunchOptions } from "playwright/test";
import { SESSION_COOKIE } from "../../server/auth/sessionCookie";
import type { OpenPage, Person } from "./types";

/**
 * What the browser logs about the network by itself, which is no error of the
 * page's: a request that failed, and a send in the moment after the server
 * closed the socket.
 */
const NETWORK_LOG =
  /^(?:Failed to load resource|WebSocket connection to |WebSocket is already in CLOSING or CLOSED state)/;

/** What it logs about a page's policy. It has the whole policy in it, and `hearRefusals` says what happened. */
const POLICY_LOG = /violates the (?:following|document's) Content Security Policy/;

/**
 * A page tells its test what its own policy made the browser refuse. What a
 * policy only reports stops nothing, so it doesn't count.
 */
async function hearRefusals(
  window: BrowserContext,
  hears: (refusal: string) => void,
): Promise<void> {
  const tell = "quickdrawTellsRefusal";
  const known = new Set<string>();
  await window.exposeBinding(tell, (_source, refusal: string) => {
    if (!known.has(refusal)) {
      known.add(refusal);
      hears(refusal);
    }
  });
  await window.addInitScript((name) => {
    addEventListener("securitypolicyviolation", (event) => {
      const { disposition, effectiveDirective, blockedURI, sourceFile, lineNumber } = event;
      const tells: unknown = Reflect.get(globalThis, name);
      if (disposition === "report" || typeof tells !== "function") {
        return;
      }
      const where = `${location.pathname}, ${sourceFile}:${String(lineNumber)}`;
      Reflect.apply(tells, undefined, [
        `Refused by its ${effectiveDirective}: ${blockedURI} (${where})`,
      ]);
    });
  }, tell);
}

/**
 * The web app's build has one address of the API in it, and every worker has a
 * server of its own: its browser is led from the one to the other.
 */
export function launchOptionsFor(
  browserName: string,
  launchOptions: LaunchOptions,
  { apiUrl, port }: { readonly apiUrl: string; readonly port: number },
): LaunchOptions {
  if (browserName !== "chromium") {
    throw new Error(
      `The browser tests run in Chromium, not in ${browserName}: only Chromium can be led from ` +
        `${apiUrl} to the server of its worker`,
    );
  }
  const { hostname, port: named } = new URL(apiUrl);
  // Without its port, the web app at the same host would be led there as well
  const rule = `MAP ${hostname}:${named || "80"} 127.0.0.1:${String(port)}`;
  return {
    ...launchOptions,
    args: [...(launchOptions.args ?? []), `--host-resolver-rules=${rule}`],
  };
}

/** What {@link createPageOpener} works with. */
export interface PageOpenerOptions {
  /** Playwright's: its windows have what the config says under `use`. */
  readonly browser: Pick<Browser, "newContext">;
  readonly server: { sessionFor(who: Person): Promise<string> };
  readonly webUrl: string;
  readonly apiUrl: string;
  /** Hears in the end what went wrong, and what had to and didn't. */
  readonly check: (errors: readonly string[], missing: readonly string[]) => void;
}

/** Opens a test's pages, and closes them in the end. */
export interface PageOpener {
  readonly open: OpenPage;
  readonly finish: () => Promise<void>;
}

export function createPageOpener(options: PageOpenerOptions): PageOpener {
  const { browser, server, webUrl, apiUrl, check } = options;
  const windows: BrowserContext[] = [];
  const errors: string[] = [];
  const missing = new Set<string>();
  // The cookie is the API's. A page's own server may read it too
  const hosts = new Set([webUrl, apiUrl].map((url) => new URL(url).hostname));

  const signIn = async (window: BrowserContext, who: Person): Promise<void> => {
    const value = await server.sessionFor(who);
    await window.addCookies(
      [...hosts].map((domain) => ({
        name: SESSION_COOKIE,
        value,
        domain,
        path: "/",
        httpOnly: true,
        sameSite: "Lax" as const,
      })),
    );
  };

  return {
    open: async (who, path, given = {}) => {
      const { expectError } = typeof given === "string" ? { expectError: given } : given;
      const window = await browser.newContext();
      windows.push(window);
      if (who !== null) {
        await signIn(window, who);
      }
      if (expectError !== undefined) {
        missing.add(expectError);
      }
      const hears = (text: string): void => {
        if (expectError !== undefined && text.includes(expectError)) {
          missing.delete(expectError);
        } else {
          errors.push(text);
        }
      };
      await hearRefusals(window, hears);
      // The window's, so that a page which another one opens is heard too
      window.on("weberror", (error) => {
        hears(error.error().message);
      });
      window.on("console", (message) => {
        const text = message.text();
        if (message.type() === "error" && !NETWORK_LOG.test(text) && !POLICY_LOG.test(text)) {
          hears(text);
        }
      });
      const page = await window.newPage();
      if (path !== undefined) {
        await page.goto(new URL(path, webUrl).href);
      }
      return page;
    },
    finish: async () => {
      for (const window of windows) {
        // What a test's own route still has on its way when that ends is no error
        for (const page of window.pages()) {
          await page.unrouteAll({ behavior: "ignoreErrors" });
        }
        await window.close();
      }
      check(errors, [...missing]);
    },
  };
}
