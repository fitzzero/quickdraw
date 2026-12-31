// The back office's service of the client-core tests: the tasks of the
// end-to-end app (`test/fixtures/app.ts`) with the admin kit's methods, and a
// search that keeps to a project's board. A test holds the searches on the
// server, and changes who has which grants.

import type { Principal, ServiceGrants } from "../../src/server/index";
import { admin, inherit, search } from "../../src/server/index";
import { qd } from "../../src/server/emit/__tests__/live";
import type { e2eApp } from "../fixtures/app";
import { officeContract, projectContract } from "../fixtures/contracts";

/** The service, whose searches wait for `found`, or fail as it does. */
function defineOffice(found: (q: string) => Promise<void>) {
  return qd.defineService(officeContract, {
    model: "task",
    access: inherit({ from: projectContract, via: "projectId" }),
    collections: { board: { anchor: projectContract } },
    adminBypass: true,
    methods: {
      ...admin.handlers(officeContract, { displayName: "Work items" }),
      ...search.handlers(officeContract, {
        access: "authenticated",
        strategy: {
          where: async (q) => {
            await found(q);
            return { title: { contains: q, mode: "insensitive" } };
          },
        },
      }),
    },
  });
}

/** Starts the app of `e2e` with the back office, whose users have `grants` unless their principal carries some. */
export async function startOffice(
  e2e: ReturnType<typeof e2eApp>,
  initial: Readonly<Record<string, ServiceGrants>> = {},
) {
  const grants = new Map<string, ServiceGrants>(Object.entries(initial));
  let found = (_q: string): Promise<void> => Promise.resolve();
  const office = defineOffice(async (q) => {
    await found(q);
  });
  const started = await e2e.start({
    services: [office],
    auth: {
      authenticate: ({ auth }) => (auth.principal as Principal | undefined) ?? null,
      loadServiceAccess: (userId) => grants.get(userId) ?? {},
    },
  });
  return {
    ...started,
    board: e2e.board(),
    grants,
    /** What each search waits for on the server from now on, or throws. */
    onSearch(next: typeof found): void {
      found = next;
    },
    /** How the calls of `method` ended, in that order. */
    outcomes: (method: string): string[] =>
      started.records.filter((record) => record.method === method).map(({ outcome }) => outcome),
    /** Tasks of P1 titled `titles`, in that order on its board after T1; their ids. */
    async addTasks(...titles: string[]): Promise<string[]> {
      const ids: string[] = [];
      for (const [at, title] of titles.entries()) {
        const data = { projectId: e2e.board().p1, title, ordinal: 100 + at };
        ids.push((await e2e.prisma().task.create({ data })).id);
      }
      return ids;
    },
  };
}
