// A page that was refused, while its user is given the right on another node
// behind a real Valkey, with the real React client. The page hears of it
// (`qd:access`) from its own node, once that has read the grants, and not
// from the node that reloaded them: what it loaded on an earlier notice would
// be refused again. So it opens by itself, and asks once
// (`src/server/transports/grants.ts`).

import { screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createQuickdrawClient } from "../../src/client/createClient";
import { createHarness, type Harness } from "../../src/prisma/__tests__/harness";
import { deferred, type Deferred } from "../../src/server/__tests__/fixtures";
import { as, seedBoard, type Board } from "../../src/server/access/__tests__/board";
import {
  defineTaskService,
  labelService,
  taskContract,
} from "../../src/server/collections/__tests__/fixture";
import { projectService } from "../../src/server/emit/__tests__/live";
import type { ServiceGrants } from "../../src/server/index";
import { frames, settle } from "../../src/server/realtime/__tests__/fixture";
import { renderWithQuickdraw } from "../../src/testing/client";
import type * as Testing from "../../src/testing/createTestApp";
import { startNode, stopNodes, type ClusterNode, type CreateTestApp } from "./nodes";
import { uniquePrefix } from "./valkey";

// The single-server `createTestApp`: this test boots each node itself.
const { createTestApp } = await vi.importActual<typeof Testing>("../../src/testing/createTestApp");

const qd = createQuickdrawClient({ task: taskContract });
const ADMIN: ServiceGrants = { taskService: "Admin" };

let h: Harness;
let board: Board;
const running: ClusterNode[] = [];

beforeAll(async () => {
  h = await createHarness();
  board = await seedBoard(h.prisma);
}, 60_000);

afterAll(async () => {
  await h.close();
});

afterEach(async () => {
  await stopNodes(running.splice(0));
});

it("opens by itself once its own node holds the right", async () => {
  const prefix = uniquePrefix("page");
  const reads: Deferred<ServiceGrants>[] = [];
  let refused = 0;
  const node = async (load: () => ServiceGrants | Promise<ServiceGrants>) => {
    const started = await startNode(
      createTestApp as CreateTestApp,
      {
        services: [projectService, labelService, defineTaskService()],
        db: h.db,
        auth: { loadServiceAccess: load },
        onCall: ({ outcome }) => {
          refused += outcome === "ok" ? 0 : 1;
        },
      },
      { prefix },
    );
    running.push(started);
    return started;
  };
  const own = await node(() => {
    const read = deferred<ServiceGrants>();
    reads.push(read);
    return read.promise;
  });
  const writer = await node(() => ADMIN);
  function Page() {
    const list = qd.task.board.useCollection(board.p2);
    const one = qd.task.get.useQuery({ id: board.t2 });
    const error = one.error as { readonly code?: string } | null;
    return (
      <>
        <p>{`list ${list.error?.code ?? `total ${String(list.totalCount)}`}`}</p>
        <p>{`task ${error?.code ?? one.data?.title ?? "loading"}`}</p>
      </>
    );
  }
  const view = await renderWithQuickdraw(<Page />, {
    app: own.app,
    as: as(board.di, {}),
    client: qd,
  });
  await screen.findByText("list FORBIDDEN");
  await screen.findByText("task FORBIDDEN");
  const before = refused;
  // Another page of theirs on the same node, as the wire sees it.
  const raw = await own.app.connect(as(board.di, {}));
  const told = frames<{ serviceAccess: ServiceGrants }>(raw, "qd:access");
  const refreshed = writer.app.server.access.refresh(board.di);
  await vi.waitFor(() => {
    expect(reads).toHaveLength(1);
  });
  // The writer's own work is long done; a notice of its would be here by now.
  await new Promise((resolve) => {
    setTimeout(resolve, 200);
  });
  await settle(raw);
  expect(told).toEqual([]);
  reads[0]?.resolve(ADMIN);
  await refreshed;
  await screen.findByText("list total 1");
  await screen.findByText("task T2");
  expect(refused).toBe(before);
  await settle(raw);
  expect(told).toEqual([{ serviceAccess: ADMIN }]);
  view.unmount();
});
