// `callMethod` (RFC 0003 section 11.2) in the `client-core` project, where
// React and TanStack Query are refused: a contract's method called over a
// script's own connection. The service's name, the method's kind and its
// output come from the contract; the calls are `callData`'s.

import { describe, expect, it, vi } from "vitest";
import * as core from "../../src/client/core";
import { e2eApp } from "../fixtures/app";
import { taskContract } from "../fixtures/forPages";
import { liveStores } from "./live";

const e2e = e2eApp();
const lives = liveStores();

describe("callMethod", () => {
  it("calls a query and a mutation, and resolves with their output", async () => {
    const { app, records } = await e2e.start();
    const { p1, t1, bo } = e2e.board();
    const { connection } = lives.as(app, bo);
    const { items } = await core.callMethod(connection, {
      contract: taskContract,
      method: "list",
      input: { filter: { projectId: p1 } },
    });
    expect(items.map((card) => card.title)).toEqual(["T1"]);
    const renamed = await core.callMethod(connection, {
      contract: taskContract,
      method: "rename",
      input: { id: t1, title: "Renamed" },
    });
    expect(renamed).toMatchObject({ id: t1, title: "Renamed" });
    expect(records.map(({ service, method, kind }) => [service, method, kind])).toEqual([
      ["taskService", "list", "query"],
      ["taskService", "rename", "mutation"],
    ]);
  });

  it("takes the kind from the contract: a mutation waits out the mutations' backoff, a query does not", async () => {
    const { app } = await e2e.start();
    const { t1, bo } = e2e.board();
    const { connection } = lives.as(app, bo);
    connection.reportRateLimited("mutation", 60_000);
    await expect(
      core.callMethod(connection, {
        contract: taskContract,
        method: "rename",
        input: { id: t1, title: "Renamed" },
      }),
    ).rejects.toMatchObject({ code: "RATE_LIMITED" });
    const row = await core.callMethod(connection, {
      contract: taskContract,
      method: "get",
      input: { id: t1 },
    });
    expect(row.title).toBe("T1");
  });

  it("rejects with the server's error, CANCELLED once its signal aborts, and INTERNAL past its own time limit", async () => {
    const { app } = await e2e.start();
    const { t2, t1, bo } = e2e.board();
    const { connection } = lives.as(app, bo);
    const get = (id: string, options: { signal?: AbortSignal; timeoutMs?: number } = {}) =>
      core.callMethod(connection, {
        contract: taskContract,
        method: "get",
        input: { id },
        ...options,
      });
    await expect(get(t2)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const aborting = new AbortController();
    const aborted = get(t1, { signal: aborting.signal });
    aborting.abort();
    await expect(aborted).rejects.toMatchObject({ code: "CANCELLED" });
    // The line is down: the call waits for it, for as long as it was given.
    connection.socket.io.reconnection(false);
    connection.socket.io.engine.close();
    await vi.waitFor(() => {
      expect(connection.getState().status).toBe("connecting");
    });
    await expect(get(t1, { timeoutMs: 30 })).rejects.toMatchObject({ code: "INTERNAL" });
  });

  it("rejects with a TypeError for a method the contract does not declare, sending nothing", async () => {
    const { app, records } = await e2e.start();
    const { connection } = lives.as(app, e2e.board().bo);
    for (const method of ["nope", "toString"]) {
      await expect(
        core.callMethod(connection, { contract: taskContract, method } as never),
      ).rejects.toThrow(new TypeError(`callMethod: taskService declares no method ${method}`));
    }
    expect(records).toEqual([]);
  });
});
