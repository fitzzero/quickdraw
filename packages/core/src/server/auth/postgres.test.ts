// Sign-ins in one moment, on a real PostgreSQL: what PGlite, which has one
// connection, cannot show. Two transactions are open at once and want the same
// address, name or account. The later one waits for the end of the other, and
// what the database tells it then depends on how that ended.
//
// Skipped unless QD_PG_URL names a server the test may create a database on
// (`src/prisma/postgres.test.ts` has how to start one).

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPostgresTestDatabase,
  type PostgresTestDatabase,
  type PrismaClient,
} from "../../../test/prisma/setup";
import { trackPrisma, type Tracked } from "../../prisma/index";
import { captureLogger, deferred } from "../__tests__/fixtures";
import { profileOf, type Profile } from "./__tests__/people";
import { deleteExpiredSessions } from "./prismaSessions";
import { upsertOAuthUser, type UpsertOAuthUserOptions } from "./users";

const { QD_PG_URL: server } = process.env;

const ALEX = profileOf("g-1", "alex@example.com", true, { name: "Alex" });
/** Another person, by the same name. */
const OTHER = profileOf("g-2", "other@example.com", true, { name: "Alex" });

describe.skipIf(server === undefined)("sign-ins at once on PostgreSQL (QD_PG_URL)", () => {
  let database: PostgresTestDatabase;
  let prisma: PrismaClient;
  let db: Tracked<PrismaClient>;

  beforeAll(async () => {
    database = await createPostgresTestDatabase(server ?? "");
    ({ prisma } = database);
    db = trackPrisma(prisma, { development: false });
  }, 60_000);
  afterAll(async () => {
    await database.close();
  });
  beforeEach(async () => {
    await database.reset();
  }, 30_000);

  type Options = UpsertOAuthUserOptions<Tracked<PrismaClient>>;
  const signIn = (profile: Profile, provider = "google", options: Options = {}) =>
    upsertOAuthUser(db, profile, provider, { logger: captureLogger(), ...options });

  /** Resolves once a transaction in this database waits for the end of another. */
  const somebodyWaits = async (): Promise<void> => {
    await vi.waitFor(
      async () => {
        const waiting = await prisma.$queryRaw<unknown[]>`
          SELECT pid FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        expect(waiting).not.toHaveLength(0);
      },
      { timeout: 10_000, interval: 5 },
    );
  };

  /**
   * Signs `first` in, and `second` while the first one's transaction is open.
   * It ends once the second waits for it: with its COMMIT, or as `end` does.
   */
  async function overlapping(
    first: Profile,
    second: Profile,
    end: () => void = () => undefined,
  ): Promise<PromiseSettledResult<string | null>[]> {
    const isOpen = deferred<undefined>();
    const one = signIn(first, "google", {
      onNewUser: async () => {
        isOpen.resolve(undefined);
        await somebodyWaits();
        end();
      },
    });
    await isOpen.promise;
    return await Promise.allSettled([one, signIn(second)]);
  }

  const names = async (): Promise<(string | null)[]> =>
    (await prisma.user.findMany({ select: { name: true }, orderBy: { name: "asc" } })).map(
      ({ name }) => name,
    );

  it("make one user of somebody who opens two tabs", async () => {
    const [one, other] = await overlapping(ALEX, ALEX);
    expect(one).toEqual({ status: "fulfilled", value: expect.any(String) });
    expect(other).toEqual(one);
    expect(await names()).toEqual(["Alex"]);
    expect(await prisma.account.count()).toBe(1);
  });

  it("make them once, too, when the first tab fails after all", async () => {
    const [one, other] = await overlapping(ALEX, ALEX, () => {
      throw new Error("no such template");
    });
    expect(one).toMatchObject({ status: "rejected", reason: { message: "no such template" } });
    expect(other).toEqual({ status: "fulfilled", value: expect.any(String) });
    expect(await names()).toEqual(["Alex"]);
  });

  it("give two people of one name a name each", async () => {
    await overlapping(ALEX, OTHER);
    expect(await names()).toEqual(["Alex", expect.stringMatching(/^Alex#\d{4}$/u)]);
    expect(await prisma.account.count()).toBe(2);
  });

  it("give the name to the second when the first one fails after all", async () => {
    await overlapping(ALEX, OTHER, () => {
      throw new Error("no such template");
    });
    expect(await prisma.user.findMany({ select: { name: true, email: true } })).toEqual([
      { name: "Alex", email: "other@example.com" },
    ]);
  });

  it("make one user of many tabs, with whatever they start with once", async () => {
    // Somebody else is Alex already, so each tab tries names of its own
    await signIn(OTHER);
    const start: Options["onNewUser"] = ({ id }, tx) =>
      tx.project.create({ data: { name: "First", ownerId: id } });
    const tabs = Array.from({ length: 8 }, () => signIn(ALEX, "google", { onNewUser: start }));
    expect(new Set(await Promise.all(tabs)).size).toBe(1);
    expect(await names()).toEqual(["Alex", expect.stringMatching(/^Alex#\d{4}$/u)]);
    expect(await prisma.account.count()).toBe(2);
    expect(await prisma.project.count()).toBe(1);
  });

  it("make one user of somebody new who comes from all their providers", async () => {
    const providers = ["google", "discord", "github", "google", "discord", "github"];
    for (const round of [1, 2, 3, 4, 5]) {
      await database.reset();
      const ids = await Promise.all(providers.map((name) => signIn(ALEX, name)));
      expect(new Set(ids).size, `round ${round}`).toBe(1);
      expect(await prisma.account.count(), `round ${round}`).toBe(3);
    }
  });

  /** Alex as each provider has them: whoever typed the address in did it their own way. */
  const SPELLED: Readonly<Record<string, Profile>> = {
    google: ALEX,
    discord: { ...ALEX, email: "Alex@Example.com" },
    github: { ...ALEX, email: "ALEX@example.com " },
  };

  it("make one user of somebody new whose providers spell the address in three ways", async () => {
    const providers = ["google", "discord", "github", "google", "discord", "github"];
    for (const round of [1, 2, 3, 4, 5]) {
      await database.reset();
      const ids = await Promise.all(providers.map((name) => signIn(SPELLED[name] ?? ALEX, name)));
      expect(new Set(ids).size, `round ${round}`).toBe(1);
      expect(await prisma.user.findMany({ select: { email: true } })).toEqual([
        { email: "alex@example.com" },
      ]);
      expect(await prisma.account.count(), `round ${round}`).toBe(3);
    }
  });

  it.each(["alex@example.com", "Alex@Example.COM"])(
    "lead to somebody who was invited as %s from all their providers",
    async (email) => {
      const { id } = await prisma.user.create({ data: { email } });
      const providers = ["google", "discord", "github", "google", "discord", "github"];
      const ids = await Promise.all(providers.map((name) => signIn(SPELLED[name] ?? ALEX, name)));
      expect(ids).toEqual(providers.map(() => id));
      const stored = { id: true, email: true, emailVerified: true };
      expect(await prisma.user.findMany({ select: stored })).toEqual([
        { id, email: "alex@example.com", emailVerified: true },
      ]);
      expect(await prisma.account.count()).toBe(3);
    },
  );

  it("never give one address to two, whoever verifies it first", async () => {
    for (const round of [1, 2, 3, 4, 5]) {
      await database.reset();
      const known = await signIn(profileOf("d-1", null, false), "discord");
      // Discord has verified the address by now, and its owner comes from Google for the first time
      const [again, owner] = await Promise.all([
        signIn({ ...ALEX, providerAccountId: "d-1" }, "discord"),
        signIn(ALEX),
      ]);
      expect(again, `round ${round}`).toBe(known);
      const holder = await prisma.user.findUniqueOrThrow({ where: { email: "alex@example.com" } });
      expect(holder, `round ${round}`).toMatchObject({ id: owner, emailVerified: true });
    }
  });

  it("don't keep two servers from deleting the sessions that are over", async () => {
    const userId = (await signIn(ALEX)) ?? "";
    await prisma.session.createMany({
      data: Array.from({ length: 2500 }, (_, index) => ({
        userId,
        provider: "mock",
        expiresAt: new Date(Date.now() - 1000 * (index + 1)),
      })),
    });
    const counts = await Promise.all([
      deleteExpiredSessions(prisma),
      deleteExpiredSessions(prisma),
    ]);
    expect(counts[0] + counts[1]).toBe(2500);
    expect(await prisma.session.count()).toBe(0);
  });
});
