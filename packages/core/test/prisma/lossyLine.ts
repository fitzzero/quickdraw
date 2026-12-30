// A line to the test database that loses answers. PGlite runs in the test
// process, so there is no wire to cut: this stands between Prisma and the
// driver adapter instead, as `withSavepoints` does, and a test tells it what
// becomes of the next COMMIT, or of the next write outside a transaction:
//
// - `stored()`: the database stores it, and whoever sent it hears an error;
// - `notStored()`: it never gets there, with the very same error;
// - `line.hold(...)`: the database stores it, and nobody hears anything until
//   the test lets the answer go.
//
// `goSilent()` holds back everything on the line, the statements themselves:
// a database that is away as a whole. What a transaction has sent by then
// keeps PGlite, which has one connection, so go silent outside of one.
//
// The test's own client (`TestDatabase.prisma`) goes past the line, so it sees
// what is stored, and writes, whatever the line does.

import { unknownOutcome } from "../../src/server/uow/unknownOutcome";
import type { SavepointAdapterFactory } from "../../src/testing/prisma";

/** What the test picks: the COMMIT of a transaction, or a write outside of one. */
export type Picked = "COMMIT" | "write";

/**
 * What becomes of what the test has picked: `run` has the database do it, and
 * `drop` takes a transaction back (for a write there is nothing to take back).
 */
export type Fate = <T>(run: () => Promise<T>, drop: () => Promise<unknown>) => Promise<T>;

/** What `openDatabase` says when a statement got no answer. */
export const noAnswer = (): Error => unknownOutcome(new Error("The test lost the answer"));

/** The database stores it, and the answer gets lost. */
export function stored(error: unknown = noAnswer()): Fate {
  return async (run) => {
    await run();
    throw error;
  };
}

/** It never gets there. Whoever sent it hears the same as when it's stored. */
export function notStored(error: unknown = noAnswer()): Fate {
  return async (_run, drop) => {
    await drop();
    throw error;
  };
}

/** A COMMIT or a write whose answer waits: {@link LossyLine.hold}. */
export interface Held {
  /** Resolves once the database has stored it. */
  readonly stored: Promise<void>;
  /** The answer comes after all. */
  answer(): void;
  /** The line breaks. */
  lose(error?: unknown): void;
}

/** The members of a driver adapter that this line stands in. */
interface Adapter {
  queryRaw(query: { readonly sql: string }): Promise<unknown>;
  executeRaw(query: { readonly sql: string }): Promise<number>;
  startTransaction(level?: never): Promise<Transaction>;
}

type Transaction = Pick<Adapter, "queryRaw" | "executeRaw"> & {
  commit(): Promise<void>;
  rollback(): Promise<void>;
};

const WRITES = /^\s*(?:INSERT|UPDATE|DELETE)\b/i;

export class LossyLine {
  /** How much waits until the database goes on: statements, and what begins or ends a transaction. */
  waiting = 0;
  private readonly fates = new Map<Picked, Fate>();
  /** Resolves once something gets through. */
  private open: Promise<void> = Promise.resolve();
  private letThrough = (): void => undefined;

  /** The driver adapter factory, by way of this line. */
  through<F extends SavepointAdapterFactory>(factory: F): F {
    const connect = async (): Promise<unknown> => {
      const adapter = (await factory.connect()) as unknown as Adapter;
      const start = adapter.startTransaction.bind(adapter);
      this.carry(adapter, true);
      return Object.assign(adapter, {
        startTransaction: async (level?: never): Promise<Transaction> => {
          await this.getThrough();
          return this.transaction(await start(level));
        },
      });
    };
    return new Proxy(factory, {
      get(target, property) {
        if (property === "connect") {
          return connect;
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
  }

  /** What becomes of the next COMMIT, or of the next write outside a transaction. */
  next(picked: Picked, fate: Fate): void {
    this.fates.set(picked, fate);
  }

  /** The database stores the next one, and its answer waits for the test. */
  hold(picked: Picked): Held {
    let arrive = (): void => undefined;
    let answer = (): void => undefined;
    let lose = (_error: unknown): void => undefined;
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const answered = new Promise<void>((resolve, reject) => {
      answer = resolve;
      lose = reject;
    });
    answered.catch(() => undefined);
    this.next(picked, async (run) => {
      const result = await run();
      arrive();
      await answered;
      return result;
    });
    return { stored: arrived, answer, lose: (error = noAnswer()) => lose(error) };
  }

  /** From now on nothing gets through, until `goOn()`. */
  goSilent(): void {
    this.open = new Promise<void>((resolve) => {
      this.letThrough = resolve;
    });
  }

  /** Everything that waits gets through, and everything after it. */
  goOn(): void {
    this.letThrough();
    this.open = Promise.resolve();
  }

  /** The database is there, and forgets what the last test had picked. */
  reset(): void {
    this.goOn();
    this.fates.clear();
  }

  private async getThrough(): Promise<void> {
    this.waiting += 1;
    await this.open;
    this.waiting -= 1;
  }

  private take(picked: Picked): Fate | undefined {
    const fate = this.fates.get(picked);
    this.fates.delete(picked);
    return fate;
  }

  /** Has the statements of `one` go by this line; with `alone`, a write among them is one outside a transaction. */
  private carry(one: Pick<Adapter, "queryRaw" | "executeRaw">, alone: boolean): void {
    const [query, execute] = [one.queryRaw.bind(one), one.executeRaw.bind(one)];
    const pass = async <T>(sql: string, run: () => Promise<T>): Promise<T> => {
      await this.getThrough();
      const fate = alone && WRITES.test(sql) ? this.take("write") : undefined;
      return await (fate === undefined ? run() : fate(run, () => Promise.resolve()));
    };
    Object.assign(one, {
      queryRaw: (asked: Parameters<typeof query>[0]) => pass(asked.sql, () => query(asked)),
      executeRaw: (asked: Parameters<typeof execute>[0]) => pass(asked.sql, () => execute(asked)),
    });
  }

  private transaction(transaction: Transaction): Transaction {
    const commit = transaction.commit.bind(transaction);
    const rollback = transaction.rollback.bind(transaction);
    this.carry(transaction, false);
    return Object.assign(transaction, {
      commit: async (): Promise<void> => {
        await this.getThrough();
        await (this.take("COMMIT")?.(commit, rollback) ?? commit());
      },
    });
  }
}
