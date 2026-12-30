// Several rows of a script end to end (RFC 0003 section 11.5), in the
// `client-core` project, where React and TanStack Query are refused: rows
// that change, an outage, rows that come and go meanwhile, and one that the
// user may not read.

import { describe, expect, it, vi } from "vitest";
import * as core from "../../src/client/core";
import { as, e2eApp } from "../fixtures/app";
import { taskContract } from "../fixtures/forPages";
import { bringBack, drop, liveStores } from "./live";

const e2e = e2eApp();
const lives = liveStores();

describe("several rows, with React and TanStack Query refused", () => {
  it("stay right through a change, an outage, and rows that come and go meanwhile", async () => {
    const { app } = await e2e.start();
    const board = e2e.board();
    const bo = app.as(as(board.bo)).taskService;
    const t3 = await bo.create({ projectId: board.p1, title: "T3" });
    const t4 = await bo.create({ projectId: board.p1, title: "T4" });
    const live = lives.as(app, board.cy);
    const heard: (string | undefined)[][] = [];
    const rows = core.holdEntities(
      live,
      { contract: taskContract, ids: [board.t1, t3.id] },
      ({ data }) => {
        heard.push(data.map((row) => row?.title));
      },
    );
    const titles = async (...expected: (string | undefined)[]): Promise<void> => {
      await vi.waitFor(() => {
        expect(heard.at(-1)).toEqual(expected);
        expect(rows.current().isLoading).toBe(false);
      });
    };
    await titles("T1", "T3");
    await bo.rename({ id: board.t1, title: "One" });
    await titles("One", "T3");

    await drop(app, live.connection);
    await bo.rename({ id: board.t1, title: "One more" });
    await bo.rename({ id: t3.id, title: "Three" });
    // T4 comes and T1 goes while there is no line.
    rows.hold([t4.id, t3.id]);
    expect(rows.current().data.map((row) => row?.title)).toEqual([undefined, "T3"]);
    await bringBack(live.connection);
    await titles("T4", "Three");
    await bo.rename({ id: t4.id, title: "Four" });
    await titles("Four", "Three");

    // T2 is in a project that cy may not read: the others stay.
    rows.hold([t4.id, board.t2]);
    await vi.waitFor(() => {
      expect(rows.current().errors.get(board.t2)?.code).toBe("FORBIDDEN");
    });
    expect(rows.current().byId.get(t4.id)?.title).toBe("Four");
    expect(core.whyOf(rows.current().error)).toBe("You don't have permission to do that.");
    rows.release();
  });
});
