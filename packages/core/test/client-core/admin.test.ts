// An admin's pages without React end to end (RFC 0003 sections 11.5 and
// 12.4), in the `client-core` project: React and TanStack Query are refused in
// this process (scripts/refuse-react.mjs). `holdAdminServices` lists what the
// user may see and asks no more than that, whatever happens to their grants,
// their connection and themselves; `adminScreenOf` reads and writes rows; and
// `setData` shows what a write returned.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { admin, defineContract } from "../../src/index";
import * as core from "../../src/client/core";
import { as, e2eApp, tick } from "../fixtures/app";
import { officeContract, projectContract, taskContract } from "../fixtures/forPages";
import { bringBack, drop, failCalls, holdAnswers, liveStores } from "./live";
import { startOffice } from "./office";

const e2e = e2eApp();
const lives = liveStores();

beforeEach(() => {
  // What waits at random after a reconnect waits no longer than it must.
  vi.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const ADMIN = { officeService: "Admin" } as const;
const MODERATOR = { officeService: "Moderate" } as const;

const LOADING = { services: [], isLoading: true, error: null };
const NONE = { services: [], isLoading: false, error: null };
const OFFICE = {
  services: [{ key: "office", serviceName: "officeService", displayName: "Work items" }],
  isLoading: false,
  error: null,
};

/** The admin's services held in `live`, and every snapshot its listener heard. */
function holdServices(live: core.LiveStore, options?: core.AdminServicesOptions) {
  const heard: core.AdminServicesSnapshot[] = [];
  const contracts = { task: taskContract, office: officeContract, project: projectContract };
  const held = core.holdAdminServices(
    live,
    contracts,
    (snapshot) => {
      heard.push(snapshot);
    },
    options,
  );
  return { held, heard };
}

describe("holdAdminServices", () => {
  it("lists the services with the kit whose adminMeta answers, by the names people know", async () => {
    const { app, board, outcomes } = await startOffice(e2e, { [e2e.board().ed]: ADMIN });
    const live = lives.as(app, board.ed);
    const { held, heard } = holdServices(live);
    expect(held.current()).toEqual(LOADING);
    await vi.waitFor(() => expect(held.current()).toEqual(OFFICE));
    expect(heard).toEqual([LOADING, OFFICE]);
    // The page that follows shows what is there already.
    const meta = core
      .adminScreenOf(live, { contract: officeContract })
      .adminMeta.hold(undefined, () => undefined);
    expect(meta.current().data?.displayName).toBe("Work items");
    expect(outcomes("adminMeta")).toEqual(["ok"]);
  });

  it("asks nothing that the grants rule out, and follows them as they change", async () => {
    const { app, board, grants, outcomes } = await startOffice(e2e);
    const live = lives.as(app, board.ada);
    const { held, heard } = holdServices(live);
    await vi.waitFor(() => expect(held.current()).toEqual(NONE));
    grants.set(board.ada, ADMIN);
    await app.server.access.refresh(board.ada);
    await vi.waitFor(() => expect(held.current()).toEqual(OFFICE));
    grants.set(board.ada, {});
    await app.server.access.refresh(board.ada);
    await vi.waitFor(() => expect(held.current()).toEqual(NONE));
    await drop(app, live.connection);
    await bringBack(live.connection);
    await tick(300);
    expect(outcomes("adminMeta")).toEqual(["ok"]);
    // While nobody was connected, too.
    await drop(app, live.connection);
    grants.set(board.ada, ADMIN);
    await bringBack(live.connection);
    await vi.waitFor(() => expect(held.current()).toEqual(OFFICE));
    expect(heard).toEqual([LOADING, NONE, LOADING, OFFICE, NONE, LOADING, OFFICE]);
    expect(outcomes("adminMeta")).toEqual(["ok", "ok"]);
  });

  it("asks a service that refused only when the grant on it changes, also for a list held later", async () => {
    const { app, board, grants, outcomes } = await startOffice(e2e, {
      [e2e.board().ed]: MODERATOR,
    });
    const live = lives.as(app, board.ed);
    const first = holdServices(live, { requires: "Moderate" });
    await vi.waitFor(() => expect(first.held.current()).toEqual(NONE));
    await drop(app, live.connection);
    await bringBack(live.connection);
    await app.server.access.refresh(board.ed);
    await tick(300);
    first.held.release();
    await tick(10);
    // The refused query is gone by now, and its refusal still stands.
    const second = holdServices(live, { requires: null });
    expect(second.held.current().services).toEqual([]);
    await vi.waitFor(() => expect(outcomes("adminMeta")).toEqual(["FORBIDDEN"]));
    await vi.waitFor(() => expect(second.held.current()).toEqual(NONE));
    grants.set(board.ed, ADMIN);
    await app.server.access.refresh(board.ed);
    await vi.waitFor(() => expect(second.held.current()).toEqual(OFFICE));
    expect(outcomes("adminMeta")).toEqual(["FORBIDDEN", "ok"]);
  });

  it("shows another user nothing of the last one's, whose refusal says nothing about them", async () => {
    const { app, board, outcomes } = await startOffice(e2e, { [e2e.board().ed]: ADMIN });
    const live = lives.as(app, board.ed);
    const { held, heard } = holdServices(live, { requires: null });
    await vi.waitFor(() => expect(held.current()).toEqual(OFFICE));
    live.connection.setAuth({ principal: as(board.ada) });
    expect(held.current()).toEqual(LOADING);
    await vi.waitFor(() => expect(held.current()).toEqual(NONE));
    live.connection.setAuth({ principal: as(board.bo) });
    expect(held.current()).toEqual(LOADING);
    await vi.waitFor(() => expect(held.current()).toEqual(NONE));
    expect(heard).toEqual([LOADING, OFFICE, LOADING, NONE, LOADING, NONE]);
    // Each was asked for, with the same grant: none.
    expect(outcomes("adminMeta")).toEqual(["ok", "FORBIDDEN", "FORBIDDEN"]);
  });

  it("shows why an adminMeta failed, and asks again on refresh", async () => {
    const { app, board, outcomes } = await startOffice(e2e, { [e2e.board().ed]: ADMIN });
    const failing = failCalls(app, "adminMeta", { code: "TIMEOUT", message: "Try shortly" });
    const live = lives.as(app, board.ed);
    const { held, heard } = holdServices(live);
    const failed = {
      services: [],
      isLoading: false,
      error: expect.objectContaining({ code: "TIMEOUT", message: "Try shortly" }) as unknown,
    };
    await vi.waitFor(() => expect(held.current()).toEqual(failed));
    // It fails once more, and says so without rejecting.
    await held.refresh();
    expect(held.current()).toEqual(failed);
    expect(failing.asked()).toBe(2);
    failing.stop();
    await held.refresh();
    expect(held.current()).toEqual(OFFICE);
    await tick();
    expect(heard).toEqual([LOADING, failed, LOADING, failed, LOADING, OFFICE]);
    expect(outcomes("adminMeta")).toEqual(["ok"]);
  });

  it("takes no refusal for an error, and doesn't ask that service again on refresh", async () => {
    const { app, board, outcomes } = await startOffice(e2e);
    const live = lives.as(app, board.ed);
    const { held, heard } = holdServices(live, { requires: null });
    await vi.waitFor(() => expect(held.current()).toEqual(NONE));
    await held.refresh();
    await tick(50);
    expect(heard).toEqual([LOADING, NONE]);
    expect(outcomes("adminMeta")).toEqual(["FORBIDDEN"]);
  });

  it("asks nothing on refresh before the user is known, or once it is let go of", async () => {
    const { app, board, outcomes } = await startOffice(e2e, { [e2e.board().ed]: ADMIN });
    const live = lives.unopened(app, board.ed);
    const { held } = holdServices(live);
    await held.refresh();
    expect(held.current()).toEqual(LOADING);
    live.connection.open();
    await vi.waitFor(() => expect(held.current()).toEqual(OFFICE));
    held.release();
    await held.refresh();
    await tick(50);
    expect(outcomes("adminMeta")).toEqual(["ok"]);
  });

  it("is let go of in the middle of it, and asks and tells nothing more", async () => {
    const { app, board, grants, outcomes } = await startOffice(e2e, { [e2e.board().ed]: ADMIN });
    const live = lives.as(app, board.ed);
    await vi.waitFor(() => expect(live.connection.getState().hello).not.toBeNull());
    const answers = holdAnswers(app, "adminMeta");
    const { held, heard } = holdServices(live);
    await vi.waitFor(() => expect(answers.waiting()).toBe(1));
    held.release();
    answers.release();
    grants.set(board.ed, {});
    await app.server.access.refresh(board.ed);
    grants.set(board.ed, ADMIN);
    await app.server.access.refresh(board.ed);
    await tick(50);
    expect(heard).toEqual([LOADING]);
    expect(held.current()).toEqual(LOADING);
    expect(outcomes("adminMeta")).toHaveLength(1);
  });
});

describe("adminScreenOf", () => {
  it("holds the rows, reads them again for each who holds them anew, and shows what a write returned", async () => {
    const { app, board, outcomes } = await startOffice(e2e, { [e2e.board().ed]: ADMIN });
    const live = lives.as(app, board.ed);
    const screen = core.adminScreenOf(live, { contract: officeContract });
    const request = { page: 1, sort: { field: "title" } } as const;
    const list = screen.adminList.hold(request, () => undefined);
    const row = screen.adminGet?.hold({ id: board.t1 }, () => undefined);
    await vi.waitFor(() => expect(list.current().data?.total).toBe(2));
    await vi.waitFor(() => expect(row?.current().data?.title).toBe("T1"));
    const written = await screen.adminUpdate?.call({ id: board.t1, data: { title: "Renamed" } });
    // The kit's reads are not live.
    expect(row?.current().data?.title).toBe("T1");
    expect(row?.setData(written)?.title).toBe("Renamed");
    expect(row?.current().data?.title).toBe("Renamed");
    const titles = () => list.current().data?.items.map(({ title }) => title);
    expect(titles()).toEqual(["T1", "T2"]);
    await tick(260);
    const again = screen.adminList.hold(request, () => undefined);
    // The last page at once, and the new one for both.
    expect(again.current().data?.total).toBe(2);
    await vi.waitFor(() => expect(titles()).toEqual(["Renamed", "T2"]));
    expect(again.current()).toEqual(list.current());
    expect(outcomes("adminList")).toEqual(["ok", "ok"]);
    expect(outcomes("adminGet")).toEqual(["ok"]);
    expect(await screen.adminDelete?.call({ id: board.t2 })).toBeNull();
    expect((await screen.adminList.call(request)).total).toBe(1);
  });

  it("has the kit's methods by what they were made for, and refuses a contract without them", async () => {
    const { app, board } = await startOffice(e2e);
    const live = lives.as(app, board.ed);
    const screen = core.adminScreenOf(live, { contract: officeContract });
    expect([...Object.keys(screen)].sort()).toEqual([
      "adminCreate",
      "adminDelete",
      "adminGet",
      "adminList",
      "adminMeta",
      "adminReemit",
      "adminSubscribers",
      "adminUpdate",
    ]);
    const user = z.object({ id: z.string(), serviceAccess: z.json() });
    const users = defineContract("userService", {
      entity: user,
      methods: admin.contract({ entity: user, editable: [], grants: true }),
    });
    expect(core.adminScreenOf(live, { contract: users })).toHaveProperty("adminSetGrants");
    const entity = z.object({ id: z.string() });
    const partial = defineContract("partialService", {
      entity,
      methods: admin.contract({ entity, expose: ["adminGet"] }),
    });
    expect(() => core.adminScreenOf(live, { contract: partial })).toThrow(
      'adminScreenOf: "partialService" exposes no adminMeta or adminList, which an admin screen reads',
    );
  });
});

describe("setData", () => {
  /** How many tasks P1 has, held in `live`, and every count its listener heard. */
  function holdCount(live: core.LiveStore, projectId: string) {
    const heard: (number | undefined)[] = [];
    const target = {
      contract: taskContract,
      method: "countOnBoard",
      input: { projectId },
    } as const;
    const held = core.holdQuery(live, target, ({ data }) => {
      heard.push(data);
    });
    return { held, heard };
  }

  it("shows an answer to everyone who holds the query, and asks nothing", async () => {
    const { app, board, outcomes } = await startOffice(e2e);
    const live = lives.as(app, board.ada);
    const [one, other] = [holdCount(live, board.p1), holdCount(live, board.p1)];
    await vi.waitFor(() => expect(one.held.current().data).toBe(1));
    expect(one.held.setData((last) => (last ?? 0) + 4)).toBe(5);
    expect(one.held.setData(() => undefined)).toBe(5);
    await tick();
    expect(other.heard).toEqual([undefined, 1, 5]);
    one.held.release();
    expect(one.held.setData(9)).toBeUndefined();
    expect(other.held.current().data).toBe(5);
    expect(outcomes("countOnBoard")).toEqual(["ok"]);
  });

  it("is followed by one more question when one is on its way", async () => {
    const { app, board, outcomes } = await startOffice(e2e);
    const live = lives.as(app, board.ada);
    await vi.waitFor(() => expect(live.connection.getState().hello).not.toBeNull());
    const answers = holdAnswers(app, "countOnBoard");
    const { held, heard } = holdCount(live, board.p1);
    await vi.waitFor(() => expect(answers.waiting()).toBe(1));
    held.setData(7);
    expect(held.current()).toEqual({ data: 7, error: null, isLoading: false });
    answers.release();
    await vi.waitFor(() => expect(outcomes("countOnBoard")).toHaveLength(2));
    await tick(50);
    expect(heard).toEqual([undefined, 7, 1]);
  });
});
