// When nobody knows whether a write is stored (`lostAnswers.ts`), and what the
// tracked client hands over then: against PGlite, behind a line that loses
// answers (`test/prisma/lossyLine.ts`), in each of the three ways to write.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LossyLine, noAnswer, notStored, stored } from "../../test/prisma/lossyLine";
import { QuickdrawError } from "../protocol/errors";
import { toQuickdrawError } from "../server/pipeline/errors";
import { storageOf } from "../server/storage";
import type { FlushOrigin, FlushSink } from "../server/uow/flushSink";
import { valuesOf } from "../server/uow/records";
import type { WriteRecord } from "../server/uow/types";
import { createRecordingSink } from "../testing/recordingSink";
import {
  captureLogger,
  createHarness,
  INTEREST,
  nextTick,
  type Harness,
} from "./__tests__/harness";
import { nameOfKey } from "../server/uow/keys";
import { leavesOpen, refusesCommit } from "./lostAnswers";
import { isUnknownOutcome } from "./index";
import type { TrackedTransaction } from "./tracked";
import { trackPrisma, type TrackPrismaOptions } from "./trackPrisma";

const line = new LossyLine();
let h: Harness;
let userId: string;
let projectId: string;
let memberId: string;

beforeAll(async () => {
  h = await createHarness({ line });
}, 60_000);

afterAll(async () => {
  await h.close();
});

beforeEach(async () => {
  await h.database.reset();
  ({ userId, projectId } = await h.seed());
  const member = await h.prisma.projectMember.create({
    data: { projectId, userId, role: "Admin" },
  });
  memberId = member.id;
});

afterEach(() => {
  vi.useRealTimers();
  line.reset();
});

/** Errors as Prisma's client and the driver adapters make them: told by their name, their code and their cause. */
const named = (name: string, members: object): Error =>
  Object.assign(new Error(`a ${name}`), { name }, members);
const known = (code: string): Error => named("PrismaClientKnownRequestError", { code });
const adapter = (kind: string): Error => named("DriverAdapterError", { cause: { kind } });
/** What `pg` says in its own words. Only the line to the database knows what that means. */
const inItsOwnWords = (): Error => new Error("Connection terminated unexpectedly");

describe("an error that comes instead of an answer", () => {
  it.each([
    ...["P2028", "P2034", "P2002", "P2003", "P2011"].map((code) => [code, known(code)] as const),
    ...[
      "TransactionWriteConflict",
      "UniqueConstraintViolation",
      "ForeignKeyConstraintViolation",
      "RestrictViolation",
      "NullConstraintViolation",
    ].map((kind) => [kind, adapter(kind)] as const),
    ["quickdraw's CONFLICT", new QuickdrawError("CONFLICT", "Taken")] as const,
  ])("refuses a COMMIT: %s", (_name, error) => {
    expect(refusesCommit(error)).toBe(true);
    expect(leavesOpen(error)).toBe(false);
  });

  it.each([
    ["TIMEOUT", noAnswer()],
    ["Prisma's error around TIMEOUT", known("TIMEOUT")],
    ["P1008", known("P1008")],
    ["P1017", known("P1017")],
    ["SocketTimeout", adapter("SocketTimeout")],
    ["ConnectionClosed", adapter("ConnectionClosed")],
  ])("leaves each kind of write open: %s", (_name, error) => {
    expect(refusesCommit(error)).toBe(false);
    expect(leavesOpen(error)).toBe(true);
  });

  it.each([
    ["the driver's own words", inItsOwnWords()],
    ["a kind that isn't listed", adapter("postgres")],
    ["a wrong input", named("PrismaClientValidationError", {})],
    ["nothing at all", undefined],
    ["a word", "gone"],
  ])("leaves only a COMMIT open: %s", (_name, error) => {
    expect(refusesCommit(error)).toBe(false);
    expect(leavesOpen(error)).toBe(false);
  });

  it("is what the app says it is, for its own database", () => {
    const gone = (error: unknown): boolean =>
      error instanceof Error && error.message.includes("terminated");
    expect(leavesOpen(inItsOwnWords(), gone)).toBe(true);
    expect(leavesOpen(known("P2002"), gone)).toBe(false);
    expect(leavesOpen(noAnswer(), () => false)).toBe(true);
  });

  it("counts as one that nobody knows when the app's answer throws", () => {
    const broken = (): boolean => {
      throw new Error("a bug in the app");
    };
    expect(leavesOpen(known("P2002"), broken)).toBe(true);
  });
});

interface Told {
  readonly writes: readonly WriteRecord[];
  readonly origin: FlushOrigin;
}

/** A unit of a dispatcher that asks what became of lost writes, as `trackPrisma`'s client sees one. */
function dispatcher(options: TrackPrismaOptions = {}) {
  const db = trackPrisma(h.database.served, {
    interest: INTEREST,
    logger: captureLogger(),
    development: false,
    ...options,
  });
  const unitOfWork = storageOf(db)?.unitOfWork;
  if (unitOfWork === undefined) {
    throw new Error("trackPrisma's client carries no storage adapter");
  }
  const told: Told[] = [];
  const over: number[] = [];
  const flushed = createRecordingSink();
  const sink: FlushSink = {
    flush: flushed.flush,
    lost(writes, origin) {
      const index = told.push({ writes, origin }) - 1;
      return { known: () => over.push(index) };
    },
  };
  /** Runs `fn` as a method call does, and gives what it threw. */
  const call = async (fn: () => Promise<unknown>): Promise<unknown> => {
    const unit = unitOfWork.begin({
      service: "chatService",
      method: "removeUser",
      requestId: "r1",
      transport: "socket",
      sink,
    });
    const error = await unit.run(fn).then(
      () => undefined,
      (why: unknown) => why,
    );
    await unit.flush();
    return error;
  };
  return { db, call, sink, told, over, flushed, unitOfWork };
}

type Db = ReturnType<typeof dispatcher>["db"];
type Tx = TrackedTransaction<Db>;

/** Takes the member out, in each of the three ways. */
const ways = {
  "a transaction": {
    picked: "COMMIT",
    take: (db: Db) =>
      db.$transaction(async (tx) => {
        await tx.projectMember.delete({ where: { id: memberId } });
      }),
  },
  "one write": {
    picked: "write",
    take: (db: Db) => db.projectMember.delete({ where: { id: memberId } }),
  },
  "a batch": {
    picked: "COMMIT",
    take: (db: Db) =>
      db.$transaction([
        db.projectMember.delete({ where: { id: memberId } }),
        db.user.update({ where: { id: userId }, data: { name: "Alone" } }),
      ]),
  },
} as const;
type Way = keyof typeof ways;
const all = Object.keys(ways) as Way[];

const isMember = async (): Promise<boolean> =>
  (await h.prisma.projectMember.count({ where: { id: memberId } })) === 1;

describe("a write whose answer gets lost", () => {
  it.each(all)("is handed over with where it came from: %s", async (way) => {
    const { picked, take } = ways[way];
    const { db, call, told, over, flushed } = dispatcher();
    line.next(picked, stored());
    expect(await call(() => take(db))).toMatchObject({ code: "TIMEOUT" });
    expect(await isMember()).toBe(false);
    expect(told).toHaveLength(1);
    expect(told[0]?.origin).toEqual({
      service: "chatService",
      method: "removeUser",
      requestId: "r1",
      transport: "socket",
    });
    expect(told[0]?.writes).toContainEqual(
      expect.objectContaining({ model: "projectMember", id: memberId, op: "delete" }),
    );
    // Whether it's stored is up to the look: the call itself flushes nothing.
    expect(flushed.flushes).toEqual([]);
    expect(over).toEqual([]);
  });

  it.each(all)("is handed over before the app hears the error: %s", async (way) => {
    const { picked, take } = ways[way];
    const { db, call, told } = dispatcher();
    line.next(picked, notStored());
    await call(async () => {
      await expect(take(db)).rejects.toMatchObject({ code: "TIMEOUT" });
      expect(told).toHaveLength(1);
    });
  });

  it.each(all)("is handed over after a second without a word: %s", async (way) => {
    const { picked, take } = ways[way];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { db, call, told, over, flushed } = dispatcher();
    const held = line.hold(picked);
    const taking = call(() => take(db));
    await held.stored;
    vi.advanceTimersByTime(999);
    expect(told).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(told).toHaveLength(1);
    expect(told[0]?.writes).toContainEqual(
      expect.objectContaining({ model: "projectMember", id: memberId, op: "delete" }),
    );
    // The answer comes after all: that ends the doubt, and all goes on as always.
    held.answer();
    expect(await taking).toBeUndefined();
    expect(over).toEqual([0]);
    expect(flushed.writes()).toContainEqual(
      expect.objectContaining({ id: memberId, op: "delete", before: expect.anything() }),
    );
  });

  it.each(all)("is told once, though the error comes after that second: %s", async (way) => {
    const { picked, take } = ways[way];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { db, call, told, over } = dispatcher();
    const held = line.hold(picked);
    const taking = call(() => take(db));
    await held.stored;
    vi.advanceTimersByTime(1_000);
    held.lose();
    expect(await taking).toMatchObject({ code: "TIMEOUT" });
    expect(told).toHaveLength(1);
    expect(over).toEqual([]);
  });

  it("goes to the attached dispatcher when it's in no unit", async () => {
    const { db, sink, told, unitOfWork } = dispatcher();
    unitOfWork.attach?.(sink, captureLogger());
    line.next("write", stored());
    await expect(ways["one write"].take(db)).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(told.map(({ origin }) => origin)).toEqual([
      { requestId: expect.any(String), transport: "internal" },
    ]);
  });

  it("goes to the unit that would have flushed it, from a unit inside that one", async () => {
    const { db, call, told, unitOfWork } = dispatcher();
    const inner = { flush: () => Promise.resolve(), lost: vi.fn(() => undefined) };
    line.next("write", stored());
    await call(async () => {
      const unit = unitOfWork.begin({ requestId: "r2", transport: "internal", sink: inner });
      await unit.run(() => ways["one write"].take(db));
    });
    expect(told.map(({ origin }) => origin.requestId)).toEqual(["r1"]);
    expect(inner.lost).not.toHaveBeenCalled();
  });

  it.each(all)("does no harm when looking for it fails: %s", async (way) => {
    const { picked, take } = ways[way];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const errors: string[] = [];
    const { db, call, sink } = dispatcher({
      logger: { ...captureLogger(), error: (message) => errors.push(message) },
    });
    Object.assign(sink, {
      lost: () => {
        throw new Error("a policy of the app's own broke");
      },
    });
    // The app hears its own error, and not that one.
    line.next(picked, notStored());
    expect(await call(() => take(db))).toMatchObject({ code: "TIMEOUT" });
    // And from the clock it would end the process.
    const held = line.hold(picked);
    const taking = call(() => take(db));
    await held.stored;
    vi.advanceTimersByTime(1_000);
    held.answer();
    expect(await taking).toBeUndefined();
    expect(errors).toEqual([
      expect.stringContaining("Nobody looks for a write"),
      expect.stringContaining("Nobody looks for a write"),
    ]);
  });

  it("goes to nobody when the sink doesn't ask, and sets no timer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const held = line.hold("COMMIT");
    const quiet = h.inUnit(() => ways["a transaction"].take(h.db as unknown as Db));
    await held.stored;
    // Prisma's own, for the time of the transaction.
    const own = vi.getTimerCount();
    held.answer();
    await quiet;
    const { db, call } = dispatcher();
    await h.prisma.projectMember.create({ data: { id: memberId, projectId, userId, role: "x" } });
    const asked = line.hold("COMMIT");
    const followed = call(() => ways["a transaction"].take(db));
    await asked.stored;
    expect(vi.getTimerCount()).toBe(own + 1);
    asked.answer();
    await followed;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("a write that isn't stored for sure", () => {
  it.each([
    ["Prisma's own no", known("P2034")],
    ["the adapter's own no", adapter("TransactionWriteConflict")],
    ["quickdraw's own no", new QuickdrawError("CONFLICT", "Taken")],
  ])("isn't handed over when its COMMIT is refused: %s", async (_name, error) => {
    const { db, call, told } = dispatcher();
    line.next("COMMIT", notStored(error));
    expect(await call(() => ways["a transaction"].take(db))).toBeDefined();
    expect(told).toEqual([]);
  });

  it("isn't handed over when the transaction's time was over before its COMMIT", async () => {
    const { db, call, told } = dispatcher();
    const error = await call(() =>
      db.$transaction(
        async (tx) => {
          await tx.projectMember.delete({ where: { id: memberId } });
          await new Promise((go) => {
            setTimeout(go, 120);
          });
        },
        { timeout: 40 },
      ),
    );
    expect(error).toMatchObject({ code: "P2028" });
    expect(await isMember()).toBe(true);
    expect(told).toEqual([]);
  });

  it("isn't handed over when the callback threw, whatever it threw", async () => {
    const { db, call, told } = dispatcher();
    const error = await call(() =>
      db.$transaction(async (tx) => {
        await tx.projectMember.delete({ where: { id: memberId } });
        throw noAnswer();
      }),
    );
    expect(error).toMatchObject({ code: "TIMEOUT" });
    expect(await isMember()).toBe(true);
    expect(told).toEqual([]);
  });

  it.each(["one write", "a batch"] as const)(
    "isn't handed over when the database says no: %s",
    async (way) => {
      const { db, call, told } = dispatcher();
      const twice = db.projectMember.update({
        where: { id: memberId },
        data: { projectId: "no such project" },
      });
      const error = await call(() =>
        way === "one write" ? twice : db.$transaction([twice, db.user.count()]),
      );
      expect(error).toMatchObject({ code: "P2003" });
      expect(told).toEqual([]);
    },
  );
});

describe("an error in words that nobody knows", () => {
  it("is about the COMMIT once the callback has returned", async () => {
    const { db, call, told } = dispatcher();
    line.next("COMMIT", stored(inItsOwnWords()));
    expect(await call(() => ways["a transaction"].take(db))).toMatchObject({
      message: expect.stringContaining("terminated") as string,
    });
    expect(told).toHaveLength(1);
  });

  it.each(["one write", "a batch"] as const)(
    "can be about anything otherwise, unless the app says what it means: %s",
    async (way) => {
      const { picked, take } = ways[way];
      const plain = dispatcher();
      line.next(picked, notStored(inItsOwnWords()));
      expect(await plain.call(() => take(plain.db))).toBeDefined();
      expect(plain.told).toEqual([]);

      const heard: unknown[] = [];
      const told = dispatcher({
        isUnknownOutcome: (error) => {
          heard.push(error);
          return String(error).includes("terminated");
        },
      });
      line.next(picked, stored(inItsOwnWords()));
      expect(await told.call(() => take(told.db))).toBeDefined();
      expect(heard).toHaveLength(1);
      expect(told.told).toHaveLength(1);
    },
  );

  it("is Prisma's own word when the adapter says that the line broke", async () => {
    const { db, call, told } = dispatcher();
    line.next("write", stored(adapter("ConnectionClosed")));
    expect(await call(() => ways["one write"].take(db))).toMatchObject({ code: "P1017" });
    expect(told).toHaveLength(1);
  });

  it("must be told by a function", () => {
    expect(() =>
      trackPrisma(h.prisma, { isUnknownOutcome: "TIMEOUT" as unknown as () => boolean }),
    ).toThrow("isUnknownOutcome must be a function");
  });
});

describe("what is handed over of one write", () => {
  const member = (values: object) => ({ projectId, userId, role: "Admin", ...values });

  /**
   * Loses the answer to `write`, and gives the records nobody knows the end
   * of. Prisma runs some writes in a transaction of its own, and then it's the
   * COMMIT of that one whose answer is lost.
   */
  async function lost(
    write: (db: Db) => Promise<unknown>,
    options?: TrackPrismaOptions,
  ): Promise<readonly WriteRecord[]> {
    const { db, call, told } = dispatcher(options);
    line.next("write", stored());
    line.next("COMMIT", stored());
    expect(await call(() => write(db))).toMatchObject({ code: "TIMEOUT" });
    line.reset();
    return told.flatMap(({ writes }) => writes);
  }

  it("a delete by another key: what the key says, under a name made of it", async () => {
    const pair = { projectId, userId };
    expect(
      await lost((db) => db.projectMember.delete({ where: { projectId_userId: pair } })),
    ).toEqual([
      {
        model: "projectMember",
        id: `?${JSON.stringify(pair)}`,
        op: "delete",
        fields: [],
        before: pair,
      },
    ]);
  });

  it.each([
    ["a role that the row must not have", { role: { not: "Read" } }, {}],
    ["a role that it must have", { role: "Admin" }, { role: "Admin" }],
    ["the same as a filter", { role: { equals: "Admin" } }, { role: "Admin" }],
    ["a condition on its project", { project: { archived: false, name: "Launch" } }, {}],
    ["one that is turned around", { NOT: { role: "Read" } }, {}],
  ])(
    "a guarded delete by another key: nothing but the key names the row (%s)",
    async (_name, guard, values) => {
      const pair = { projectId, userId };
      await h.prisma.project.update({ where: { id: projectId }, data: { name: "Launch" } });
      expect(
        await lost((db) =>
          db.projectMember.delete({ where: { projectId_userId: pair, ...guard } }),
        ),
      ).toEqual([
        {
          model: "projectMember",
          id: `?${JSON.stringify(pair)}`,
          op: "delete",
          fields: [],
          // The row was deleted, so it had what the guard asked for.
          before: { ...pair, ...values },
        },
      ]);
    },
  );

  it("a guarded delete by a key of one column: by that column", async () => {
    const guest = { email: "guest@example.com", image: "guest.png" };
    const options = { interest: { user: ["image"] } };
    const id = `?${JSON.stringify({ email: guest.email })}`;
    const record = { model: "user", id, op: "delete", fields: [] };
    for (const [image, values] of [
      [{ not: "ada.png" }, {}],
      ["guest.png", { before: { image: "guest.png" } }],
    ] as const) {
      await h.prisma.user.create({ data: guest });
      expect(
        await lost((db) => db.user.delete({ where: { email: guest.email, image } }), options),
      ).toEqual([{ ...record, ...values }]);
    }
  });

  it("a delete by nothing but the id: the id", async () => {
    expect(await lost((db) => db.projectMember.delete({ where: { id: memberId } }))).toEqual([
      { model: "projectMember", id: memberId, op: "delete", fields: [] },
    ]);
  });

  it("a delete by the id and more: the id, and what else it names", async () => {
    expect(
      await lost((db) => db.projectMember.delete({ where: { id: memberId, userId } })),
    ).toEqual([
      { model: "projectMember", id: memberId, op: "delete", fields: [], before: { userId } },
    ]);
  });

  it("a deleteMany: the rows it read first", async () => {
    expect(await lost((db) => db.projectMember.deleteMany({ where: { projectId } }))).toEqual([
      { model: "projectMember", id: memberId, op: "delete", fields: [], before: member({}) },
    ]);
  });

  it.each([
    ["a plain value", { role: "Read" }],
    ["a value to set", { role: { set: "Read" } }],
  ])("an update: whose row it is, and the old and the new value (%s)", async (_name, data) => {
    const record = {
      model: "projectMember",
      id: memberId,
      op: "update",
      fields: ["role"],
      before: { role: "Admin" },
      after: member({ role: "Read" }),
    };
    const where = { id: memberId };
    expect(await lost((db) => db.projectMember.update({ where, data }))).toEqual([record]);
    await h.prisma.projectMember.update({ where, data: { role: "Admin" } });
    expect(await lost((db) => db.projectMember.updateMany({ where, data }))).toEqual([record]);
    await h.prisma.projectMember.update({ where, data: { role: "Admin" } });
    expect(
      await lost((db) => db.projectMember.updateManyAndReturn({ where, data, select: {} })),
    ).toEqual([record]);
  });

  it("an upsert of a row that is there: as an update", async () => {
    expect(
      await lost((db) =>
        db.projectMember.upsert({
          where: { id: memberId },
          update: { role: "Read" },
          create: { projectId, userId, role: "Read" },
        }),
      ),
    ).toEqual([expect.objectContaining({ id: memberId, op: "update", before: { role: "Admin" } })]);
  });

  it("an update of columns nobody asked for: the ids its where names, or another key of one row", async () => {
    const data = { serviceAccess: {} };
    const record = { model: "user", id: userId, op: "update", fields: ["serviceAccess"] };
    const { email } = await h.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(await lost((db) => db.user.update({ where: { id: userId }, data }))).toEqual([record]);
    expect(
      await lost((db) => db.user.updateMany({ where: { id: { in: [userId] } }, data })),
    ).toEqual([record]);
    const byEmail = { ...record, id: nameOfKey({ email }) };
    expect(await lost((db) => db.user.update({ where: { email }, data }))).toEqual([byEmail]);
    // That one may find many rows, or none.
    expect(await lost((db) => db.user.updateMany({ where: { email }, data }))).toEqual([]);
  });

  it("an upsert that read nothing: the id its where names, as a row that may have been there", async () => {
    expect(
      await lost((db) =>
        db.user.upsert({
          where: { id: userId },
          update: { serviceAccess: {} },
          create: { email: "ada@example.com", name: "Ada" },
        }),
      ),
    ).toEqual([
      {
        model: "user",
        id: userId,
        op: "create",
        fields: ["email", "name", "serviceAccess"],
        mayHaveExisted: true,
      },
    ]);
  });

  it("an update that changes the key it's found by: the row as it's found from then on", async () => {
    const { email } = await h.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const [write] = await lost((db) =>
      db.user.update({ where: { email }, data: { email: { set: "new@example.com" } } }),
    );
    expect(write?.id).toBe(nameOfKey({ email: "new@example.com" }));
  });

  it("nothing of a table without an id: nobody could look for its rows", async () => {
    const key = { identifier: "ada", token: "t-1" };
    await h.prisma.verificationToken.create({ data: { ...key, expires: new Date() } });
    expect(
      await lost((db) =>
        db.verificationToken.update({
          where: { identifier_token: key },
          data: { expires: new Date(0) },
        }),
      ),
    ).toEqual([]);
  });

  it("a create: the rows that have an id, with the columns somebody asked for", async () => {
    const task = (id: string) => ({ id, projectId, title: "New" });
    const record = (id: string) => ({
      model: "task",
      id,
      op: "create",
      fields: ["id", "projectId", "title"],
      after: { projectId },
    });
    expect(await lost((db) => db.task.create({ data: task("t-1") }))).toEqual([record("t-1")]);
    expect(await lost((db) => db.task.createMany({ data: [task("t-2"), task("t-3")] }))).toEqual([
      record("t-2"),
      record("t-3"),
    ]);
    expect(
      await lost((db) => db.task.createManyAndReturn({ data: [task("t-4")], select: {} })),
    ).toEqual([record("t-4")]);
    // Those that were there already aren't new.
    expect(
      await lost((db) => db.task.createMany({ data: [task("t-5")], skipDuplicates: true })),
    ).toEqual([{ ...record("t-5"), mayHaveExisted: true }]);
    const { email, name } = { email: "bob@example.com", name: "Bob" };
    expect(await lost((db) => db.user.create({ data: { email, name } }))).toEqual([]);
  });

  it("an upsert that found no row: the new one, by its id or by the key that finds it", async () => {
    const created = { projectId, title: "New" };
    const upsert = (id: string, create: object) => (db: Db) =>
      db.task.upsert({ where: { id }, update: {}, create: { ...created, ...create } });
    expect(await lost(upsert("t-1", { id: "t-1" }))).toEqual([
      expect.objectContaining({ id: "t-1", op: "create", after: { projectId } }),
    ]);
    // It gets an id that nobody knows, and not the one that was looked for.
    expect(await lost(upsert("t-2", {}))).toEqual([]);
    const pair = { projectId, userId: await h.seed("Bo").then((other) => other.userId) };
    const found = { where: { projectId_userId: pair }, create: { ...pair, role: "Read" } };
    for (const update of [{}, { role: "Read" }]) {
      expect(await lost((db) => db.projectMember.upsert({ ...found, update }))).toEqual([
        expect.objectContaining({ id: nameOfKey(pair), op: "create" }),
      ]);
      await h.prisma.projectMember.deleteMany({ where: pair });
    }
  });

  it("what an update gives its row, as far as a look can compare it, and beside the record", async () => {
    const { id } = await h.prisma.task.create({ data: { projectId, title: "Old" } });
    const data = {
      title: { set: "New" },
      notes: "x".repeat(201),
      pinned: true,
      assigneeId: null,
      createdAt: new Date(0),
      ordinal: { increment: 1 },
      details: { a: 1 },
    };
    const given = {
      values: { title: "New", pinned: true, assigneeId: null, createdAt: new Date(0) },
      counted: ["ordinal"],
    };
    const one = await lost((db) => db.task.update({ where: { id }, data }));
    const inside = await lost((db) =>
      db.$transaction(async (tx) => await tx.task.update({ where: { id }, data })),
    );
    for (const writes of [one, inside]) {
      expect(writes.map(valuesOf)).toEqual([given]);
      expect(Object.keys(writes[0] ?? {})).not.toContain("values");
    }
  });

  it("not what only the database can work out", async () => {
    const { id } = await h.prisma.task.create({ data: { projectId, title: "Count", ordinal: 1 } });
    const other = await h.prisma.project.create({ data: { name: "Other", ownerId: userId } });
    const interest = { task: ["projectId", "ordinal"] };
    expect(
      await lost((db) => db.task.update({ where: { id }, data: { ordinal: { increment: 1 } } }), {
        interest,
      }),
    ).toEqual([
      {
        model: "task",
        id,
        op: "update",
        fields: ["ordinal"],
        before: { ordinal: 1 },
        after: { projectId },
      },
    ]);
    const project = { connect: { id: other.id } };
    expect(
      await lost((db) => db.task.update({ where: { id }, data: { project } }), { interest }),
    ).toEqual([
      {
        model: "task",
        id,
        op: "update",
        fields: ["project", "projectId", "ordinal"],
        before: { projectId, ordinal: 2 },
      },
    ]);
  });
});

describe("the error of a write", () => {
  const guest = { email: "bob@example.com", name: "Bob" };
  const token = { identifier: "ada", token: "t-1", expires: new Date(0) };

  /** What the app hears when the answer to `work` is lost, with a server that looks or without one. */
  async function errorOf(work: (db: Db) => Promise<unknown>, picked: "COMMIT" | "write") {
    const { db, call } = dispatcher();
    line.next(picked, stored());
    const error = await call(() => work(db));
    await h.prisma.user.deleteMany({ where: { email: guest.email } });
    await h.prisma.verificationToken.deleteMany();
    line.next(picked, stored());
    const alone = await work(h.db as unknown as Db).catch((why: unknown) => why);
    expect(isUnknownOutcome(alone)).toBe(isUnknownOutcome(error));
    return error;
  }

  it.each([
    ["a create whose id nobody knows", "write", (db: Db) => db.user.create({ data: guest })],
    [
      "a transaction with nothing but that",
      "COMMIT",
      (db: Db) => db.$transaction(async (tx) => await tx.user.create({ data: guest })),
    ],
    [
      "a batch with nothing but such",
      "COMMIT",
      (db: Db) => db.$transaction([db.user.create({ data: guest }), db.user.count()]),
    ],
    [
      "a table that can't be tracked",
      "write",
      (db: Db) => db.verificationToken.create({ data: token }),
    ],
    [
      "raw SQL",
      "write",
      (db: Db) => db.$executeRaw`UPDATE "User" SET name = 'Eve' WHERE id = ${userId}`,
    ],
    [
      "raw SQL with an answer",
      "write",
      (db: Db) => db.$queryRaw`UPDATE "User" SET name = 'Eve' WHERE id = ${userId} RETURNING id`,
    ],
    [
      "a batch with nothing but such",
      "COMMIT",
      (db: Db) =>
        db.$transaction([
          db.user.count(),
          db.$queryRaw`UPDATE "User" SET name = 'Eve' WHERE id = ${userId} RETURNING id`,
        ]),
    ],
    [
      "a SELECT that is marked as a write",
      "COMMIT",
      (db: Db) => db.$transaction([db.user.count(), db.$queryRaw`/* writes */ SELECT 1 AS one`]),
    ],
  ] as const)("says that it may be stored: %s", async (_name, picked, work) => {
    const error = await errorOf(work, picked);
    expect(isUnknownOutcome(error)).toBe(true);
    expect(isUnknownOutcome(new Error("Couldn't add Bob", { cause: error }))).toBe(true);
  });

  it("says so of a batch with a write, though only a read in it may have failed", async () => {
    const { db, call } = dispatcher();
    line.next("COMMIT", notStored(adapter("ConnectionClosed")));
    const rename = db.user.update({ where: { id: userId }, data: { name: "Eve" } });
    const error = await call(() => db.$transaction([rename, db.user.count()]));
    expect(isUnknownOutcome(error)).toBe(true);
  });

  it("doesn't say so of a batch that only reads", async () => {
    const { db, call, told } = dispatcher();
    line.next("COMMIT", notStored(known("P1017")));
    const error = await call(() =>
      db.$transaction([db.user.count(), db.$queryRaw`SELECT 1 AS one`]),
    );
    expect(error).toMatchObject({ code: "P1017" });
    expect(isUnknownOutcome(error)).toBe(false);
    expect(toQuickdrawError(error).code).toBe("INTERNAL");
    expect(told).toEqual([]);
  });

  it.each([
    ["nothing at all", () => Promise.resolve()],
    ["reads", async (tx) => void (await tx.user.findMany())],
    ["a raw read", async (tx) => void (await tx.$queryRaw`SELECT 1 AS one`)],
    ["a raw read of a text", async (tx) => void (await tx.$queryRawUnsafe(" select 1 AS one"))],
    [
      "a read in a savepoint",
      async (tx) => void (await tx.$transaction(async (inner) => await inner.user.count())),
    ],
    [
      "a write in a savepoint that was taken back",
      async (tx) => {
        const taken = tx.$transaction(async (inner) => {
          await inner.user.update({ where: { id: userId }, data: { name: "Eve" } });
          throw new Error("changed my mind");
        });
        await expect(taken).rejects.toThrow("changed my mind");
      },
    ],
  ] satisfies [string, (tx: Tx) => Promise<void>][])(
    "doesn't say so of a transaction that stores nothing: %s",
    async (_name, work) => {
      const { db, call, told } = dispatcher();
      line.next("COMMIT", notStored());
      const error = await call(() => db.$transaction(work));
      expect(error).toMatchObject({ code: "TIMEOUT" });
      expect(isUnknownOutcome(error)).toBe(false);
      expect(told).toEqual([]);
    },
  );

  it.each([
    [
      "a write in a savepoint",
      async (tx) => {
        await tx.$transaction(async (inner) => {
          await inner.$transaction(async (last) => {
            await last.user.create({ data: guest });
          });
        });
      },
    ],
    [
      "raw SQL in a savepoint",
      async (tx) => {
        await tx.$transaction(async (inner) => {
          await inner.$executeRaw`UPDATE "User" SET name = 'Eve' WHERE id = ${userId}`;
        });
      },
    ],
    [
      "raw SQL",
      async (tx) => void (await tx.$executeRaw`UPDATE "User" SET name = 'Eve' WHERE id = 'x'`),
    ],
    [
      "raw SQL with an answer",
      async (tx) => {
        await tx.$queryRaw`UPDATE "User" SET name = 'Eve' WHERE id = ${userId} RETURNING id`;
      },
    ],
    [
      "a table that can't be tracked",
      async (tx) => void (await tx.verificationToken.create({ data: token })),
    ],
  ] satisfies [string, (tx: Tx) => Promise<void>][])(
    "says so of a transaction whose only write is one that is easy to miss: %s",
    async (_name, work) => {
      const { db, call } = dispatcher();
      line.next("COMMIT", stored());
      expect(isUnknownOutcome(await call(() => db.$transaction(work)))).toBe(true);
    },
  );

  it("doesn't say so when it's refused, or when it's in a transaction that never got to its COMMIT", async () => {
    const { db, call } = dispatcher();
    const twice = db.projectMember.create({ data: { projectId, userId, role: "Read" } });
    const refused = await call(() => twice);
    expect(refused).toMatchObject({ code: "P2002" });
    expect(isUnknownOutcome(refused)).toBe(false);
    const inside = await call(() => db.$transaction(() => Promise.reject(noAnswer())));
    expect(inside).toMatchObject({ code: "TIMEOUT" });
    expect(isUnknownOutcome(inside)).toBe(false);
  });
});

describe("a batch", () => {
  it("hands over what each of its statements tries, though two of them delete by a key", async () => {
    const other = await h.prisma.user.create({ data: { email: "bob@example.com", name: "Bob" } });
    await h.prisma.projectMember.create({
      data: { projectId, userId: other.id, role: "Read" },
    });
    const { db, call, told } = dispatcher();
    const out = (who: string) =>
      db.projectMember.delete({ where: { projectId_userId: { projectId, userId: who } } });
    line.next("COMMIT", stored());
    expect(await call(() => db.$transaction([out(userId), out(other.id)]))).toMatchObject({
      code: "TIMEOUT",
    });
    expect(told).toHaveLength(1);
    expect(told[0]?.writes.map(({ before }) => before)).toEqual([
      { projectId, userId },
      { projectId, userId: other.id },
    ]);
  });

  it("begins its second anew with each statement, since nothing is sent before all are there", async () => {
    const { db, call, told, over } = dispatcher();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // The read that the second statement makes first takes longer than that second.
    line.goSilent();
    const taking = call(() =>
      db.$transaction([
        db.projectMember.delete({ where: { id: memberId } }),
        db.task.deleteMany({ where: { projectId } }),
      ]),
    );
    await nextTick();
    vi.advanceTimersByTime(1_000);
    expect(told).toHaveLength(1);
    const held = line.hold("COMMIT");
    line.goOn();
    await held.stored;
    // What was said before anything was sent no longer counts.
    expect(over).toEqual([0]);
    vi.advanceTimersByTime(1_000);
    expect(told).toHaveLength(2);
    held.answer();
    expect(await taking).toBeUndefined();
    expect(over).toEqual([0, 1]);
  });
});
