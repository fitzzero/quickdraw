// `usePush` in a component, over a browser made up for the test and the mock of the typed client: what an app's own component
// test has. The switch itself is `pushOf.test.ts`'s.

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineContract, push, QuickdrawError } from "../index";
import { createMockClient } from "../testing/mock";
import {
  afterEachBrowser,
  pretendBrowser,
  PUBLIC_KEY,
  subscriptionInput,
} from "./__tests__/pretendedBrowser";
import type { PushOptions, PushSnapshot } from "./pushOf";
import { usePush } from "./usePush";

const qd = createMockClient({
  pushService: defineContract("pushService", { methods: { ...push.contract() } }),
});

/** What each render got. */
const rendered: PushSnapshot[] = [];

function Notifications({
  publicKey = PUBLIC_KEY,
  ...options
}: Partial<PushOptions> & { publicKey?: string }) {
  const bell = usePush(qd.pushService, { ...options, key: publicKey });
  rendered.push(bell);
  const { toggle, sendTest, support, wrong } = bell;
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={toggle.on}
          disabled={toggle.onToggle === null}
          onChange={(event) => toggle.onToggle?.(event.target.checked)}
        />
        Notifications
      </label>
      <button type="button" disabled={sendTest === null} onClick={() => sendTest?.()}>
        Send a test
      </button>
      <p>{wrong ?? support}</p>
    </>
  );
}

const box = () => screen.getByRole<HTMLInputElement>("checkbox");
const sentence = (): string => document.querySelector("p")?.textContent ?? "";

afterEachBrowser();
afterEach(() => {
  qd.$reset();
  rendered.length = 0;
});

describe("usePush", () => {
  it("switches notifications on and off through the typed client", async () => {
    const browser = pretendBrowser();
    qd.pushService.subscribePush.mockResolvedValue({ success: true });
    qd.pushService.unsubscribePush.mockResolvedValue({ success: true });
    render(<Notifications />, { wrapper: qd.$Provider });
    fireEvent.click(box());
    expect(box().disabled).toBe(true);
    await waitFor(() => {
      expect(box().checked).toBe(true);
    });
    expect(qd.pushService.subscribePush.calls).toEqual([subscriptionInput(1)]);
    fireEvent.click(box());
    await waitFor(() => {
      expect([box().checked, box().disabled]).toEqual([false, false]);
    });
    const { endpoint } = subscriptionInput(1);
    expect(qd.pushService.unsubscribePush.calls).toEqual([{ endpoint }]);
    expect(browser.did[0]).toMatch(
      /^register \/sw\.js\?apiUrl=http%3A%2F%2Fquickdraw-mock\.invalid&/u,
    );
  });

  it("stays off, and says why, when the server refuses", async () => {
    const browser = pretendBrowser();
    qd.pushService.subscribePush.mockRejectedValue(new QuickdrawError("FORBIDDEN", "no"));
    render(<Notifications />, { wrapper: qd.$Provider });
    fireEvent.click(box());
    await waitFor(() => {
      expect(sentence()).toMatch(/^Notifications not switched on: \S/u);
    });
    expect([box().checked, box().disabled]).toEqual([false, false]);
    expect(browser.subscription).toBeNull();
  });

  it("tells the server again of a browser that has them on already", async () => {
    pretendBrowser().visitedBefore();
    render(<Notifications />, { wrapper: qd.$Provider });
    await waitFor(() => {
      expect(qd.pushService.subscribePush.calls).toEqual([subscriptionInput(1)]);
    });
    expect(box().checked).toBe(true);
  });

  it("sends a test, and calls what the component gave last", async () => {
    pretendBrowser().visitedBefore();
    qd.pushService.sendTestPush.mockResolvedValue({ sent: 2 });
    const [first, last] = [vi.fn(), vi.fn()];
    const { rerender } = render(<Notifications onTest={first} />, { wrapper: qd.$Provider });
    await waitFor(() => {
      expect(box().checked).toBe(true);
    });
    rerender(<Notifications onTest={last} />);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => {
      expect(last).toHaveBeenCalledExactlyOnceWith(2, "Test notification sent.");
    });
    expect(first).not.toHaveBeenCalled();
  });

  it("is the same object in each render until something changes, and keeps its state with other words", async () => {
    pretendBrowser().visitedBefore();
    const { rerender } = render(<Notifications />, { wrapper: qd.$Provider });
    await waitFor(() => {
      expect(box().checked).toBe(true);
    });
    const before = rendered.at(-1);
    rerender(<Notifications why={() => "blocked, sorry"} />);
    expect(rendered.at(-1)).toBe(before);
    vi.stubGlobal("Notification", { permission: "denied" });
    rerender(<Notifications why={() => "blocked, really"} />);
    expect(sentence()).toBe("blocked, really");
  });

  it("starts over with another key", async () => {
    const browser = pretendBrowser();
    browser.visitedBefore();
    const { rerender } = render(<Notifications publicKey="" />, { wrapper: qd.$Provider });
    expect(sentence()).toBe("Notifications aren't set up here.");
    expect(browser.did).toEqual([]);
    rerender(<Notifications />);
    await waitFor(() => {
      expect([box().checked, sentence()]).toEqual([true, "supported"]);
    });
  });

  describe("on a server", () => {
    let root: Root | undefined;
    afterEach(() => {
      act(() => {
        root?.unmount();
      });
      document.body.innerHTML = "";
    });

    it("renders that it's checking, and a page takes that over before it shows what the browser says", async () => {
      const page = (
        <qd.$Provider>
          <Notifications />
        </qd.$Provider>
      );
      const container = document.createElement("div");
      container.innerHTML = renderToString(page);
      document.body.append(container);
      expect(sentence()).toBe("checking");
      expect(box().disabled).toBe(true);
      pretendBrowser().visitedBefore();
      const errors = vi.spyOn(console, "error");
      const recoverable: unknown[] = [];
      await act(async () => {
        root = hydrateRoot(container, page, { onRecoverableError: (e) => recoverable.push(e) });
        await Promise.resolve();
      });
      await waitFor(() => {
        expect([box().checked, sentence()]).toEqual([true, "supported"]);
      });
      expect(recoverable).toEqual([]);
      expect(errors).not.toHaveBeenCalled();
      errors.mockRestore();
    });
  });
});
