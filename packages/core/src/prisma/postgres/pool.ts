// The way to the database: a pool of connections and Prisma's client on it.
//
// A line to the database can go dead without anybody saying so, for example
// when a proxy in between drops it. So no query waits longer than the limit.
// What that takes beside pg's `query_timeout`, and why without it writes get
// lost, is in docs/deploying.md ("When the database goes silent"). The parts
// belong together: don't take one out alone.

import type { Socket } from "node:net";
import type { PrismaPg } from "@prisma/adapter-pg";
import pg, { type Pool, type PoolClient } from "pg";
import { QuickdrawError } from "../../protocol/errors";
import { markLost, NO_ANSWER, unknownOutcome } from "../../server/uow/unknownOutcome";
import type { PrismaClientLike } from "../trackPrisma";
import { LimitedPg, mayBeStored, neverSent, onceAMinute, PG_SAYS } from "./adapter";
import type { PoolSettings } from "./settings";

/**
 * What Prisma's client is made with. Hand all of it on (`new PrismaClient(options)`, or
 * `{ ...options, omit }`): it also has what the log needs.
 */
export interface PostgresClientOptions {
  readonly adapter: PrismaPg;
  readonly queryPlanCacheMaxSize: number;
  // `log` is in there too, and not named: with it, `new PrismaClient(options)` would be
  // of another type than the `PrismaClient` that apps name
}

/** What the client logs beside its errors: warnings, and every statement. */
export type Logs = readonly ("query" | "warn")[];

/** A connection, with members that the types of `pg` lack. */
type Line = PoolClient & {
  /** `"I"`: nothing is open on it. */
  getTransactionStatus(): string | null;
  end(): Promise<void>;
  readonly connection: { readonly stream: Socket };
};

/** What the pool says when it has no connection for a request in time. */
const NO_ROOM = "timeout exceeded when trying to connect";
/** Why the pool lets go of a connection that nobody was using. */
const RESTED = "It rested while the database was silent";

// oxlint-disable-next-line import/no-named-as-default-member -- a `pg` that is too old has no named exports for an ES module, and the import would fail before `connect` can say so
const { Client: PgClient, Pool: PgPool } = pg;

type Connected = (
  error: Error | undefined,
  client: PoolClient | undefined,
  done: (release?: unknown) => void,
) => void;

/** Its own `query` comes by `connect` as well, with a function that hears of the connection. */
class LimitedPool extends PgPool {
  public override connect(): Promise<PoolClient>;
  public override connect(heard: Connected): void;
  public override connect(heard?: Connected): Promise<PoolClient> | undefined {
    if (heard === undefined) {
      return super.connect().catch((error: unknown) => {
        throw error instanceof Error ? neverSent(error) : error;
      });
    }
    super.connect((error, client, done) => {
      heard(error && neverSent(error), client, done);
    });
    return undefined;
  }
}

/** Lets go of every connection that may be dead, or that has something open. */
function keepWell(pool: Pool, limitMs: number): void {
  /** Since when each one rests. */
  const resting = new Map<PoolClient, number>();
  pool.on("acquire", (client) => resting.delete(client));
  pool.on("remove", (client) => resting.delete(client));
  // Without an error, pg says null or nothing
  pool.on("release", (error: unknown, client) => {
    // Prisma gives a connection back without an error when neither a query nor the ROLLBACK after
    // it got an answer. Whatever somebody else wrote next would land in that open transaction, and
    // nobody would ever commit it. The pool drops a connection that ends in here
    const line = client as Line;
    const isOpen = line.getTransactionStatus() !== "I";
    if (isOpen) {
      void line.end();
    }
    const isDead = error instanceof Error && error.message === PG_SAYS;
    if (!isOpen && !isDead) {
      if (!(error instanceof Error)) {
        resting.set(client, Date.now());
      }
      return;
    }
    // Those that have rested since before that query are as dead, most likely. Each of them would
    // cost another request its time. The pool drops one that says it has an error
    const before = Date.now() - limitMs;
    for (const [idle, since] of [...resting]) {
      if (since > before) {
        continue;
      }
      resting.delete(idle);
      idle.emit("error", new Error(RESTED));
      // The pool says goodbye and waits for an answer, which never comes on a dead line
      (idle as Line).connection.stream.destroy();
    }
  });
}

/** What each new connection tells the database, in one statement. */
function sessionLimits(limitMs: number): string {
  return [
    // When a line dies, the database can go on for hours without knowing. Meanwhile it would keep
    // the rows locked that an open transaction there has written, for everybody
    `SET idle_in_transaction_session_timeout = ${String(limitMs)}`,
    // It also stops a query that we have given up, or each new try would add one more to its work.
    // We come first, and it follows a moment later: its own word would be an error like any other,
    // after which a page asks the same slow read once more
    `SET statement_timeout = ${String(Math.ceil(limitMs * 1.05))}`,
    // The database would keep each dead connection for two hours, and after a few silences have no
    // room for new ones. It asks one that rests whether it's still there. One that hasn't confirmed
    // what was sent isn't asked, so that has a limit of its own
    "SET tcp_keepalives_idle = 30",
    "SET tcp_keepalives_interval = 10",
    "SET tcp_keepalives_count = 3",
    "SET tcp_user_timeout = 60000",
  ].join("; ");
}

function openPool(connectionString: string, settings: PoolSettings): Pool {
  const { limitMs, max, min, connectMs } = settings;
  const pool = new LimitedPool({
    connectionString,
    max,
    min,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: connectMs,
    query_timeout: limitMs,
    // The system asks a line that rests whether it's still there, and ends a dead one
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    // By a statement, since a pooler in between may refuse these among the settings of a connection
    // oxlint-disable-next-line typescript/no-misused-promises -- pg-pool waits for the promise, and its types don't say so
    onConnect: async (client): Promise<void> => {
      await client.query(sessionLimits(limitMs));
    },
  });
  keepWell(pool, limitMs);
  pool.on("error", (error) => {
    // An idle connection that the database ended, or whose network went away: no request hears of it
    if (error.message !== RESTED) {
      process.stderr.write(`[PG Pool] Unexpected idle client error: ${error.message}\n`);
    }
  });
  return pool;
}

/** What the adapter said, when `error` is the one that Prisma has made of it, with the same code. Else `error`. */
function asSaid(error: unknown): unknown {
  if (
    !(error instanceof Error && "code" in error && error.code === "TIMEOUT") ||
    error instanceof QuickdrawError
  ) {
    return error;
  }
  const said = unknownOutcome(error);
  if (mayBeStored(error)) {
    markLost(said);
  }
  return said;
}

/** The part of Prisma's client that is set up here. One that an app has extended has no `$on`. */
interface PreparedClient {
  $on?(event: string, heard: (event: { message: string; query: string }) => void): unknown;
  $extends(extension: object): unknown;
}

/** Hears what the client logs. All of it goes to stderr: an MCP server speaks its protocol on stdout. */
function logTo(client: PreparedClient, log: (line: string) => void): void {
  client.$on?.("error", ({ message }) => {
    // Not a line for each query. quickdraw logs each call that failed, with its method, and
    // `LimitedPg` why there was no answer
    if (message.includes(NO_ANSWER)) {
      return;
    }
    if (message.includes(NO_ROOM)) {
      log(NO_ROOM);
    } else {
      process.stderr.write(`prisma:error ${message}\n`);
    }
  });
  client.$on?.("warn", ({ message }) => {
    process.stderr.write(`prisma:warn ${message}\n`);
  });
  client.$on?.("query", ({ query }) => {
    process.stderr.write(`prisma:query ${query}\n`);
  });
}

/**
 * The client that `make` gives, on a pool of its own at `url`. Whoever opens it ends both: Prisma
 * doesn't end a pool that it was handed.
 */
export function connect<C extends PrismaClientLike>(
  url: string,
  { logs = [], ...settings }: PoolSettings & { readonly logs?: Logs },
  make: (options: PostgresClientOptions) => C,
): { readonly client: C; readonly pool: Pool } {
  // An older pool takes `onConnect` (8.20) for nothing, without a word, and the limits on the
  // database's side would never be set. `getTransactionStatus` came with 8.21
  if (!("getTransactionStatus" in PgClient.prototype)) {
    throw new Error("openDatabase needs pg 8.21 or newer");
  }
  const pool = openPool(url, settings);
  const log = onceAMinute();
  const options = {
    adapter: new LimitedPg(pool, log),
    log: ["error", ...logs].map((level) => ({ emit: "event", level })),
    // How many compiled query plans stay in memory, one per query shape (Prisma's default is
    // 1,000). It bounds their number, not their size: a plan grows with the rows of its createMany
    // and the length of its `in` list. 0 would turn the cache off
    queryPlanCacheMaxSize: 256,
  };
  const client = make(options) as C & PreparedClient;
  logTo(client, log);
  // COMMIT is no operation of the client. What the adapter throws there arrives as it is
  const told = client.$extends({
    name: "quickdraw-line",
    query: {
      $allOperations: async ({
        args,
        query,
      }: {
        args: unknown;
        query: (args: unknown) => Promise<unknown>;
      }): Promise<unknown> => {
        try {
          return await query(args);
        } catch (error) {
          throw asSaid(error);
        }
      },
    },
  });
  // An extension that only looks at errors leaves every method as it is, and `$on`, which its type
  // lacks, nobody calls after this
  return { client: told as C, pool };
}
