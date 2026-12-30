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

function matches(row: StorageRow, where: StorageRow): boolean {
  return Object.entries(where).every(([column, wanted]) => {
    if (column === "OR") {
      return (wanted as StorageRow[]).some((one) => matches(row, one));
    }
    const listed = (wanted as { readonly in?: readonly unknown[] } | null)?.in;
    return listed === undefined ? row[column] === wanted : listed.includes(row[column]);
  });
}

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
      .filter((row) => matches(row, args.where ?? {}))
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
  it("isn't looked for", async () => {
    const { store, looks, message, events, log } = start(() => ({
      writes: [],
      changes: [],
      users: new Set(),
    }));
    expect(looks.lost([out("m1", "ben")], origin)).toBeUndefined();
    message("hello");
    await pass(MINUTE);
    expect(events).toEqual(["0s told: create hello"]);
    expect(store.reads).toEqual([]);
    expect(log()).toEqual([]);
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
          "The database gave no answer to chatService.takeOut, which may take something from somebody. " +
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
      expect.stringContaining("no answer to a write outside any call, which may take"),
      over,
      expect.stringContaining("no answer to chatService.takeOut, which may take"),
      over,
    ]);
  });
});
