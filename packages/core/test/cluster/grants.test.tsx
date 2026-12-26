// A page that was refused, while its user is given the right on another node
// behind a real Valkey, with the real React client: the other node's notice
// (`qd:access`) reaches the page before the page's own node has read the
// grants, so what the page loads on it is refused again. It opens by itself
// once its node holds the right (`src/server/transports/grants.ts`).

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
  const refreshed = writer.app.server.access.refresh(board.di);
  // The page loaded again on the writer's notice, and its own node still refused it.
  await vi.waitFor(() => {
    expect(refused).toBeGreaterThan(before);
    expect(reads).toHaveLength(1);
  });
  await screen.findByText("task FORBIDDEN");
  reads[0]?.resolve(ADMIN);
  await refreshed;
  await screen.findByText("list total 1");
  await screen.findByText("task T2");
  view.unmount();
});
