// `inKitTransaction` (`transactions.ts`): what a kit asks of its transaction
// reaches the database client's `$transaction` as Prisma names it. The admin
// kit's tests run a time limit against the database. And a change the database
// refused for another write begins again, three tries in all; the kits' tests
// have what each try reads anew, and `postgres.test.ts` a real database.

import { describe, expect, it } from "vitest";
import { inKitTransaction } from "./transactions";

/** A client whose `$transaction` runs the callback, recording the options it was given. */
function recordingClient() {
  const options: unknown[][] = [];
  const db = {
    $transaction: async (callback: (tx: unknown) => Promise<unknown>, ...given: unknown[]) => {
      options.push(given);
      return await callback("tx");
    },
  };
  return { db, options };
}

describe("inKitTransaction", () => {
  it("gives $transaction the time limits and the isolation a kit asks for, and nothing when it asks none", async () => {
    const { db, options } = recordingClient();
    expect(
      await inKitTransaction(db, async (tx) => await Promise.resolve(tx), { owner: "A kit" }),
    ).toBe("tx");
    await inKitTransaction(db, async () => await Promise.resolve(), {
      owner: "A kit",
      timeoutMs: 30_000,
      maxWaitMs: 4_000,
    });
    await inKitTransaction(db, async () => await Promise.resolve(), {
      owner: "A kit",
      conflict: "Changed meanwhile",
    });
    expect(options).toEqual([
      [],
      [{ timeout: 30_000, maxWait: 4_000 }],
      [{ isolationLevel: "Serializable" }],
    ]);
  });
});

/** A write conflict as Prisma reports a failed statement. */
function writeConflict(): Error {
  const error = new Error("Transaction failed due to a write conflict or a deadlock");
  return Object.assign(error, { name: "PrismaClientKnownRequestError", code: "P2034" });
}

/** A client whose transactions run the callback, then fail with the next of `errors` while there is one. */
function refusingClient(errors: readonly Error[]) {
  const left = [...errors];
  const db = {
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) => {
      const reply = await callback("tx");
      const error = left.shift();
      if (error !== undefined) {
        throw error;
      }
      return reply;
    },
  };
  return db;
}

describe("a transaction the database refuses for another write", () => {
  const conflict = { owner: "A kit", conflict: "Changed meanwhile" };

  /** What a kit runs: it answers which try it is, and notes what it was told. */
  function counting() {
    const told: boolean[] = [];
    const fn = async (_tx: unknown, again: boolean): Promise<number> => {
      told.push(again);
      return await Promise.resolve(told.length);
    };
    return { fn, told };
  }

  it("begins again, and answers what the second try did", async () => {
    const { fn, told } = counting();
    expect(await inKitTransaction(refusingClient([writeConflict()]), fn, conflict)).toBe(2);
    expect(told).toEqual([false, true]);
  });

  it("is CONFLICT after the third, with the last error as its cause", async () => {
    const { fn, told } = counting();
    const errors = [writeConflict(), writeConflict(), writeConflict()];
    const failed = await inKitTransaction(refusingClient(errors), fn, conflict).catch(
      (error: unknown) => error,
    );
    expect(failed).toMatchObject({ code: "CONFLICT", message: "Changed meanwhile" });
    expect((failed as Error).cause).toBe(errors[2]);
    expect(told).toEqual([false, true, true]);
  });

  it.each([
    ["a line that broke", Object.assign(new Error("gone"), { code: "P1017" })],
    ["no answer in time", Object.assign(new Error("no answer"), { code: "TIMEOUT" })],
    ["the transaction's own time limit", Object.assign(new Error("late"), { code: "P2028" })],
  ])("never begins again after another error: %s", async (_what, error) => {
    const { fn, told } = counting();
    await expect(inKitTransaction(refusingClient([error]), fn, conflict)).rejects.toBe(error);
    expect(told).toEqual([false]);
  });

  it("never begins again when the kit didn't ask for it", async () => {
    const { fn, told } = counting();
    const error = writeConflict();
    await expect(inKitTransaction(refusingClient([error]), fn, { owner: "A kit" })).rejects.toBe(
      error,
    );
    expect(told).toEqual([false]);
  });

  it("doesn't begin again once the call has ended", async () => {
    const { fn, told } = counting();
    const ended = new AbortController();
    const change = async (tx: unknown, again: boolean): Promise<number> => {
      ended.abort();
      return await fn(tx, again);
    };
    await expect(
      inKitTransaction(refusingClient([writeConflict()]), change, {
        ...conflict,
        signal: ended.signal,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(told).toEqual([false]);
  });
});
