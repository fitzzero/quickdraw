// Sessions in the table `Session` (`prismaSessions.ts`), on a database. The
// tests of the cleanup were in the quickdraw template
// (`apps/api/src/__tests__/services/session-cleanup.int.test.ts`).

import { afterEach, describe, expect, it, vi } from "vitest";
import { people } from "./__tests__/people";
import { deleteExpiredSessions, prismaSessions } from "./prismaSessions";
import { issueSession, liveSession } from "./routes/tokens";

const at = people();

const HOUR = 60 * 60 * 1000;
const NOW = new Date("2027-01-01T12:00:00Z");
const later = (ms: number): Date => new Date(NOW.getTime() + ms);

afterEach(() => {
  vi.restoreAllMocks();
});

const table = () => at.h().prisma.session;
const store = () => prismaSessions(at.h().prisma);

async function userId(email: string): Promise<string> {
  const { id } = await at.h().prisma.user.create({ data: { email }, select: { id: true } });
  return id;
}

/** The ids of the sessions there are. */
async function left(): Promise<string[]> {
  return (await table().findMany({ select: { id: true } })).map(({ id }) => id);
}

describe("prismaSessions", () => {
  it("stores a session with where it's from, and finds it again", async () => {
    const ada = await userId("ada@example.com");
    const from = { provider: "google", expiresAt: later(HOUR), userAgent: "Browser", ip: "::1" };
    const session = await store().create(ada, from);
    expect(session).toEqual({ id: expect.any(String), userId: ada, expiresAt: later(HOUR) });
    expect(await store().get(session.id)).toEqual(session);
    expect(await table().findMany()).toEqual([expect.objectContaining({ ...session, ...from })]);

    const { id } = await store().create(ada, { provider: "guest", expiresAt: later(HOUR) });
    expect(await table().findUnique({ where: { id } })).toMatchObject({
      userAgent: null,
      ip: null,
    });
  });

  it("has none that was revoked, or never was there", async () => {
    const ada = await userId("ada@example.com");
    const meta = { provider: "google", expiresAt: later(HOUR) };
    const [one, other] = [await store().create(ada, meta), await store().create(ada, meta)];
    await store().revoke(one.id);
    expect(await store().get(one.id)).toBeNull();
    expect(await store().get("nothing")).toBeNull();
    expect(await store().get(other.id)).toEqual(other);
    // Two tabs sign out in one moment
    await expect(store().revoke(one.id)).resolves.toBeDefined();
  });

  it("signs a user out everywhere, whatever the sessions are for, and nobody else", async () => {
    const [ada, bo] = [await userId("ada@example.com"), await userId("bo@example.com")];
    // "board-key" is an app's own: the key of an agent, which ends with the sessions
    for (const provider of ["google", "mock", "guest", "board-key"]) {
      await store().create(ada, { provider, expiresAt: later(HOUR) });
    }
    const hers = await store().create(bo, { provider: "board-key", expiresAt: later(HOUR) });
    await store().revokeAll(ada);
    expect(await left()).toEqual([hers.id]);
  });

  it("signs nobody out for an id that is missing", async () => {
    // For Prisma, a filter by `undefined` is none, and deletes them all
    const ada = await userId("ada@example.com");
    const { id } = await store().create(ada, { provider: "google", expiresAt: later(HOUR) });
    for (const missing of [undefined, null, "", { in: [id] }]) {
      expect(() => store().revoke(missing as string)).toThrow(TypeError);
      expect(() => store().revokeAll(missing as string)).toThrow(TypeError);
    }
    expect(await left()).toEqual([id]);
  });

  it("is where the sign-in routes keep a session, until it's revoked", async () => {
    const keys = { sessions: store(), jwtSecret: "a-secret-of-at-least-32-characters" };
    const ada = await userId("ada@example.com");
    const { token, session } = await issueSession(keys, ada, { provider: "google" });
    expect(await liveSession(keys, token)).toEqual(session);
    await keys.sessions.revokeAll(ada);
    expect(await liveSession(keys, token)).toBeNull();
  });

  it("asks for the table only when it's used: a client may open at its first use", async () => {
    const closed = new Proxy({} as ReturnType<typeof at.h>["prisma"], {
      get: () => {
        throw new Error("DATABASE_URL is missing");
      },
    });
    const sessions = prismaSessions(closed);
    expect(() => sessions.get("one")).toThrow("DATABASE_URL is missing");
    await expect(sessions.deleteExpired?.(NOW)).rejects.toThrow("DATABASE_URL is missing");
  });
});

describe("deleteExpiredSessions", () => {
  /** `count` sessions of one user, the last of them over since `endedAgo`. */
  async function seed(count: number, endedAgo: number): Promise<void> {
    const ada = await userId(`${count}-${endedAgo}@example.com`);
    await table().createMany({
      data: Array.from({ length: count }, (_, index) => ({
        userId: ada,
        provider: "mock",
        expiresAt: later(-endedAgo - index * 1000),
      })),
    });
  }

  it("deletes those that are over, up to this very moment, and no other", async () => {
    await seed(1, HOUR);
    await seed(1, 0);
    await seed(1, -1);
    expect(await store().deleteExpired?.(NOW)).toBe(2);
    expect(await table().findMany({ select: { expiresAt: true } })).toEqual([
      { expiresAt: later(1) },
    ]);
  });

  it("goes a page at a time, each a statement of its own", async () => {
    await seed(2500, 1000);
    await seed(1, -HOUR);
    const deleteMany = vi.spyOn(table(), "deleteMany");
    const transaction = vi.spyOn(at.h().prisma, "$transaction");
    expect(await deleteExpiredSessions(at.h().prisma, NOW)).toBe(2500);
    expect(deleteMany).toHaveBeenCalledTimes(3);
    expect(transaction).not.toHaveBeenCalled();
    expect(await table().count()).toBe(1);
  });

  it("goes on when another server deletes the same page first", async () => {
    await seed(1500, 1000);
    const { findMany } = table();
    let isFirst = true;
    vi.spyOn(table(), "findMany").mockImplementation((async (args: never) => {
      const page = (await findMany(args)) as { id: string }[];
      if (isFirst) {
        isFirst = false;
        const theirs = page.slice(0, 400).map(({ id }) => id);
        await table().deleteMany({ where: { id: { in: theirs } } });
      }
      return page;
    }) as never);
    expect(await deleteExpiredSessions(at.h().prisma, NOW)).toBe(1100);
    expect(await table().count()).toBe(0);
  });

  it("goes past those that the database keeps, and ends", async () => {
    // The oldest ones, and more than a page of them: by a rule of the database's, a policy or a trigger
    await seed(1200, 10 * HOUR);
    await table().updateMany({ data: { provider: "kept" } });
    await seed(300, 1000);
    await at
      .h()
      .prisma.$executeRawUnsafe(
        `CREATE RULE keep AS ON DELETE TO "Session" WHERE old.provider = 'kept' DO INSTEAD NOTHING`,
      );
    try {
      const findMany = vi.spyOn(table(), "findMany");
      expect(await deleteExpiredSessions(at.h().prisma, NOW)).toBe(300);
      expect(findMany).toHaveBeenCalledTimes(2);
      expect(await table().groupBy({ by: ["provider"], _count: true })).toEqual([
        { provider: "kept", _count: 1200 },
      ]);
    } finally {
      await at.h().prisma.$executeRawUnsafe('DROP RULE keep ON "Session"');
    }
  });

  it("leaves none out when more than a page of them end in one moment", async () => {
    const ada = await userId("ada@example.com");
    const [provider, expiresAt] = ["mock", later(-HOUR)];
    // Backwards by their ids, so the order in which they were stored is another one
    const data = Array.from({ length: 2100 }, (_, index) => ({
      id: `id-${9999 - index}`,
      userId: ada,
      provider,
      expiresAt,
    }));
    await table().createMany({ data });
    // Another server has the first page already, and the next one begins behind it still
    const { deleteMany } = table();
    vi.spyOn(table(), "deleteMany").mockImplementationOnce((async (args: never) => {
      await deleteMany(args);
      return await deleteMany(args);
    }) as never);
    expect(await deleteExpiredSessions(at.h().prisma, NOW)).toBe(1100);
    expect(await table().count()).toBe(0);
  });

  it.each([
    ["deletes nothing", 0],
    ["only marks them as deleted, and says that it did", 1000],
  ])("ends when the same page comes back, from a client that %s", async (_, count) => {
    const page = Array.from({ length: 1000 }, (__, index) => ({
      id: String(index),
      expiresAt: later(-HOUR),
    }));
    const findMany = vi.fn(async () => page);
    const session = { findMany, deleteMany: async () => ({ count }) };
    expect(await deleteExpiredSessions({ session } as never, NOW)).toBe(count);
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it("lets two servers do it at once", async () => {
    await seed(2500, 1000);
    const { prisma } = at.h();
    const counts = await Promise.all([
      deleteExpiredSessions(prisma, NOW),
      deleteExpiredSessions(prisma, NOW),
    ]);
    expect(counts[0] + counts[1]).toBe(2500);
    expect(await table().count()).toBe(0);
  });

  it("keeps what is deleted when a later page fails, and goes on from there the next time", async () => {
    await seed(1200, 1000);
    const { deleteMany } = table();
    vi.spyOn(table(), "deleteMany")
      .mockImplementationOnce(deleteMany)
      .mockRejectedValueOnce(new Error("canceling statement due to statement timeout"));
    await expect(deleteExpiredSessions(at.h().prisma, NOW)).rejects.toThrow("statement timeout");
    vi.restoreAllMocks();
    expect(await table().count()).toBe(200);
    expect(await deleteExpiredSessions(at.h().prisma, NOW)).toBe(200);
  });

  it("deletes nothing when none is over, and takes this moment by itself", async () => {
    const ada = await userId("ada@example.com");
    const ends = (ms: number) => ({
      userId: ada,
      provider: "mock",
      expiresAt: new Date(Date.now() + ms),
    });
    await table().create({ data: ends(HOUR) });
    const deleteMany = vi.spyOn(table(), "deleteMany");
    expect(await deleteExpiredSessions(at.h().prisma)).toBe(0);
    expect(deleteMany).not.toHaveBeenCalled();
    await table().create({ data: ends(-1) });
    expect(await deleteExpiredSessions(at.h().prisma)).toBe(1);
  });
});
