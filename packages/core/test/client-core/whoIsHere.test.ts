// Who is at a page, over a real server and without React: the hello says it, a cookie may name somebody else at the next
// connect, and the server ends a session. Each order of the connection's states is `src/client/whoIsHere.test.ts`'s.

import { afterEach, describe, expect, it, vi } from "vitest";
import * as core from "../../src/client/core";
import { as, e2eApp } from "../fixtures/app";
import { bringBack, drop, liveStores } from "./live";

const e2e = e2eApp();
const lives = liveStores();

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A page as `userId`, whose credentials name whoever `signIn` says from the next connect on, as a cookie does. */
async function page(userId: string) {
  const { app } = await e2e.start();
  const auth = { principal: as(userId) };
  const { connection } = lives.unopened(app, userId, { auth });
  const others: string[] = [];
  const here = core.whoIsHere(connection, { onOtherUser: (next) => others.push(next) });
  const heard: core.HereSnapshot[] = [];
  here.subscribe((now) => heard.push(now));
  connection.open();
  const untilIs = async (is: core.HereStatus): Promise<void> => {
    await vi.waitFor(() => {
      expect(here.current().is).toBe(is);
    });
  };
  await untilIs("signed in");
  return {
    app,
    connection,
    here,
    others,
    untilIs,
    heard: () => heard.map(({ is, isLost }) => (isLost ? `${is}, lost` : is)),
    signIn(next: string) {
      auth.principal = as(next);
    },
  };
}

describe("whoIsHere over a server", () => {
  it("knows somebody through an outage", async () => {
    const { bo } = e2e.board();
    const { app, connection, here, heard } = await page(bo);
    expect(here.current()).toMatchObject({ userId: bo, isLost: false });
    await drop(app, connection);
    await bringBack(connection);
    expect(here.current()).toMatchObject({ is: "signed in", userId: bo });
    expect(heard()[0]).toBe("signed in");
    expect(new Set(heard())).not.toContain("connecting");
  });

  it("is signed out when the server ends the session, and signed in again when they come back to the page", async () => {
    const view = new EventTarget();
    vi.stubGlobal("window", view);
    const { bo } = e2e.board();
    const { app, untilIs, heard, others } = await page(bo);
    app.server.access.disconnectUser(bo);
    await untilIs("signed out");
    view.dispatchEvent(new Event("focus"));
    await untilIs("signed in");
    expect(heard()).toEqual(["signed in", "signed out", "signed in"]);
    expect(others).toEqual([]);
  });

  it("says so when somebody else is there after an outage", async () => {
    const { ada, bo } = e2e.board();
    const { app, connection, here, others, untilIs, signIn } = await page(bo);
    signIn(ada);
    await drop(app, connection);
    await bringBack(connection);
    await untilIs("somebody else");
    expect(here.current().userId).toBeUndefined();
    expect(others).toEqual([ada]);
  });
});
