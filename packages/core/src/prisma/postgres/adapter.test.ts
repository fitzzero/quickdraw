// Which statements may be stored when the database gives no answer to them
// (`adapter.ts`): on a line that a test breaks at one of them. The same with a
// real PostgreSQL is in `silent.test.ts`.

import { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LimitedPg, mayBeStored, PG_SAYS } from "./adapter";

const PG_LOST = "Connection terminated unexpectedly";
const SELECT = "SELECT 1";
const INSERT = "INSERT INTO t VALUES (1)";

afterEach(() => {
  vi.restoreAllMocks();
});

/** Sends `statements` in one transaction. The last one gets no answer: pg says `why` instead. */
async function lastOf(statements: readonly string[], why: string): Promise<unknown> {
  const pool = new Pool();
  const last = statements.at(-1);
  const query = ({ text }: { readonly text: string }): Promise<unknown> =>
    text === last
      ? Promise.reject(new Error(why))
      : Promise.resolve({ fields: [], rows: [], rowCount: 0 });
  const client = { query, on: vi.fn(), removeListener: vi.fn(), release: vi.fn() };
  vi.spyOn(pool, "connect").mockImplementation(() => Promise.resolve(client));
  const adapter = await new LimitedPg(pool, () => undefined).connect();
  const transaction = await adapter.startTransaction();
  let error: unknown;
  for (const sql of statements) {
    try {
      await transaction.executeRaw({ sql, args: [], argTypes: [] });
    } catch (thrown) {
      error = thrown;
    }
  }
  return error;
}

const isMarked = (error: unknown): boolean => error instanceof Error && mayBeStored(error);

describe("a transaction whose COMMIT gets no answer", () => {
  it.each([
    ["it only reads", [SELECT, SELECT]],
    ["it has a savepoint", ["SAVEPOINT a", SELECT, "RELEASE SAVEPOINT a"]],
    ["it goes back to one", ["SAVEPOINT a", SELECT, "ROLLBACK TO SAVEPOINT a"]],
    ["it does nothing", []],
  ])("stores nothing without a write: %s", async (_name, statements) => {
    const broken = await lastOf([...statements, "COMMIT"], PG_LOST);
    // As after any read, so a page asks once more.
    expect(broken).toMatchObject({ message: PG_LOST });
    expect(broken).not.toHaveProperty("code");
    const slow = await lastOf([...statements, "COMMIT"], PG_SAYS);
    expect(slow).toMatchObject({ code: "TIMEOUT" });
    expect([broken, slow].map(isMarked)).toEqual([false, false]);
  });

  it.each([
    ["at its end", [SELECT, INSERT]],
    ["before a read", [INSERT, SELECT]],
    ["in a savepoint", ["SAVEPOINT a", INSERT, "RELEASE SAVEPOINT a"]],
    ["that says so in a comment", ["/* writes */ SELECT f()"]],
  ])("may be stored with a write: %s", async (_name, statements) => {
    for (const why of [PG_LOST, PG_SAYS]) {
      const error = await lastOf([...statements, "COMMIT"], why);
      expect(error).toMatchObject({ code: "TIMEOUT" });
      expect(isMarked(error)).toBe(true);
    }
  });
});

describe("a write in a transaction that gets no answer", () => {
  it("isn't stored without the COMMIT, so a line that broke is what the app hears", async () => {
    const error = await lastOf([SELECT, INSERT], PG_LOST);
    expect(error).toMatchObject({ message: PG_LOST });
    expect(error).not.toHaveProperty("code");
    expect(isMarked(error)).toBe(false);
  });

  it("says TIMEOUT after the limit, and that it isn't stored", async () => {
    const error = await lastOf([SELECT, INSERT], PG_SAYS);
    expect(error).toMatchObject({ code: "TIMEOUT" });
    expect(isMarked(error)).toBe(false);
  });
});
