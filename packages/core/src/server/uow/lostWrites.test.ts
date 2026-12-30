// When the server looks for a write whose answer got lost, and what it does
// then (`lostWrites.ts`, `lostRows.ts`): by a clock the tests move, and with a
// database in memory whose answers can wait. Each test reads as a list of what
// happened, and in which second. Whom a write takes something from is
// `../access/taken.test.ts`, and the same through a real server
// `../emit/lostWrites.test.ts`.

import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureLogger } from "../__tests__/fixtures";
import type { FindTaken } from "../access/changes";
import type { FindManyArgs, StorageRow } from "../storage";
import { flushWrites, inRevisionOrder } from "./flush";
import type { FlushOrigin } from "./flushSink";
import { nameOfKey } from "./keys";
import { createLostWrites } from "./lostWrites";
import { remember, type Given } from "./records";
import type { WriteRecord } from "./types";

const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  // Whatever was lost, nobody looks for it for ever.
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

/** Moves the clock, and lets everything that is due happen. */
const pass = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

type Same = (held: unknown, wanted: unknown) => boolean;

function matches(row: StorageRow, where: StorageRow, isSame: Same): boolean {
  return Object.entries(where).every(([column, wanted]) => {
    if (column === "OR") {
      return (wanted as StorageRow[]).some((one) => matches(row, one, isSame));
    }
    const listed = (wanted as { readonly in?: readonly unknown[] } | null)?.in;
    return listed === undefined ? isSame(row[column], wanted) : listed.includes(row[column]);
  });
}

/** What makes a text of a decimal. */
const written = {
  toString(this: { readonly digits: string }): string {
    return this.digits;
  },
};

/** A decimal as Prisma reads one: an object of a class, with a text. */
const decimal = (digits: string): object =>
  Object.assign(Object.create(written) as object, { digits });

/** A database in memory. */
class Store {
  readonly rows = new Map<string, StorageRow[]>();
  /** When it was asked, and which table. */
  readonly reads: string[] = [];
  /** `silent` holds back every answer until `answer()`, and `down` refuses to say anything. */
  mood: "well" | "silent" | "down" = "well";
  private readonly begun = performance.now();
  private readonly waiting: (() => void)[] = [];

  seconds(): string {
    return `${(performance.now() - this.begun) / 1_000}s`;
  }

  /** Stores `row` in place of the one with its id. */
  put(model: string, row: StorageRow): void {
    this.remove(model, row.id);
    this.rows.get(model)?.push(row);
  }

  remove(model: string, id: unknown): void {
    this.rows.set(
      model,
      (this.rows.get(model) ?? []).filter((row) => row.id !== id),
    );
  }

  /** Everything that waits is answered with what is stored now, and so is whatever comes. */
  answer(): void {
    this.mood = "well";
    for (const go of this.waiting.splice(0)) {
      go();
    }
  }

  /** What this database refuses to read, as Prisma does it: with an error, or with nothing for a read that is fine. */
  refuses: (model: string, args: FindManyArgs) => Error | undefined = () => undefined;

  /** Whether a column that holds the first is found by the second. */
  isSame: Same = (held, wanted) => held === wanted;

  /** The columns that say which lists a row is in. */
  interest: readonly string[] = [];
  readonly interestOf = (): readonly string[] => this.interest;

  readonly findMany = async (model: string, args: FindManyArgs = {}): Promise<StorageRow[]> => {
    this.reads.push(`${this.seconds()} ${model}`);
    const refusal = this.refuses(model, args);
    if (refusal !== undefined) {
      throw refusal;
    }
    if (this.mood === "down") {
      throw new Error("Can't reach database server");
    }
    if (this.mood === "silent") {
      await new Promise<void>((resolve) => {
        this.waiting.push(resolve);
      });
    }
    const columns = Object.keys(args.select ?? {});
    return (this.rows.get(model) ?? [])
      .filter((row) => matches(row, args.where ?? {}, this.isSame))
      .map((row) => Object.fromEntries(columns.map((column) => [column, row[column]])));
  };
}

/** What Prisma says of a read that doesn't fit the schema. */
const unfit = (text: string): Error =>
  Object.assign(new Error(`Invalid \`findMany()\` invocation:\n\n${text}`), {
    name: "PrismaClientValidationError",
  });

/** Everybody whom the old values name has less, and any write may have taken something. */
const doubt: FindTaken = (writes) => ({
  writes: writes.map((write) => ({ write, columns: ["role"] })),
  changes: [],
  users: new Set(
    writes.flatMap(({ before }) => (typeof before?.userId === "string" ? [before.userId] : [])),
  ),
});

const origin: FlushOrigin = {
  requestId: "r-1",
  transport: "socket",
  service: "chatService",
  method: "takeOut",
};

/** A server's queue of flushes and its looks, with a list of what happened, and when. `leaves` is what an app does as a page leaves. */
function start(name: FindTaken = doubt, leaves: () => void = () => undefined) {
  const store = new Store();
  const logger = captureLogger();
  const events: string[] = [];
  const happens = (what: string): void => {
    events.push(`${store.seconds()} ${what}`);
  };
  let until: Promise<void> | undefined;
  const sink = inRevisionOrder({
    async flush(writes) {
      happens(`told: ${writes.map(({ op, id }) => `${op} ${id}`).join(", ")}`);
      await until;
      until = undefined;
    },
  });
  const flush = (writes: readonly WriteRecord[], from = origin): Promise<void> =>
    flushWrites(writes, { ...from, sink }, logger);
  const looks = createLostWrites({
    storage: store,
    logger,
    inTurn: sink.inTurn,
    flush,
    doubt: name,
    reconnect: ({ users }) => {
      happens(`reconnects: ${[...users].join(", ")}`);
      leaves();
    },
  });
  return {
    store,
    events,
    looks,
    lose: (...writes: WriteRecord[]) => looks.lost(writes, origin),
    /** Somebody writes a message, whose live update leaves in its turn. */
    message: (id: string): void => {
      void flush([{ model: "message", id, op: "create", fields: ["text"] }]);
    },
    /** The next live update to leave takes until the function is called that this returns. */
    hang: (): (() => void) => {
      let end = (): void => undefined;
      until = new Promise((resolve) => {
        end = resolve;
      });
      return end;
    },
    /** The next live update to leave fails. */
    fail: (): void => {
      until = Promise.reject(new Error("the adapter is closed"));
      until.catch(() => undefined);
    },
    entries: logger.entries,
    /** The log without what is only for debugging. */
    log: () =>
      logger.entries
        .filter(({ level }) => level !== "debug")
        .map(({ level, message }) => ({ level, message })),
  };
}

const member = (id: string, change: Partial<WriteRecord>): WriteRecord => ({
  model: "member",
  id,
  op: "update",
  fields: [],
  ...change,
});

/** Somebody's row is deleted. */
const out = (id: string, userId: string): WriteRecord =>
  member(id, { op: "delete", before: { userId, role: "writer" } });

/** Ben's role gives less than before. */
const lowered = member("m1", {
  fields: ["role"],
  before: { userId: "ben", role: "writer" },
  after: { userId: "ben", role: "reader" },
});

const ben = { id: "m1", userId: "ben", role: "writer" };

describe("the first look", () => {
  it("ends before a write leaves that comes a moment later", async () => {
    const { store, events, lose, message } = start();
    store.mood = "silent";
    lose(out("m1", "ben"));
    message("hello");
    await pass(300);
    expect(events).toEqual([]);
    store.answer();
    await pass(0);
    expect(events).toEqual([
      "0.3s told: delete m1",
      "0.3s reconnects: ben",
      "0.3s told: create hello",
    ]);
  });

  it("lets the others go on after a second without an answer, and closes the connections of whoever is named", async () => {
    const { store, events, lose, message } = start();
    store.mood = "silent";
    lose(out("m1", "ben"));
    message("hello");
    await pass(999);
    expect(events).toEqual([]);
    await pass(1);
    expect(events).toEqual(["1s reconnects: ben", "1s told: create hello"]);
    store.answer();
    await pass(0);
  });

  it("says nothing, and closes nothing, when it isn't stored", async () => {
    const { store, events, lose, message } = start();
    store.put("member", ben);
    const lost = lose(out("m1", "ben"));
    message("hello");
    await pass(1_900);
    expect(events).toEqual(["0s told: create hello"]);
    lost?.known();
  });

  it("closes the connections after a second behind a live update that hangs, too, and the server goes on looking", async () => {
    const { store, events, lose, message, hang } = start();
    const goOn = hang();
    message("hangs");
    await pass(0);
    lose(out("m1", "ben"));
    message("waits");
    await pass(6_000);
    // It's found out of the queue. What it tells waits in there.
    expect(store.reads).toEqual(["6s member"]);
    await pass(1_000);
    expect(events).toEqual(["0s told: create hangs", "1s reconnects: ben", "7s reconnects: ben"]);
    goOn();
    await pass(0);
    expect(events.slice(3)).toEqual(["7s told: create waits", "7s told: delete m1"]);
  });

  it("is one read for each table, however many writes were lost", async () => {
    const { store, events, lose, message } = start();
    store.put("chat", { id: "chat-1", role: null });
    const lost = Array.from({ length: 30 }, (_, k) => lose(out(`m${k}`, `user-${k}`)));
    lost.push(lose({ model: "chat", id: "chat-1", op: "delete", fields: [] }));
    message("hello");
    await pass(0);
    expect(store.reads).toEqual(["0s member", "0s chat"]);
    expect(events).toHaveLength(61);
    expect(events.at(-1)).toBe("0s told: create hello");
    lost.at(-1)?.known();
  });

  it("waits in the queue once for everything that gets lost meanwhile", async () => {
    const { store, lose } = start();
    store.mood = "silent";
    lose(out("m1", "ben"));
    await pass(100);
    // The first look is out by now, so these need another one.
    lose(out("m2", "cyd"));
    lose(out("m3", "dan"));
    await pass(100);
    store.answer();
    await pass(0);
    expect(store.reads).toEqual(["0s member", "0.2s member"]);
  });

  it("tells one after another what several calls have written", async () => {
    const { events, lose, hang } = start();
    lose(out("m1", "ben"));
    lose({ model: "message", id: "not for ben", op: "delete", fields: [] });
    const goOn = hang();
    await pass(500);
    expect(events).toEqual(["0s told: delete m1"]);
    goOn();
    await pass(0);
    expect(events.slice(1)).toEqual(["0.5s reconnects: ben", "0.5s told: delete not for ben"]);
  });

  it("has what an app writes as a page leaves wait for its turn", async () => {
    const { events, lose, message } = start(doubt, () => message("somebody left"));
    lose(out("m1", "ben"));
    message("hello");
    await pass(0);
    expect(events).toEqual([
      "0s told: delete m1",
      "0s reconnects: ben",
      "0s told: create hello",
      "0s told: create somebody left",
    ]);
  });

  it("belongs to no call", async () => {
    const calls = new AsyncLocalStorage<string>();
    const { store, looks } = start();
    const readIn: unknown[] = [];
    const { findMany } = store;
    Object.assign(store, {
      findMany: async (...args: Parameters<typeof findMany>) => {
        readIn.push(calls.getStore());
        return await findMany(...args);
      },
    });
    store.put("member", ben);
    const lost = calls.run("a call", () => looks.lost([out("m1", "ben")], origin));
    await pass(2_000);
    expect(readIn).toEqual([undefined, undefined]);
    lost?.known();
  });
});

describe("the looks after it", () => {
  /** When the reads came, in seconds. */
  const seconds = (reads: readonly string[]): number[] => reads.map((read) => parseFloat(read));

  it("come every 2 seconds, until 2 minutes after the first", async () => {
    const { store, events, lose } = start();
    store.put("member", ben);
    lose(out("m1", "ben"));
    await pass(10 * MINUTE);
    expect(seconds(store.reads)).toEqual(Array.from({ length: 61 }, (_, k) => 2 * k));
    expect(events).toEqual([]);
  });

  it("come 5 seconds after one without an answer, for as long as that lasts", async () => {
    const { store, events, lose } = start();
    store.put("member", ben);
    store.mood = "silent";
    lose(out("m1", "ben"));
    await pass(5 * MINUTE);
    // Each waits a second for its answer.
    expect(seconds(store.reads)).toEqual(Array.from({ length: 51 }, (_, k) => 6 * k));
    // Once is enough.
    expect(events).toEqual(["1s reconnects: ben"]);
    // The 2 minutes begin with the first answer.
    store.answer();
    store.reads.length = 0;
    await pass(10 * MINUTE);
    expect(seconds(store.reads).at(-1)).toBeCloseTo(420, 0);
    expect(events).toHaveLength(1);
  });

  it("find a COMMIT that arrives between two of them", async () => {
    const { store, events, lose, message } = start();
    store.put("member", ben);
    lose(out("m1", "ben"));
    await pass(3_000);
    store.remove("member", "m1");
    message("hello");
    await pass(MINUTE);
    expect(events).toEqual(["3s told: create hello", "4s told: delete m1", "4s reconnects: ben"]);
    expect(seconds(store.reads)).toEqual([0, 2, 4]);
  });

  it("take an answer that comes late", async () => {
    const { store, events, lose, message } = start();
    store.mood = "silent";
    lose(out("m1", "ben"));
    await pass(3_000);
    message("hello");
    store.answer();
    await pass(MINUTE);
    expect(events).toEqual([
      "1s reconnects: ben",
      "3s told: create hello",
      "3s told: delete m1",
      "3s reconnects: ben",
    ]);
    expect(seconds(store.reads)).toEqual([0]);
  });

  it("have what they tell late wait for its turn", async () => {
    const { store, events, lose, message, hang } = start();
    store.mood = "silent";
    lose(out("m1", "ben"));
    await pass(2_000);
    const goOn = hang();
    message("hangs");
    await pass(0);
    store.answer();
    await pass(500);
    expect(events).toEqual(["1s reconnects: ben", "2s told: create hangs"]);
    goOn();
    await pass(0);
    expect(events.slice(2)).toEqual(["2.5s told: delete m1", "2.5s reconnects: ben"]);
  });

  it("close the connections once for each time that the database falls silent", async () => {
    const { store, events, lose } = start();
    store.put("member", ben);
    store.mood = "silent";
    lose(out("m1", "ben"));
    await pass(20_000);
    expect(events).toEqual(["1s reconnects: ben"]);
    // It isn't there, says the database. The page may be back by now.
    store.answer();
    await pass(1_000);
    store.mood = "silent";
    await pass(MINUTE);
    expect(events.slice(1)).toEqual(["23s reconnects: ben"]);
    store.remove("member", "m1");
    store.answer();
    await pass(0);
    expect(events.slice(2)).toEqual(["81s told: delete m1", "81s reconnects: ben"]);
  });

  it("don't wait for a second when the database can't be reached", async () => {
    const { store, events, lose, message } = start();
    store.mood = "down";
    lose(out("m1", "ben"));
    message("hello");
    await pass(4_000);
    expect(events).toEqual(["0s reconnects: ben", "0s told: create hello"]);
    store.mood = "well";
    await pass(1_000);
    expect(events.slice(2)).toEqual(["5s told: delete m1", "5s reconnects: ben"]);
  });

  it("are over when the answer comes after all", async () => {
    const { store, events, lose } = start();
    store.put("member", ben);
    const lost = lose(out("m1", "ben"));
    await pass(3_000);
    lost?.known();
    store.remove("member", "m1");
    await pass(MINUTE);
    expect(events).toEqual([]);
    expect(seconds(store.reads)).toEqual([0, 2]);
  });

  it("tell nothing that was answered while they were out", async () => {
    const { store, events, lose } = start();
    store.mood = "silent";
    const lost = lose(out("m1", "ben"));
    await pass(500);
    lost?.known();
    store.answer();
    await pass(MINUTE);
    expect(events).toEqual([]);
  });

  it("aren't stopped by a page that can't be told", async () => {
    const { store, looks, log } = start();
    store.mood = "silent";
    const broken = createLostWrites({
      storage: store,
      logger: captureLogger(),
      inTurn: async (fn) => await fn(),
      flush: () => Promise.resolve(),
      doubt,
      reconnect: () => {
        throw new Error("the adapter is closed");
      },
    });
    broken.lost([out("m1", "ben")], origin);
    await pass(MINUTE);
    expect(store.reads).toHaveLength(11);
    broken.stop();
    looks.stop();
    // The read that is out has its second.
    await pass(1_000);
    expect(log()).toEqual([]);
  });
});

describe("what a row says", () => {
  it("a change is stored when its columns hold the new values", async () => {
    const { store, events, lose } = start();
    store.put("member", ben);
    lose(lowered);
    await pass(1_000);
    expect(events).toEqual([]);
    store.put("member", { ...ben, role: "reader" });
    await pass(MINUTE);
    expect(events).toEqual(["2s told: update m1", "2s reconnects: ben"]);
  });

  it("compares lists and objects by what is in them", async () => {
    const { store, events, lose } = start();
    const acl = (level: string) => [
      { userId: "ben", level },
      { userId: "cyd", level: "Read" },
    ];
    store.put("member", { id: "m1", role: acl("Read") });
    lose(member("m1", { before: { role: acl("Admin") }, after: { role: acl("Read") } }));
    await pass(MINUTE);
    expect(events).toEqual(["0s told: update m1"]);
  });

  it.each([
    [
      "a list of who may do what",
      [{ userId: "ben", level: "Write" }],
      [{ userId: "ben", level: "Read" }],
    ],
    ["an object", { a: 1 }, { a: 2 }],
    ["a list of one number", [5], 5],
    ["an object with a `toString` of its own", { toString: "x" }, { toString: "y" }],
    ["a text of blanks for 0", "  ", 0],
    ["no text for 0", "", 0],
    ["1 for true", 1, true],
  ])("isn't stored as long as the row holds the old value: %s", async (_name, old, given) => {
    const { store, events, lose } = start();
    store.put("member", { ...ben, role: old });
    lose(
      member("m1", {
        fields: ["role"],
        before: { userId: "ben", role: old },
        after: { userId: "ben", role: given },
      }),
    );
    await pass(3_000);
    expect(events).toEqual([]);
    store.put("member", { ...ben, role: given });
    await pass(MINUTE);
    expect(events).toEqual(["4s told: update m1", "4s reconnects: ben"]);
  });

  it("is stored once the row holds the new list, as JSON keeps it", async () => {
    const { store, events, lose } = start();
    const [old, given] = ["Write", "Read"].map((level) => [{ userId: "ben", level }]);
    store.put("member", { ...ben, role: old });
    lose(
      member("m1", {
        fields: ["role"],
        before: { userId: "ben", role: old },
        after: { userId: "ben", role: [{ userId: "ben", level: "Read", note: undefined }] },
      }),
    );
    await pass(3_000);
    expect(events).toEqual([]);
    store.put("member", { ...ben, role: given });
    await pass(MINUTE);
    expect(events).toEqual(["4s told: update m1", "4s reconnects: ben"]);
  });

  it("a column that can't tell the new value from the old leaves it to one that can", async () => {
    const { store, events, lose } = start();
    const day = new Date("2026-12-30T00:00:00.000Z");
    const row = { ...ben, until: day };
    store.put("member", row);
    const until = new Date("2026-12-30T15:45:00.000Z");
    lose(
      member("m1", {
        fields: ["until", "role"],
        before: { until: day, userId: "ben", role: "writer" },
        after: { until, userId: "ben", role: "reader" },
      }),
    );
    await pass(3_000);
    expect(events).toEqual([]);
    store.put("member", { ...row, role: "reader" });
    await pass(MINUTE);
    expect(events).toEqual(["4s told: update m1", "4s reconnects: ben"]);
  });

  it.each([
    ["a plain field that was sent as it is", undefined, "Same", "Same"],
    ["a decimal as a number", decimal("12.5"), decimal("12.5"), 12.5],
    ["a date as a text", new Date(0), new Date(0), new Date(0).toISOString()],
    ["a number for a bigint", 100n, 100n, 100],
    [
      "JSON with a key that is undefined",
      [{ userId: "di", level: "Read" }],
      [{ userId: "di", level: "Read" }],
      [{ userId: "di", level: "Read", note: undefined }],
    ],
  ])("a column that held the new value before proves nothing: %s", async (_name, old, held, x) => {
    const { store, events, lose } = start(() => ({ writes: [], changes: [], users: new Set() }));
    store.put("member", { ...ben, x: held });
    const change = member("m1", {
      fields: ["x", "role"],
      before: { ...lowered.before, ...(old === undefined ? {} : { x: old }) },
      after: { ...lowered.after, ...(old === undefined ? {} : { x }) },
    });
    const values = old === undefined ? { x } : {};
    lose(remember(change, { values, counted: [] }));
    await pass(3_000);
    expect(events).toEqual([]);
    store.put("member", { ...ben, x: held, role: "reader" });
    await pass(MINUTE);
    expect(events).toEqual(["4s told: update m1"]);
  });

  it("nor does it when the write takes something from somebody", async () => {
    const { store, events, lose } = start();
    const row = { ...ben, seat: decimal("12.5") };
    store.put("member", row);
    lose(
      member("m1", {
        fields: ["seat", "role"],
        before: { ...lowered.before, seat: row.seat },
        after: { ...lowered.after, seat: 12.5 },
      }),
    );
    await pass(3_000);
    expect(events).toEqual([]);
    store.put("member", { ...row, role: "reader" });
    await pass(MINUTE);
    expect(events).toEqual(["4s told: update m1", "4s reconnects: ben"]);
  });

  it.each([
    ["alone", {}, {}],
    ["beside one whose old value is known", { role: "writer" }, { role: "reader" }],
  ])(
    "somebody else has written a column that keeps less than it's given: %s",
    async (_name, old, given) => {
      const { store, events, lose } = start();
      const until = new Date("2026-12-30T00:00:00.000Z");
      store.put("member", { ...ben, until: new Date("2027-03-01T00:00:00.000Z") });
      const lost = lose(
        member("m1", {
          fields: ["until", ...Object.keys(given)],
          before: { userId: "ben", until, ...old },
          after: { userId: "ben", until: new Date("2026-12-30T15:45:00.000Z"), ...given },
        }),
      );
      await pass(0);
      expect(events).toEqual(["0s told: update m1", "0s reconnects: ben"]);
      lost?.known();
    },
  );

  it("another row speaks when the first can't tell the new value from the old", async () => {
    const { store, events, lose } = start();
    store.put("member", { ...ben, role: "AB    " });
    store.put("member", { ...ben, id: "m2" });
    lose(
      member("m1", { fields: ["role"], before: { role: "AB    " }, after: { role: "AB" } }),
      out("m2", "ben"),
    );
    await pass(3_000);
    expect(events).toEqual([]);
    store.remove("member", "m2");
    await pass(MINUTE);
    expect(events).toEqual(["4s told: update m1, delete m2", "4s reconnects: ben"]);
  });

  it("somebody else has written it since: it's told as it is, and again when it changes", async () => {
    const { store, events, lose } = start();
    store.put("member", { ...ben, role: "host" });
    lose(lowered);
    await pass(3_000);
    expect(events).toEqual(["0s told: update m1", "0s reconnects: ben"]);
    store.put("member", { ...ben, role: "muted" });
    await pass(4_000);
    expect(events.slice(2)).toEqual(["4s told: update m1", "4s reconnects: ben"]);
    store.remove("member", "m1");
    await pass(4_000);
    expect(events.slice(4)).toEqual(["8s told: update m1", "8s reconnects: ben"]);
    // The COMMIT arrives.
    store.put("member", { ...ben, role: "reader" });
    await pass(10 * MINUTE);
    expect(events.slice(6)).toEqual(["12s told: update m1", "12s reconnects: ben"]);
  });

  it("nobody knows what it held before: it's told as it is, and again when it changes", async () => {
    const { store, events, lose } = start();
    store.put("member", ben);
    lose(member("m1", { fields: ["*"] }));
    await pass(3_000);
    // The write takes something, and nobody can say from whom.
    expect(events).toEqual(["0s told: update m1"]);
    store.put("member", { ...ben, role: "reader" });
    await pass(10 * MINUTE);
    expect(events.slice(1)).toEqual(["4s told: update m1"]);
  });

  it("one that can be judged speaks for all of them", async () => {
    const { store, events, lose } = start();
    store.put("member", { ...ben, id: "m2" });
    lose(member("m1", { fields: ["*"] }), out("m2", "ben"));
    await pass(3_000);
    expect(events).toEqual([]);
    store.remove("member", "m2");
    await pass(1_000);
    expect(events).toEqual(["4s told: update m1, delete m2", "4s reconnects: ben"]);
    expect(store.reads).toHaveLength(3);
  });

  it("a row that is deleted, and still there, isn't told as gone", async () => {
    const { store, events, lose } = start();
    // Somebody has stored both again.
    store.put("member", { ...ben, id: "m2" });
    store.put("chat", { id: "chat-1" });
    lose(
      out("m1", "ben"),
      out("m2", "cyd"),
      out("m3", "dan"),
      { model: "chat", id: "chat-1", op: "delete", fields: [] },
      { model: "chat", id: "chat-2", op: "create", fields: [] },
    );
    await pass(0);
    expect(events).toEqual([
      "0s told: delete m1, delete m3, create chat-2",
      "0s reconnects: ben, cyd, dan",
    ]);
    // One read for the row that speaks, and one more for each table.
    expect(store.reads).toEqual(["0s member", "0s member", "0s chat"]);
  });

  it("isn't told before the database has said which rows are gone", async () => {
    const { store, events, lose } = start();
    const { findMany } = store;
    Object.assign(store, {
      findMany: async (...args: Parameters<typeof findMany>) => {
        const rows = await findMany(...args);
        store.mood = "silent";
        return rows;
      },
    });
    lose(out("m1", "ben"), out("m2", "cyd"));
    await pass(1_000);
    expect(events).toEqual(["1s reconnects: ben, cyd"]);
    Object.assign(store, { findMany });
    store.answer();
    await pass(0);
    expect(events.slice(1)).toEqual(["1s told: delete m1, delete m2", "1s reconnects: ben, cyd"]);
  });

  it("is found by the key that a delete named, when nobody knows its id", async () => {
    const { store, events, lose } = start();
    const byKey = (userId: string): WriteRecord => {
      const key = { chatId: "chat-1", userId };
      return member(nameOfKey(key) ?? "", { op: "delete", before: key });
    };
    store.put("member", { ...ben, chatId: "chat-1" });
    const lost = lose(byKey("ben"));
    lose(byKey("cyd"));
    lose(out("m7", "dan"));
    await pass(0);
    expect(store.reads).toEqual(["0s member"]);
    expect(events.filter((event) => event.includes("reconnects"))).toEqual([
      "0s reconnects: cyd",
      "0s reconnects: dan",
    ]);
    lost?.known();
  });

  it("is told without the values of that key, which are nobody's business", async () => {
    const { events, lose, fail, entries } = start();
    const byEmail = (email: string): WriteRecord => ({
      model: "guest",
      id: nameOfKey({ email }) ?? "",
      op: "delete",
      fields: [],
    });
    lose(
      out("m1", "ben"),
      byEmail("cyd@example.com"),
      byEmail("dan@example.com"),
      byEmail("cyd@example.com"),
    );
    await pass(0);
    // Two rows stay two.
    expect(events).toEqual([
      '0s told: delete m1, delete ?{"email":1}, delete ?{"email":2}',
      "0s reconnects: ben",
    ]);
    fail();
    lose(byEmail("cyd@example.com"));
    await pass(0);
    const failure = entries.find(({ message }) => message.startsWith("Flushing writes failed"));
    expect(failure?.meta).toMatchObject({ rows: ['delete guest ?{"email":1}'] });
    expect(JSON.stringify(entries)).not.toContain("example.com");
  });

  it("is found by that key alone in a table that has no id", async () => {
    const { store, events, lose, log } = start();
    store.refuses = (_model, args) =>
      JSON.stringify(args).includes('"id"')
        ? unfit("Unknown field `id` for select statement on model `Member`.")
        : undefined;
    const key = { chatId: "chat-1", userId: "ben" };
    store.rows.set("member", [{ ...key, role: "writer" }]);
    lose(member(nameOfKey(key) ?? "", { op: "delete", before: key }));
    await pass(3_000);
    expect(events).toEqual([]);
    store.rows.set("member", []);
    await pass(MINUTE);
    expect(events).toEqual(['4s told: delete ?{"chatId":1,"userId":1}', "4s reconnects: ben"]);
    expect(log().at(-1)?.message).toContain("Nothing is in doubt any more. Of 1 write");
  });

  it("is found in a table that numbers its rows", async () => {
    const { store, events, lose } = start();
    store.refuses = (_model, args) =>
      JSON.stringify(args.where).includes('"in":["')
        ? unfit("Argument `in`: Invalid value provided. Expected ListIntFieldRefInput")
        : undefined;
    store.put("member", { ...ben, id: 7 });
    lose(out("7", "ben"));
    lose(out("8", "cyd"));
    await pass(3_000);
    expect(events).toEqual(["0s told: delete 8", "0s reconnects: cyd"]);
    store.remove("member", 7);
    await pass(1_000);
    expect(events.slice(2)).toEqual(["4s told: delete 7", "4s reconnects: ben"]);
  });
});

describe("a row that can't be read, whatever the database is up to", () => {
  /** Prisma's name for a value that the column can't hold: here an id that isn't a UUID. */
  const notAnId = Object.assign(new Error("Invalid input value"), {
    name: "PrismaClientKnownRequestError",
    code: "P2007",
  });

  it.each([
    ["the read doesn't fit the schema", unfit("Unknown field `rank` for select statement")],
    ["the column can't hold the value", notAnId],
  ])("isn't looked for again: %s", async (_name, refusal) => {
    const { store, events, lose, message, log } = start();
    store.refuses = () => refusal;
    lose(out("m1", "ben"));
    message("hello");
    await pass(10 * MINUTE);
    expect(store.reads).toEqual(["0s member"]);
    // Nobody will ever know, so the page of whoever is named asks once what it may read.
    expect(events).toEqual(["0s reconnects: ben", "0s told: create hello"]);
    expect(log().slice(1)).toEqual([
      {
        level: "error",
        message: expect.stringContaining(
          "Nobody can find out whether chatService.takeOut is stored, because its row can't be read",
        ),
      },
      { level: "info", message: expect.stringContaining("Nothing is in doubt any more") },
    ]);
  });

  it("doesn't keep the server from finding another one in the same table", async () => {
    const { store, events, lose } = start();
    store.refuses = (_model, args) =>
      JSON.stringify(args.where).includes("nonsense") ? notAnId : undefined;
    store.put("member", { ...ben, id: "m2" });
    lose(out("m1", "ben"));
    lose(out("nonsense", "cyd"));
    lose(out("m2", "dan"));
    await pass(1_000);
    expect(events).toEqual(["0s reconnects: cyd", "0s told: delete m1", "0s reconnects: ben"]);
    store.remove("member", "m2");
    await pass(MINUTE);
    expect(events.slice(3)).toEqual(["2s told: delete m2", "2s reconnects: dan"]);
    // All of them at once, each by itself, and then the one that is left.
    expect(store.reads).toHaveLength(5);
  });
});

describe("a write that takes nothing from anybody", () => {
  const nobody: FindTaken = () => ({ writes: [], changes: [], users: new Set() });
  const task = (id: string, change: Partial<WriteRecord> = {}, given?: Partial<Given>) => {
    const fields = [...Object.keys(given?.values ?? {}), ...(given?.counted ?? [])];
    const write: WriteRecord = { model: "task", id, op: "update", fields, ...change };
    return given === undefined ? write : remember(write, { values: {}, counted: [], ...given });
  };
  const created = task("new", { op: "create" });
  const deleted = task("gone", { op: "delete" });
  const renamed = task("t1", {}, { values: { title: "New" } });
  const counted = task("t2", {}, { counted: ["likes"] });
  const touched = task("t3", { fields: ["*"] });
  /** The rows as they are when nothing of it is stored. */
  const before = [{ id: "gone" }, { id: "t1", title: "Old" }, { id: "t2", likes: 1 }, { id: "t3" }];

  /** A server that has lost `writes`, which aren't stored. */
  function lost(...writes: WriteRecord[]) {
    const started = start(nobody);
    for (const row of before) {
      started.store.put("task", row);
    }
    const ended = started.lose(...writes);
    return { ...started, known: () => ended?.known() };
  }

  it.each([
    ["a created row", [touched, counted, renamed, deleted, created], { id: "new" }],
    ["a deleted row, without one", [touched, counted, renamed, deleted], "gone"],
    ["a changed row, without either", [touched, counted, renamed], { id: "t1", title: "New" }],
  ] as const)("is stored when one row says so: %s", async (_name, writes, then) => {
    const { store, events } = lost(...writes);
    await pass(3_000);
    expect(events).toEqual([]);
    if (typeof then === "string") {
      store.remove("task", then);
    } else {
      store.put("task", then);
      // Whatever else it has written is there, too.
      store.remove("task", "gone");
    }
    await pass(10 * MINUTE);
    expect(events).toEqual([`4s told: ${writes.map(({ op, id }) => `${op} ${id}`).join(", ")}`]);
  });

  it("that only counts is told as it is, and again when it changes", async () => {
    const { store, events, known } = lost(touched, counted);
    await pass(31_000);
    expect(events).toEqual(["0s told: update t3, update t2"]);
    store.put("task", { id: "t2", likes: 2 });
    await pass(MINUTE);
    expect(events.slice(1)).toEqual(["32s told: update t3, update t2"]);
    known();
  });

  it.each([
    ["JSON or a long text", task("t3", { fields: ["details"] }, {})],
    ["a touch", touched],
    ["an upsert", task("t3", { op: "create", mayHaveExisted: true })],
  ])("that nobody can judge is told, and once more after 30 seconds: %s", async (_name, write) => {
    const { store, events, log } = lost(write);
    await pass(10 * MINUTE);
    const what = `${write.op} t3`;
    expect(events).toEqual([`0s told: ${what}`, `30s told: ${what}`]);
    // Nobody looks in between.
    expect(store.reads).toEqual(["0s task", "30s task"]);
    expect(log().at(-1)?.message).toContain("Nothing is in doubt any more");
  });

  it("closes nobody's connection, whatever the database says", async () => {
    const { store, events, message, known } = lost(renamed);
    store.mood = "silent";
    message("hello");
    await pass(MINUTE);
    expect(events).toEqual(["1s told: create hello"]);
    store.answer();
    known();
    await pass(1_000);
    expect(events).toHaveLength(1);
  });

  it("isn't looked for when nobody knows of any row", async () => {
    const { store, looks, log } = start(nobody);
    expect(looks.lost([], origin)).toBeUndefined();
    await pass(MINUTE);
    expect(store.reads).toEqual([]);
    expect(log()).toEqual([]);
  });

  describe("the new values of a changed row", () => {
    it("are those of the last change to each column", async () => {
      const { store, events } = lost(
        task("t1", {}, { values: { title: "First", likes: 1 } }),
        task("t1", {}, { values: { title: "Second" }, counted: ["likes"] }),
      );
      store.put("task", { id: "t1", title: "First", likes: 1 });
      await pass(3_000);
      expect(events).toEqual([]);
      store.put("task", { id: "t1", title: "Second", likes: 9 });
      await pass(MINUTE);
      expect(events).toEqual(["4s told: update t1"]);
    });

    it("are told as they are when somebody else has written some of them since", async () => {
      const { store, events, known } = lost(
        task("t1", {}, { values: { title: "New", pinned: true } }),
      );
      store.put("task", { id: "t1", title: "Somebody else's", pinned: true });
      await pass(5_000);
      expect(events).toEqual(["0s told: update t1"]);
      known();
    });

    /** What a form with all of its fields gives a row, whose title stays as it was. */
    const same = { values: { title: "Old" } };

    it.each([
      ["JSON", [task("t1", { fields: ["title", "details"] }, same)]],
      ["another row", [task("t1", {}, same), task("t3", { fields: ["details"] }, {})]],
    ])("prove nothing when the row had them before, beside %s", async (_name, writes) => {
      const { store, events, log } = lost(...writes);
      await pass(10 * MINUTE);
      const what = writes.map(({ id }) => `update ${id}`).join(", ");
      expect(events).toEqual([`0s told: ${what}`, `30s told: ${what}`]);
      expect(store.reads.at(-1)).toMatch(/^30s/);
      expect(log().at(-1)?.message).toContain("found 0 stored");
    });

    it("prove nothing beside a column that counts, and that one shows when it arrives", async () => {
      const { store, events, known } = lost(
        task("t1", {}, { values: { seen: true }, counted: ["likes"] }),
      );
      store.put("task", { id: "t1", seen: true, likes: 1 });
      await pass(40_000);
      expect(events).toEqual(["0s told: update t1"]);
      store.put("task", { id: "t1", seen: true, likes: 2 });
      await pass(MINUTE);
      expect(events.slice(1)).toEqual(["42s told: update t1"]);
      known();
    });

    it("are proof when somebody has read another value before", async () => {
      const fields = ["status", "details"];
      const { store, events } = lost(
        task("t1", { fields, before: { status: "open" }, after: { status: "done" } }, {}),
      );
      store.put("task", { id: "t1", status: "done" });
      await pass(10 * MINUTE);
      expect(events).toEqual(["0s told: update t1"]);
      expect(store.reads).toHaveLength(1);
    });

    it("are proof once a look has read another value", async () => {
      const { store, events } = lost(
        task("t1", { fields: ["title", "details"] }, { values: { title: "New" } }),
      );
      await pass(3_000);
      expect(events).toEqual([]);
      store.put("task", { id: "t1", title: "New" });
      await pass(10 * MINUTE);
      expect(events).toEqual(["4s told: update t1"]);
      expect(store.reads).toHaveLength(3);
    });

    it("are nobody's to know after a touch, which may have changed any of them", async () => {
      const { store, events } = lost(
        task("t1", {}, { values: { title: "New" }, counted: ["likes"] }),
        // Raw SQL has set the title to something else.
        task("t1", { fields: ["*"] }),
      );
      store.put("task", { id: "t1", title: "By raw SQL" });
      await pass(10 * MINUTE);
      expect(events).toEqual(["0s told: update t1", "30s told: update t1"]);
    });

    const refuse = (): never => {
      throw new TypeError("no text");
    };
    /** An object of a class that has neither a text nor JSON. */
    const unwritable = Object.create({ toString: refuse, toJSON: refuse }) as object;
    const inItself: unknown[] = [];
    inItself.push(inItself);

    const noon = new Date("2026-12-30T12:00:00.000Z");

    /** Columns that keep less of a value than they are given, or spell it another way. */
    const kept: readonly (readonly [string, unknown, unknown])[] = [
      ["the day of a date", new Date("2026-12-30T00:00:00.000Z"), noon],
      ["the time of a date", new Date("1970-01-01T12:00:00.000Z"), noon],
      ["a text of a fixed length", "AB    ", "AB"],
      ["a UUID", "aaaa-0b5c", "AAAA-0B5C"],
      ["a decimal", decimal("12.34"), 12.344],
      ["the same decimal, as a number", decimal("12.5"), 12.5],
      [
        "JSON with a key that is undefined",
        [{ userId: "di", level: "Read" }],
        [{ userId: "di", level: "Read", note: undefined }],
      ],
      ["JSON with a date in it", { at: noon.toISOString() }, { at: noon }],
      ["a list of bigints, as texts", ["1"], [1n]],
    ];
    it.each(kept)(
      "prove nothing when the column held them before, as it keeps them: %s",
      async (_name, holds, given) => {
        const change = { before: { x: holds }, after: { x: given } };
        for (const writes of [
          [task("t1", { ...change, fields: ["x", "details"] }, {})],
          [task("t1", { ...change, fields: ["x"] }, {}), task("t3", { fields: ["details"] }, {})],
        ]) {
          const { store, events } = lost(...writes);
          store.put("task", { id: "t1", x: holds });
          await pass(10 * MINUTE);
          const what = writes.map(({ id }) => `update ${id}`).join(", ");
          expect(events).toEqual([`0s told: ${what}`, `30s told: ${what}`]);
        }
      },
    );

    it("are told once when such a column is all that was written", async () => {
      const day = new Date("2026-12-30T00:00:00.000Z");
      const { store, events } = lost(
        task("t1", { fields: ["x"], before: { x: day }, after: { x: noon } }, {}),
      );
      store.put("task", { id: "t1", x: day });
      await pass(10 * MINUTE);
      expect(events).toEqual(["0s told: update t1"]);
    });

    it.each([
      ["a date as a text", noon, noon.toISOString()],
      ["a decimal as a text", decimal("1.5"), "1.50"],
      ["a number for a bigint", 7n, 7],
      ["a long number as a text", 9007199254740993n, "9007199254740993"],
      ["nothing", null, null],
      ["the same bytes", new Uint8Array([7]), Buffer.from([7])],
      ["zero", decimal("0"), "0.00"],
      ["zero with an exponent", decimal("0e+400"), 0],
    ])("count when they are written another way: %s", async (_name, holds, given) => {
      const { store, events } = lost(task("t1", {}, { values: { x: given } }));
      store.put("task", { id: "t1", x: holds });
      await pass(10 * MINUTE);
      expect(events).toEqual(["0s told: update t1"]);
      expect(store.reads).toHaveLength(1);
    });

    it.each([
      ["only the day", new Date("2026-12-30T00:00:00.000Z"), noon],
      ["two digits", 0.33, 0.333],
      ["only the time", new Date("1970-01-01T12:00:00.000Z"), noon],
      ["a text of a fixed length", "ab  ", "ab"],
      ["its own spelling of a UUID", "0b5c-9e1f", "0B5C-9E1F"],
      ["fewer digits than a long number", decimal("9007199254740992"), "9007199254740993"],
      ["a number too big for JavaScript", decimal("1e+400"), "1.0e+400"],
      ["a number too small for JavaScript", decimal("1e-400"), "1.0e-400"],
    ])("may be more than the column keeps: %s", async (_name, holds, given) => {
      const { store, events } = lost(task("t1", {}, { values: { x: given } }));
      store.put("task", { id: "t1", x: holds });
      await pass(10 * MINUTE);
      expect(events).toEqual(["0s told: update t1"]);
      // Nobody can say for sure, so the server goes on looking.
      expect(store.reads).toHaveLength(61);
    });

    it.each([
      ["another date", new Date(0), noon],
      ["another number", 2, 3],
      ["another long number", 9007199254740992n, 9007199254740993n],
      ["another text", "2", "2.0"],
      ["false for true", false, true],
      ["true for false", true, false],
      ["something", null, "x"],
      ["bytes whose text is that of others", new Uint8Array([7]), Buffer.from("7")],
      ["bytes whose text is the same number", Buffer.from("007"), Buffer.from("7")],
      ["a byte for its number", new Uint8Array([0]), 0],
      ["a number that is nearly 0", decimal("1e-400"), decimal("0")],
      ["a bigint for a date", new Date(1), 1n],
      ["a symbol for a date", new Date(1), Symbol("x")],
      ["an object without a prototype for a date", new Date(1), Object.create(null)],
      ["an object without a prototype for a number", 1, Object.create(null)],
      ["an object whose text throws", unwritable, 1],
      ["a list whose JSON throws", [1], [unwritable]],
      ["a list that is in itself", [1], inItself],
    ])("aren't there when the row holds something else: %s", async (_name, holds, given) => {
      const { store, events } = lost(task("t1", {}, { values: { x: given } }));
      store.put("task", { id: "t1", x: holds });
      await pass(10 * MINUTE);
      expect(events).toEqual([]);
    });
  });

  describe("a row that is named by another key", () => {
    const name = (email: string): string => nameOfKey({ email }) ?? "";

    it("is told by its id, once the row was read", async () => {
      const { store, events, known } = lost(
        task(name("ada@example.com"), {}, { values: { title: "New" } }),
        task(name("bob@example.com"), {}, { values: { title: "New" } }),
        task(name("nobody@example.com"), {}, { values: { title: "New" } }),
      );
      store.put("task", { id: "u1", email: "ada@example.com", title: "New" });
      store.put("task", { id: "u2", email: "bob@example.com", title: "New" });
      await pass(0);
      expect(events).toEqual(["0s told: update u1, update u2"]);
      known();
    });

    it("isn't stored as long as no row has that key", async () => {
      const { store, events } = lost(
        task(name("ada@example.com"), { op: "create" }),
        task(name("bob@example.com"), {}, { values: { email: "bob@example.com" } }),
      );
      await pass(3_000);
      expect(events).toEqual([]);
      store.put("task", { id: "u1", email: "ada@example.com" });
      store.put("task", { id: "u2", email: "bob@example.com" });
      await pass(1_000);
      expect(events).toEqual(["4s told: create u1, update u2"]);
    });
  });

  describe("a key that more than one row has", () => {
    const byRole = nameOfKey({ role: "Read" }) ?? "";
    const rename = task(byRole, {}, { values: { title: "New" } });

    it.each([
      ["alone", []],
      ["among others", [task("t1", {}, { values: { title: "New" } })]],
    ])("is no name for one of them: %s", async (_name, others) => {
      const { store, events, lose, known } = lost(rename);
      const ends = others.map((write) => lose(write));
      store.put("task", { id: "u1", role: "Read", title: "New" });
      store.put("task", { id: "u2", role: "Read", title: "New" });
      await pass(3_000);
      expect(events).toEqual([]);
      known();
      for (const end of ends) {
        end?.known();
      }
    });

    it.each([
      ["alone", 1],
      ["among others", 2],
    ])("isn't one either when the column spells it its own way: %s", async (_name, count) => {
      const { store, events, lose, known } = lost(rename);
      const other = count === 1 ? undefined : lose(renamed);
      store.isSame = (held, wanted) => String(held).toLowerCase() === String(wanted).toLowerCase();
      store.put("task", { id: "u1", role: "READ", title: "New" });
      store.put("task", { id: "u2", role: "read", title: "New" });
      await pass(3_000);
      expect(events).toEqual([]);
      known();
      other?.known();
    });

    const isSameWord = (held: unknown, wanted: unknown): boolean =>
      String(held).toLowerCase() === String(wanted).toLowerCase();

    it.each([
      ["alone", 1],
      ["among others", 2],
    ])("nor is it one for the row that is spelled the same: %s", async (_name, count) => {
      const { store, events, lose, known } = lost(rename);
      const other = count === 1 ? undefined : lose(renamed);
      store.isSame = isSameWord;
      store.put("task", { id: "u1", role: "Read", title: "New" });
      store.put("task", { id: "u2", role: "READ", title: "New" });
      await pass(3_000);
      expect(events).toEqual([]);
      known();
      other?.known();
    });

    it("is one for that row when upper and lower case count", async () => {
      const { store, events, lose } = lost(rename);
      lose(task(nameOfKey({ role: "READ" }) ?? "", {}, { values: { title: "New" } }));
      store.put("task", { id: "u1", role: "Read", title: "New" });
      store.put("task", { id: "u2", role: "READ", title: "New" });
      await pass(MINUTE);
      expect(events).toEqual(["0s told: update u1", "0s told: update u2"]);
    });

    describe("leaves it open whether a deleted row is gone", () => {
      const gone = 'told: delete ?{"role":1}';
      const over = "Nothing is in doubt any more";

      it.each([
        ["two are spelled the same", ["Read", "Read"], isSameWord],
        ["two are spelled in two ways", ["Read", "READ"], isSameWord],
        [
          "one only looks the same to the database",
          ["Réad"],
          (held: unknown, wanted: unknown) => isSameWord(String(held).replace("é", "e"), wanted),
        ],
      ] as const)("and tells it twice: %s", async (_name, roles, isSame) => {
        const { store, events, log } = lost(task(byRole, { op: "delete" }));
        store.isSame = isSame;
        for (const [index, role] of roles.entries()) {
          store.put("task", { id: `u${index}`, role });
        }
        await pass(29_000);
        expect(events).toEqual([`0s ${gone}`]);
        // It isn't taken for stored: that would have been the end of it.
        expect(log().filter(({ message }) => message.includes(over))).toEqual([]);
        await pass(10 * MINUTE);
        expect(events).toEqual([`0s ${gone}`, `30s ${gone}`]);
        const ends = log().filter(({ message }) => message.includes(over));
        expect(ends.map(({ message }) => message)).toEqual([expect.stringContaining("found 0")]);
        expect(vi.getTimerCount()).toBe(0);
      });

      it("until none is there any more", async () => {
        const { store, events, log } = lost(task(byRole, { op: "delete" }));
        store.put("task", { id: "u1", role: "Read" });
        store.put("task", { id: "u2", role: "Read" });
        await pass(10_000);
        store.remove("task", "u1");
        store.remove("task", "u2");
        await pass(10 * MINUTE);
        expect(events).toEqual([`0s ${gone}`, `30s ${gone}`]);
        expect(log().at(-1)?.message).toContain("found 1 stored");
        expect(vi.getTimerCount()).toBe(0);
      });
    });
  });

  describe("a row whose key the database spells its own way", () => {
    const plain = (value: unknown): unknown =>
      typeof value === "string" ? value.trimEnd().toLowerCase() : value;
    const name = (code: string): string => nameOfKey({ code }) ?? "";
    const spelled = [
      ["a UUID", "aaaa-0b5c", "AAAA-0B5C"],
      ["a text of a fixed length", "ab  ", "ab"],
      ["a text without upper and lower case", "Ada@example.com", "ada@example.com"],
    ] as const;

    it.each(spelled)("is found after an update: %s", async (_name, holds, asked) => {
      const { store, events } = lost(task(name(asked), {}, { values: { title: "New" } }));
      store.isSame = (held, wanted) => plain(held) === plain(wanted);
      store.put("task", { id: "u1", code: holds, title: "Old" });
      await pass(3_000);
      expect(events).toEqual([]);
      store.put("task", { id: "u1", code: holds, title: "New" });
      await pass(MINUTE);
      expect(events).toEqual(["4s told: update u1"]);
      expect(store.reads).toHaveLength(3);
    });

    it.each(spelled)("isn't gone as long as it's there: %s", async (_name, holds, asked) => {
      const { store, events } = lost(task(name(asked), { op: "delete" }));
      store.isSame = (held, wanted) => plain(held) === plain(wanted);
      store.put("task", { id: "u1", code: holds });
      await pass(3_000);
      expect(events).toEqual([]);
      store.remove("task", "u1");
      await pass(MINUTE);
      expect(events).toEqual(['4s told: delete ?{"code":1}']);
    });

    it("isn't one that only looks like it, and the database says so", async () => {
      const { store, events, lose, known } = lost(
        task(name("ab"), {}, { values: { title: "New" } }),
      );
      // Here upper and lower case count.
      store.put("task", { id: "u1", code: "ab", title: "Old" });
      lose(task(name("AB"), { op: "delete" }));
      await pass(0);
      expect(events).toEqual(['0s told: delete ?{"code":1}']);
      expect(store.reads).toEqual(["0s task", "0s task"]);
      known();
    });

    it("is found by two of its spellings at once", async () => {
      const { store, events, lose, known } = lost(task(name("ab"), { op: "delete" }));
      store.isSame = (held, wanted) => plain(held) === plain(wanted);
      store.put("task", { id: "u1", code: "ab" });
      const other = lose(task(name("AB"), { op: "delete" }));
      await pass(3_000);
      expect(events).toEqual([]);
      known();
      other?.known();
    });
  });

  it("names the lists its rows are in, though its answer would have said so", async () => {
    const flushed: WriteRecord[] = [];
    const store = new Store();
    store.interest = ["projectId", "status"];
    for (const id of ["t1", "t2", "t3", "t4"]) {
      store.put("task", { id, title: "New", projectId: "p1", status: "open" });
    }
    const looks = createLostWrites({
      storage: store,
      logger: captureLogger(),
      inTurn: async (fn) => await fn(),
      flush: (writes) => {
        flushed.push(...writes);
        return Promise.resolve();
      },
      doubt: nobody,
      reconnect: () => undefined,
    });
    const values = { title: "New" };
    const ended = looks.lost(
      [
        task("t1", {}, { values }),
        task("t2", { after: { projectId: "p1", status: "done" } }, { values }),
        task("t3", { before: { projectId: "p0" } }, { values }),
        task("t4", { fields: ["*"] }),
      ],
      origin,
    );
    await pass(0);
    expect(flushed.map(({ before: old, after }) => ({ old, after }))).toEqual([
      { old: undefined, after: { projectId: "p1", status: "open" } },
      { old: undefined, after: { projectId: "p1", status: "done" } },
      { old: { projectId: "p0" }, after: { projectId: "p1", status: "open" } },
      // Nobody knows where a touched row was before.
      { old: undefined, after: undefined },
    ]);
    // The row that speaks, and then the others.
    expect(store.reads).toEqual(["0s task", "0s task"]);
    ended?.known();
  });
});

describe("a server that closes", () => {
  it("looks once more, and has whatever it finds leave", async () => {
    const { store, events, looks, lose } = start();
    store.put("member", ben);
    lose(out("m1", "ben"));
    await pass(1_000);
    store.remove("member", "m1");
    const looked = looks.lastLook();
    await pass(0);
    await looked;
    expect(events).toEqual(["1s told: delete m1", "1s reconnects: ben"]);
  });

  it("doesn't leave whoever is named to the other servers without an answer", async () => {
    const { store, events, looks, lose } = start();
    store.mood = "silent";
    lose(out("m1", "ben"));
    await pass(2_000);
    const looked = looks.lastLook();
    await pass(500);
    await looked;
    // Once for the silence, and once more since nobody looks any more.
    expect(events).toEqual(["1s reconnects: ben", "2.5s reconnects: ben"]);
    looks.stop();
    store.answer();
    await pass(MINUTE);
    expect(events).toHaveLength(2);
  });

  it("waits a second at most, whatever hangs", async () => {
    const { store, looks, lose, message, hang } = start();
    store.put("member", ben);
    lose(out("m1", "ben"));
    await pass(0);
    const goOn = hang();
    message("hangs");
    store.remove("member", "m1");
    let isDone = false;
    void looks.lastLook().then(() => {
      isDone = true;
    });
    await pass(999);
    expect(isDone).toBe(false);
    await pass(1);
    expect(isDone).toBe(true);
    goOn();
    await pass(0);
  });

  it("has nothing to do when nothing is in doubt", async () => {
    const { store, looks, lose } = start();
    lose(out("m1", "ben"));
    await pass(0);
    store.reads.length = 0;
    await looks.lastLook();
    looks.stop();
    expect(looks.lost([out("m2", "cyd")], origin)).toBeUndefined();
    await pass(MINUTE);
    expect(store.reads).toEqual([]);
  });
});

describe("the log", () => {
  it("says when nobody knows about a write, and when that is over, whatever comes in between", async () => {
    const { store, lose, log } = start();
    store.put("member", ben);
    const lost = lose(out("m1", "ben"));
    lose(out("m2", "cyd"));
    lose(out("m3", "dan"));
    await pass(MINUTE);
    expect(log()).toEqual([
      {
        level: "warn",
        message:
          "The database gave no answer to chatService.takeOut. " +
          "The server looks whether it's stored, and logs when that is known of every such write " +
          '(docs/deploying.md, "When the database goes silent")',
      },
    ]);
    lost?.known();
    expect(log().slice(1)).toEqual([
      {
        level: "info",
        message:
          "Nothing is in doubt any more. Of 3 writes without an answer the server found 2 stored, " +
          "and 1 got the answer after all",
      },
    ]);
  });

  it("begins anew with the next outage", async () => {
    const { looks, log } = start();
    looks.lost([out("m1", "ben")], { requestId: "r-1", transport: "internal" });
    await pass(0);
    looks.lost([out("m2", "cyd")], origin);
    await pass(0);
    const over =
      "Nothing is in doubt any more. Of 1 write without an answer the server found 1 stored, " +
      "and 0 got the answer after all";
    expect(log().map(({ message }) => message)).toEqual([
      expect.stringContaining("no answer to a write outside any call. The server"),
      over,
      expect.stringContaining("no answer to chatService.takeOut. The server"),
      over,
    ]);
  });
});
