// The line to the database goes dead, and nobody says so. No request waits for that for long, what
// somebody has been told is stored stays stored, and afterwards all is as before.
//
// It needs a real PostgreSQL, since the database in memory has no line: QD_PG_URL, as in
// `../postgres.test.ts`, which says how to get one. The first cases need none and run everywhere.

import { createServer, type Socket } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seed, startApp, as } from "../../../test/fixtures/app";
import { SilentLine } from "../../../test/fixtures/silentLine";
import {
  createPostgresTestDatabase,
  PrismaClient,
  type PostgresTestDatabase,
} from "../../../test/prisma/setup";
import { shouldRetry } from "../../client/call";
import { fromWire, QuickdrawError, toWire } from "../../protocol/errors";
import { storageOf } from "../../server/storage";
import { isUnknownOutcome } from "../../server/uow/unknownOutcome";
import { emitWithAck } from "../../testing/socket";
import { trackPrisma } from "../trackPrisma";
import { connect } from "./pool";

const { QD_PG_URL: server = "" } = process.env;
/** How long a query may take in here, in milliseconds. */
const LIMIT = 1_000;
/** A computer that does other things as well needs so much longer at most. */
const SLACK = 900;
const SETTINGS = { limitMs: LIMIT, connectMs: 2 * LIMIT, max: 10, min: 5 };

const open = (url: string, settings: Partial<typeof SETTINGS> = {}) =>
  connect(url, { ...SETTINGS, ...settings }, (options) => new PrismaClient(options));
type Opened = ReturnType<typeof open>;
const end = async ({ client, pool }: Opened): Promise<void> => {
  await client.$disconnect();
  await pool.end();
};

/** How long something took, and what became of it. */
async function timed(work: Promise<unknown>): Promise<{ ms: number; error: unknown }> {
  const from = performance.now();
  const error = await work.then(
    () => undefined,
    (why: unknown) => why,
  );
  return { ms: performance.now() - from, error };
}
const codeOf = (error: unknown): unknown =>
  error instanceof QuickdrawError ? error.code : (error ?? "stored");
const wait = (ms: number): Promise<void> =>
  new Promise((go) => {
    setTimeout(go, ms);
  });

/** What stands before a database that is away, such as a proxy, takes a connection all the same. Then it */
const away: readonly (readonly [string, (near: Socket) => void])[] = [
  ["closes it", (near) => void near.destroy()],
  ["resets it", (near) => void near.resetAndDestroy()],
  ["closes it after the greeting", (near) => void near.once("data", () => near.destroy())],
  [
    "fails at TLS",
    (near) => {
      // It says yes to TLS, and then something that is none
      near.once("data", () => {
        near.write("S");
        near.once("data", () => near.end("This is no TLS"));
      });
    },
  ],
];

// These need no PostgreSQL
it.each(away)(
  "a write that was never sent doesn't say that it may be stored: something %s",
  async (what, hangUp) => {
    const proxy = createServer((near) => {
      near.on("error", () => undefined);
      hangUp(near);
    });
    await new Promise<void>((resolve) => {
      proxy.listen(0, "127.0.0.1", resolve);
    });
    const address = proxy.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const tls = what === "fails at TLS" ? "?sslmode=require" : "";
    const opened = open(`postgresql://nobody:nothing@127.0.0.1:${String(port)}/none${tls}`);
    const { error } = await timed(
      opened.client.user.create({ data: { name: "Ada", email: "ada@test.com" } }),
    );
    await end(opened);
    proxy.close();
    expect(error).toBeInstanceOf(Error);
    expect(codeOf(error)).not.toBe("TIMEOUT");
    expect(isUnknownOutcome(error)).toBe(false);
  },
);

describe.skipIf(server === "")("a database that goes silent (QD_PG_URL)", () => {
  let database: PostgresTestDatabase;
  /** The test's own way to the database, past the line. */
  let direct: PrismaClient;
  let line: SilentLine;
  /** The server's way to the database, by the line. */
  let opened: Opened;
  let db: PrismaClient;

  beforeAll(async () => {
    database = await createPostgresTestDatabase(server);
    direct = database.prisma;
  }, 60_000);
  afterAll(async () => {
    await database.close();
  });
  beforeEach(async () => {
    await database.reset();
    line = await SilentLine.open(database.url);
    opened = open(line.url);
    db = opened.client;
    // Other files make databases on the same server meanwhile, and a TRUNCATE waits for its disk
  }, 30_000);
  afterEach(async () => {
    line.cut();
    await end(opened);
    line.close();
  });

  const emailOf = (name: string): string => `${name}@test.com`;
  const add = (name: string): Promise<unknown> =>
    db.user.create({ data: { name, email: emailOf(name) } });
  const isThere = async (name: string): Promise<boolean> =>
    (await direct.user.count({ where: { email: emailOf(name) } })) === 1;
  /** So many connections are open, and rest. */
  const warm = (count: number): Promise<unknown> =>
    Promise.all(Array.from({ length: count }, () => db.$queryRaw`SELECT pg_sleep(0.05)::text`));

  /** The ways in which a silence ends. */
  const ends: readonly (readonly [string, () => void])[] = [
    ["goes on", () => line.goOn()],
    ["breaks", () => line.cut()],
    ["stays dead, and new lines work", () => line.forget()],
  ];

  describe.each(ends)("when the line %s", (_how, finish) => {
    it("one query fails after the limit, and what somebody else writes next is stored", async () => {
      await add("before");
      line.goSilent();
      const { ms, error } = await timed(db.user.count());
      expect(codeOf(error)).toBe("TIMEOUT");
      // It stores nothing, so there is nothing to look for
      expect(isUnknownOutcome(error)).toBe(false);
      expect(ms).toBeLessThan(LIMIT + SLACK);
      finish();
      await add("after");
      expect(await isThere("after")).toBe(true);
    });

    it("a transaction fails after twice the limit, and what somebody else writes next is stored", async () => {
      await add("before");
      const where = { email: emailOf("before") };
      const { ms, error } = await timed(
        db.$transaction(async (tx) => {
          await tx.user.update({ where, data: { name: "half" } });
          line.goSilent();
          await tx.user.count();
        }),
      );
      expect(codeOf(error)).toBe("TIMEOUT");
      // It never got to its COMMIT
      expect(isUnknownOutcome(error)).toBe(false);
      expect(ms).toBeLessThan(2 * LIMIT + SLACK);
      finish();
      await add("after");
      expect(await isThere("after")).toBe(true);
      // The row that the transaction had in hand is free, and as it was
      const { name } = await db.user.update({ where, data: { serviceAccess: {} } });
      expect(name).toBe("before");
    });

    it("one that commits in the silence says TIMEOUT, since nobody knows", async () => {
      await add("before");
      const { error } = await timed(
        db.$transaction(async (tx) => {
          await tx.user.create({ data: { name: "maybe", email: emailOf("maybe") } });
          line.goSilent();
        }),
      );
      expect(codeOf(error)).toBe("TIMEOUT");
      expect(isUnknownOutcome(error)).toBe(true);
      finish();
      await add("after");
      expect(await isThere("after")).toBe(true);
    });

    it("a hundred requests at once fail, and the pool gets well by itself", async () => {
      await warm(10);
      line.goSilent();
      const { ms } = await timed(
        Promise.allSettled(Array.from({ length: 100 }, () => db.user.count())),
      );
      // Ten at a time, and whoever waits too long for a connection fails as well
      expect(ms).toBeLessThan(4 * LIMIT + 2 * SLACK);
      finish();
      const names = Array.from({ length: 100 }, (_, k) => `after ${String(k)}`);
      const { ms: then, error } = await timed(Promise.all(names.map(add)));
      expect(codeOf(error)).toBe("stored");
      // A connection that the pool was still opening in the silence takes its place until it gives up
      expect(then).toBeLessThan(2 * LIMIT + SLACK);
      expect(await direct.user.count({ where: { name: { in: names } } })).toBe(100);
      expect(opened.pool.totalCount).toBeLessThanOrEqual(10);
      expect(opened.pool.waitingCount).toBe(0);
    }, 15_000);
  });

  /** What was sent when the line broke, and how it broke. */
  const maybe = { name: "maybe", email: emailOf("maybe") };
  const works: Readonly<Record<string, () => Promise<unknown>>> = {
    "one query": () => add("maybe"),
    "a transaction": () =>
      db.$transaction(async (tx) => {
        await tx.user.create({ data: maybe });
      }),
    "a list of queries": () => db.$transaction([db.user.create({ data: maybe }), db.user.count()]),
    "a write in several steps": () =>
      db.user.create({ data: { ...maybe, ownedProjects: { create: { name: "Board" } } } }),
  };
  it.each([
    ["one query", "INSERT", "closed"],
    ["one query", "INSERT", "reset"],
    ["a transaction", "COMMIT", "closed"],
    ["a transaction", "COMMIT", "reset"],
    ["a list of queries", "COMMIT", "closed"],
    ["a write in several steps", "COMMIT", "closed"],
  ] as const)(
    "%s (%s) whose line is %s before the limit says TIMEOUT, since it may be stored",
    async (what, word, how) => {
      await add("before");
      line.loseAnswerTo(word, how);
      const { ms, error } = await timed(works[what]?.() ?? Promise.resolve());
      expect(codeOf(error)).toBe("TIMEOUT");
      expect(isUnknownOutcome(error)).toBe(true);
      expect(error).toMatchObject({
        message: "The database gave no answer",
        cause: expect.any(Error),
      });
      expect(ms).toBeLessThan(LIMIT);
      expect(await isThere("maybe")).toBe(true);
      await add("after");
      expect(await isThere("after")).toBe(true);
    },
  );

  it.each(["closed", "reset"] as const)(
    "transactions that only read, whose COMMIT finds the line %s, store nothing",
    async (how) => {
      const tracked = trackPrisma(db);
      const reads: readonly (() => Promise<unknown>)[] = [
        () => db.$transaction([db.user.count(), db.user.findMany()]),
        () => tracked.$transaction([tracked.user.count(), tracked.user.findMany()]),
        () => tracked.$transaction(async (tx) => await tx.user.count()),
      ];
      for (const read of reads) {
        line.loseAnswerTo("COMMIT", how);
        const { error } = await timed(read());
        expect(error).toBeInstanceOf(Error);
        expect(codeOf(error)).not.toBe("TIMEOUT");
        expect(isUnknownOutcome(error)).toBe(false);
      }
    },
  );

  it("a write in a transaction whose line breaks before its COMMIT isn't stored", async () => {
    line.loseAnswerTo("INSERT", "closed");
    const { error } = await timed(works["a transaction"]?.() ?? Promise.resolve());
    expect(error).toBeInstanceOf(Error);
    expect(codeOf(error)).not.toBe("TIMEOUT");
    expect(isUnknownOutcome(error)).toBe(false);
    expect(await isThere("maybe")).toBe(false);
  });

  it.each(["closed", "reset"] as const)(
    "a read whose line is %s is asked once more by the page",
    async (how) => {
      await db.user.count();
      line.loseAnswerTo("SELECT", how);
      const { error } = await timed(db.user.count());
      expect(error).toBeInstanceOf(Error);
      expect(isUnknownOutcome(error)).toBe(false);
      expect(shouldRetry(0, fromWire(toWire(error)))).toBe(true);
    },
  );

  it("a write on a new connection that says nothing yet was never sent", async () => {
    line.loseAnswerTo("SET idle");
    const { error } = await timed(add("never"));
    expect(error).toBeInstanceOf(Error);
    expect(isUnknownOutcome(error)).toBe(false);
    expect(await isThere("never")).toBe(false);
  });

  it("the database's own no stays what it is", async () => {
    await add("twice");
    const { error } = await timed(add("twice"));
    expect(error).toMatchObject({ code: "P2002" });
    expect(isUnknownOutcome(error)).toBe(false);
  });

  it("the log says why, and not once for each query", async () => {
    const written = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      await warm(5);
      line.goSilent();
      await Promise.allSettled(Array.from({ length: 5 }, () => db.user.count()));
      line.forget();
      await add("before");
      line.loseAnswerTo("INSERT", "closed");
      await timed(add("maybe"));
      const lines = written.mock.calls.map(([text]) => String(text));
      expect(lines.filter((text) => text.includes("Query read timeout"))).toHaveLength(1);
      expect(lines.filter((text) => text.includes("Connection terminated"))).toHaveLength(1);
    } finally {
      written.mockRestore();
    }
  });

  it("the database works on no more queries than the pool may have connections", async () => {
    const small = open(database.url, { max: 2, min: 0 });
    const slow = async (): Promise<unknown> =>
      codeOf((await timed(small.client.$queryRaw`SELECT pg_sleep(8)::text AS given_up`)).error);
    for (let round = 0; round < 3; round += 1) {
      // And we come first with the word for that, or a page would ask the same once more
      expect(await Promise.all([slow(), slow()])).toEqual(["TIMEOUT", "TIMEOUT"]);
    }
    const rows = await direct.$queryRaw<{ working: number }[]>`
      SELECT count(*)::int AS working FROM pg_stat_activity
      WHERE state = 'active' AND query LIKE '%given_up%' AND pid <> pg_backend_pid()
        AND datname = current_database()`;
    await end(small);
    expect(rows[0]?.working).toBeLessThanOrEqual(2);
  }, 15_000);

  it("a line that the system gives up before the limit says TIMEOUT, whatever it calls that", async () => {
    opened.pool.once("acquire", (client) => {
      const { connection } = client as unknown as { connection: { stream: Socket } };
      const code = "EHOSTUNREACH";
      const why = Object.assign(new Error(`read ${code}`), { code, errno: -113, syscall: "read" });
      setTimeout(() => connection.stream.destroy(why), 100);
    });
    const { ms, error } = await timed(db.$queryRaw`/* no read */ SELECT pg_sleep(0.5)::text`);
    expect(codeOf(error)).toBe("TIMEOUT");
    expect(ms).toBeLessThan(LIMIT);
  });

  it("a query that was never sent doesn't say TIMEOUT", async () => {
    line.close();
    const { error } = await timed(db.user.count());
    expect(error).toBeInstanceOf(Error);
    expect(isUnknownOutcome(error)).toBe(false);
  });

  it("the database looks after dead lines itself", async () => {
    const rows = await db.$queryRaw`
      SELECT name, setting FROM pg_settings
      WHERE name LIKE 'tcp_%' OR name IN ('idle_in_transaction_session_timeout', 'statement_timeout')
      ORDER BY name`;
    expect(rows).toEqual([
      { name: "idle_in_transaction_session_timeout", setting: String(LIMIT) },
      { name: "statement_timeout", setting: String(1.05 * LIMIT) },
      { name: "tcp_keepalives_count", setting: "3" },
      { name: "tcp_keepalives_idle", setting: "30" },
      { name: "tcp_keepalives_interval", setting: "10" },
      { name: "tcp_user_timeout", setting: "60000" },
    ]);
  });

  it("costs one request its time, and not one for each connection that rests", async () => {
    await warm(5);
    // It says so once a connection has really ended, and not when it only waits for a goodbye
    let ended = 0;
    opened.pool.on("remove", () => {
      ended += 1;
    });
    // They have rested for longer than the limit
    await wait(LIMIT + 100);
    line.goSilent();
    line.forget();
    expect(codeOf((await timed(db.user.count())).error)).toBe("TIMEOUT");
    const { ms, error } = await timed(Promise.all([add("one"), add("two"), add("three")]));
    expect(codeOf(error)).toBe("stored");
    expect(ms).toBeLessThan(LIMIT);
    expect(ended).toBe(5);
  });

  it("a page hears that it didn't load, and loads it afterwards", async () => {
    const tracked = trackPrisma(db);
    const storage = storageOf(tracked);
    if (storage === undefined) {
      throw new Error("trackPrisma's client carries no storage adapter");
    }
    const board = await seed(direct);
    const { app } = await startApp({ db: tracked, storage });
    try {
      const { socket } = await app.connect(as(board.ada));
      const load = (): Promise<{ readonly ok: boolean }> =>
        emitWithAck(socket, "qd:col:sub", { s: "taskService", c: "board", scope: board.p1 });
      line.goSilent();
      const started = performance.now();
      expect((await load()).ok).toBe(false);
      expect(performance.now() - started).toBeLessThan(2 * LIMIT + SLACK);
      line.forget();
      expect((await load()).ok).toBe(true);
    } finally {
      line.cut();
      await app.close();
    }
  }, 15_000);

  it("the tracked client says the same", async () => {
    const tracked = trackPrisma(db);
    await add("before");
    line.goSilent();
    const { error } = await timed(tracked.user.updateMany({ data: { name: "after" } }));
    expect(codeOf(error)).toBe("TIMEOUT");
    expect(isUnknownOutcome(error)).toBe(true);
  });

  it("a client that the app has extended says the same", async () => {
    const extended = connect(line.url, SETTINGS, (options) =>
      new PrismaClient(options).$extends({
        model: { user: { byEmail: (email: string) => db.user.findUnique({ where: { email } }) } },
      }),
    );
    await add("before");
    expect(await extended.client.user.byEmail(emailOf("before"))).not.toBeNull();
    line.loseAnswerTo("INSERT", "closed");
    const { error } = await timed(extended.client.user.create({ data: maybe }));
    await extended.client.$disconnect();
    await extended.pool.end();
    expect(codeOf(error)).toBe("TIMEOUT");
  });
});
