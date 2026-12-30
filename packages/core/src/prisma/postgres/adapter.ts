// What somebody hears when the database gives no answer. Nobody knows then
// whether a write is stored, and that's what TIMEOUT says (`isUnknownOutcome`).
// Everything else keeps its error: what was never sent, and a read whose line
// broke. So does a write in a transaction, since without its COMMIT it isn't stored,
// and the COMMIT of one that wrote nothing. Any of these that ran into the limit says
// TIMEOUT too, but it isn't marked. Why, is in docs/deploying.md ("When the database
// goes silent").

import { PrismaPg } from "@prisma/adapter-pg";
import type { Pool } from "pg";
import { markLost, NO_ANSWER, unknownOutcome } from "../../server/uow/unknownOutcome";

/** What pg says when a query has run into `query_timeout`. It has no code. */
export const PG_SAYS = "Query read timeout";
/** What it says when the line breaks while a query waits for its answer. */
const PG_LOST = "Connection terminated unexpectedly";
/** What the adapter calls that when the system says it first (ECONNRESET, ETIMEDOUT). */
const LOST_KINDS = ["ConnectionClosed", "SocketTimeout"];

/** Whether a query on a connection that was there has no answer, so nobody knows what has become of it. */
function isUnanswered(error: Error): boolean {
  if (error.message === PG_SAYS || error.message === PG_LOST) {
    return true;
  }
  // The adapter hands on whatever else the system says about a line, such as EHOSTUNREACH. It was
  // there then. One that never came says "connect", and nothing was sent on it
  if ("syscall" in error) {
    return error.syscall === "read" || error.syscall === "write";
  }
  const { cause } = error;
  return (
    typeof cause === "object" &&
    cause !== null &&
    "kind" in cause &&
    LOST_KINDS.includes(String(cause.kind))
  );
}

/**
 * Nothing is sent before there's a connection, so nothing can be stored. But one that breaks while
 * it's being made has the same words for that as one that breaks later. Here it gets others.
 */
export function neverSent(error: Error): Error {
  const isLost =
    isUnanswered(error) ||
    ("code" in error && (error.code === "ECONNRESET" || error.code === "ETIMEDOUT"));
  if (!isLost) {
    return error;
  }
  return new Error(`No connection to the database: ${error.message}`, { cause: error });
}

const MINUTE_MS = 60_000;

/** Writes each line to stderr once a minute at most. In a silence, all queries have the same to say. */
export function onceAMinute(): (line: string) => void {
  const logged = new Map<string, number>();
  return (line) => {
    const now = Date.now();
    if (now - (logged.get(line) ?? -Infinity) < MINUTE_MS) {
      return;
    }
    logged.set(line, now);
    process.stderr.write(`[PG] ${line}\n`);
  };
}

type Adapter = Awaited<ReturnType<PrismaPg["connect"]>>;
type Asked = Pick<Adapter, "queryRaw" | "executeRaw">;

/** These store nothing. (One that calls a function that writes would: docs/deploying.md says so.) */
const STORES_NOTHING = /^\s*(?:SELECT|BEGIN|ROLLBACK|SAVEPOINT|RELEASE)\b/i;
const COMMITS = /^\s*COMMIT\b/i;

/** Tells of each statement of one transaction, in their order, whether it stores something: only its COMMIT, after a write. */
function storesInTransaction(): (sql: string) => boolean {
  let hasWritten = false;
  return (sql) => {
    if (COMMITS.test(sql)) {
      return hasWritten;
    }
    hasWritten ||= !STORES_NOTHING.test(sql);
    return false;
  };
}

/**
 * Prisma makes an error of its own of what the adapter throws, and hands on
 * nothing but its message, its code and its `meta`. So that says it as well.
 */
const LOST = { mayBeStored: true } as const;

/** Whether what the adapter threw, by way of Prisma, was the error of a write that may be stored. */
export function mayBeStored(error: Error): boolean {
  const { meta } = error as { readonly meta?: Partial<typeof LOST> | null };
  return meta?.mayBeStored === true;
}

/** Prisma's adapter, whose queries say TIMEOUT when nobody knows what has become of them. */
export class LimitedPg extends PrismaPg {
  constructor(
    private readonly pool: Pool,
    /** Hears why there was no answer, since Prisma drops that. */
    private readonly log: (why: string) => void,
  ) {
    super(pool);
  }

  public override async connect(): Promise<Adapter> {
    const made = await super.connect();
    // The adapter knows a pool by the class of its own `pg`. One of another copy it takes for settings,
    // and makes a pool of its own from them, without a limit and without a word
    if (made.underlyingDriver() !== this.pool) {
      throw new Error(
        "openDatabase needs one copy of pg, and @prisma/adapter-pg has another one than the app: install the same version for both",
      );
    }
    const adapter = this.saysTimeout(made, (sql) => !STORES_NOTHING.test(sql));
    const start = adapter.startTransaction.bind(adapter);
    return Object.assign(adapter, {
      startTransaction: async (level?: Parameters<typeof start>[0]) =>
        this.saysTimeout(await this.answered(start(level), false), storesInTransaction()),
    });
  }

  /** The same connection. COMMIT is one of its queries. `stores` tells those that store something. */
  private saysTimeout<One extends Asked>(one: One, stores: (sql: string) => boolean): One {
    const [query, execute] = [one.queryRaw.bind(one), one.executeRaw.bind(one)];
    return Object.assign(one, {
      queryRaw: (asked: Parameters<Asked["queryRaw"]>[0]) =>
        this.answered(query(asked), stores(asked.sql)),
      executeRaw: (asked: Parameters<Asked["executeRaw"]>[0]) =>
        this.answered(execute(asked), stores(asked.sql)),
    });
  }

  private async answered<Answer>(work: Promise<Answer>, stores: boolean): Promise<Answer> {
    try {
      return await work;
    } catch (error) {
      if (!(error instanceof Error) || !isUnanswered(error)) {
        throw error;
      }
      // A page asks a read once more after any error but TIMEOUT. That's right when its line broke,
      // and wrong when it was slow
      if (error.message !== PG_SAYS && !stores) {
        throw error;
      }
      this.log(`${NO_ANSWER}: ${error.message}`);
      const unanswered = unknownOutcome(error);
      if (stores) {
        markLost(unanswered);
        Object.assign(unanswered, { meta: LOST });
      }
      throw unanswered;
    }
  }
}
