// Browsers in which somebody has switched notifications on a moment ago. A push
// service gives out an address before all of it knows that address. Google's
// loses a push that comes within the first second, and for some seconds more it
// says to every other one that there is no such browser (410), also when it has
// just taken one. So a push to a new browser waits until it's two seconds old,
// and goes out again when it hears "gone". That answer makes nobody forget the
// browser while it's new: the switch on the page would go on saying "on".
//
// Each server remembers its own new browsers, in memory and for a minute. One
// server needs no more. Of several nodes, only the one that stored a browser
// knows that it's new. While the person has a page open, no other node sends
// to them, unless a message goes out all the same (`evenWhenOpen`). But
// somebody can switch notifications on and close the page at once, or their
// service worker brings a new address with no page open. A push from another
// node within the first seconds can then get lost, or hear "gone", and that
// node forgets the browser. Its next visit to the page with the switch stores
// it again (`tellServer` in `../../../client/pushOf.ts`).

import { settingsOf } from "../../dispatcher";
import type { PipelineSettings } from "../../pipeline/settings";
import type { PushSource } from "./send";
import { isGone, type PushTransport } from "./transport";

/** How long a browser counts as new, in milliseconds. */
const NEW_MS = 60_000;

/** How old it has to be for the first push. */
const SETTLES_MS = 2000;

/** How often a push goes out while the answer is "gone", and how long after the one before. */
const TRIES = 4;
const AGAIN_MS = 1000;

/** The new browsers of one server. */
export interface Newcomers {
  /** The browser at `endpoint` is new here, or was somebody else's. */
  add(endpoint: string): void;
  /** `send`, with the patience that a new browser needs. */
  patient(send: PushTransport): PushTransport;
  /** Ends every wait, and no push waits from then on. */
  end(): void;
}

export function createNewcomers(): Newcomers {
  /** When each was stored, the oldest first. */
  const since = new Map<string, number>();
  const waits = new Set<() => void>();
  let hasEnded = false;

  const ageOf = (endpoint: string): number =>
    performance.now() - (since.get(endpoint) ?? Number.NEGATIVE_INFINITY);
  const wait = async (ms: number): Promise<void> => {
    if (hasEnded) {
      return;
    }
    await new Promise<void>((resolve) => {
      const wake = (): void => {
        clearTimeout(timer);
        waits.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      waits.add(wake);
    });
  };

  return {
    add(endpoint) {
      for (const old of since.keys()) {
        if (ageOf(old) < NEW_MS) {
          break;
        }
        since.delete(old);
      }
      // Behind all others, also when it was there
      since.delete(endpoint);
      since.set(endpoint, performance.now());
    },
    patient: (send) => async (browser, payload) => {
      const age = ageOf(browser.endpoint);
      if (age >= NEW_MS) {
        return await send(browser, payload);
      }
      if (age < SETTLES_MS) {
        await wait(SETTLES_MS - age);
      }
      for (let tries = 1; ; tries += 1) {
        try {
          return await send(browser, payload);
        } catch (error) {
          if (!isGone(error)) {
            throw error;
          }
          if (tries === TRIES || hasEnded) {
            // No longer one that says "gone", or the browser would be forgotten
            throw new Error("The push service doesn't know the new browser yet", { cause: error });
          }
        }
        await wait(AGAIN_MS);
      }
    },
    end() {
      hasEnded = true;
      for (const wake of waits) {
        wake();
      }
    },
  };
}

const BY_SERVER = new WeakMap<PipelineSettings, Newcomers>();

/** The new browsers of the server that `from` belongs to. */
export function newcomersOf(from: PushSource): Newcomers | undefined {
  const settings = settingsOf(from);
  if (settings === undefined) {
    return undefined;
  }
  const newcomers = BY_SERVER.get(settings) ?? createNewcomers();
  BY_SERVER.set(settings, newcomers);
  return newcomers;
}
