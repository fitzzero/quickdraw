// What a browser gets that somebody has switched on a moment ago, with the
// clock of the test. What Google's push service does to such a one was seen on
// the real one; through a server, `start.test.ts` has it once.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNewcomers } from "./newcomers";
import { PushRefusedError, type PushTransport } from "./transport";

const browserAt = (endpoint: string) => ({ endpoint, keys: { p256dh: "key", auth: "secret" } });
const LAPTOP = browserAt("https://fcm.googleapis.com/fcm/send/laptop");
const PHONE = browserAt("https://fcm.googleapis.com/fcm/send/phone");
const TABLET = browserAt("https://web.push.apple.com/tablet");

const NOT_YET = "The push service doesn't know the new browser yet";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

/** A push service that refuses with each of `statuses` in turn, and then takes all. */
function pushService(...statuses: number[]) {
  const began = Date.now();
  /** When it was asked, in milliseconds. */
  const asked: number[] = [];
  const send: PushTransport = async () => {
    asked.push(Date.now() - began);
    const status = statuses.shift();
    return status === undefined
      ? await Promise.resolve()
      : await Promise.reject(new PushRefusedError(status));
  };
  return { asked, send };
}

/** What came of it: `"sent"`, or the error's message. */
const outcomeOf = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => "sent",
    (error: unknown) => (error as Error).message,
  );

describe("a push to a new browser", () => {
  it("waits until the browser is two seconds old, and no other one does", async () => {
    const newcomers = createNewcomers();
    const { asked, send } = pushService();
    const patient = newcomers.patient(send);
    newcomers.add(LAPTOP.endpoint);
    await vi.advanceTimersByTimeAsync(500);
    newcomers.add(PHONE.endpoint);
    const pushes = [LAPTOP, PHONE, TABLET].map((browser) => patient(browser, "{}"));
    await vi.advanceTimersByTimeAsync(1499);
    expect(asked).toEqual([500]);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toEqual([500, 2000]);
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all(pushes);
    expect(asked).toEqual([500, 2000, 2500]);
    await patient(LAPTOP, "{}");
    expect(asked).toEqual([500, 2000, 2500, 2500]);
  });

  it.each([
    [[410], [2000, 3000], "sent"],
    [[404, 410, 410], [2000, 3000, 4000, 5000], "sent"],
    [[410, 410, 410, 410], [2000, 3000, 4000, 5000], NOT_YET],
    [[410, 503], [2000, 3000], "The push service answered 503"],
  ])("goes out again when it hears gone: %j", async (statuses, when, outcome) => {
    const newcomers = createNewcomers();
    newcomers.add(LAPTOP.endpoint);
    const { asked, send } = pushService(...statuses);
    const push = outcomeOf(newcomers.patient(send)(LAPTOP, "{}"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await push).toBe(outcome);
    expect(asked).toEqual(when);
  });

  it("is one to any other browser after a minute, and again when it's switched on again", async () => {
    const newcomers = createNewcomers();
    const { send } = pushService(410, 410, 410);
    const patient = newcomers.patient(send);
    newcomers.add(LAPTOP.endpoint);
    newcomers.add(PHONE.endpoint);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await outcomeOf(patient(LAPTOP, "{}"))).toBe("The push service answered 410");
    newcomers.add(LAPTOP.endpoint);
    expect(await outcomeOf(patient(PHONE, "{}"))).toBe("The push service answered 410");
    const again = outcomeOf(patient(LAPTOP, "{}"));
    await vi.advanceTimersByTimeAsync(3000);
    expect(await again).toBe("sent");
  });

  it("waits for nothing once the server ends, and the browser isn't forgotten then either", async () => {
    const newcomers = createNewcomers();
    const { asked, send } = pushService(410);
    const patient = newcomers.patient(send);
    newcomers.add(LAPTOP.endpoint);
    const push = outcomeOf(patient(LAPTOP, "{}"));
    newcomers.end();
    expect(await push).toBe(NOT_YET);
    expect(await outcomeOf(patient(LAPTOP, "{}"))).toBe("sent");
    expect(asked).toEqual([0, 0]);
  });
});
