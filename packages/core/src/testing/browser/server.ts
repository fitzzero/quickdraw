// The app's server for one worker of the browser tests: every service, the
// sign-in and the routes, as `app.build` makes them, in the test's own process
// and over a database of the worker's own. So a test writes rows, acts for
// somebody without a page, refuses a call, and stops the server and starts it
// again on its port, all without a word of the protocol.

import { once } from "node:events";
import { definedBy, NO_LIMITS, type BuiltApp } from "../../server/app/app";
import { lazyMembers } from "../../server/caller";
import type { AnyService } from "../../server/service";
import { applyEnv, DEFAULT_API_URL, freePort } from "./env";
import { peopleOf, type People } from "./people";
import { quietLogger } from "./quietLogger";
import { Refusals, type ErrorCode } from "./refusals";
import { principalOf, sessionToken } from "./signIn";
import type {
  BrowserPerson,
  BrowserServerOptions,
  CallerOf,
  CallName,
  Comes,
  Person,
  PrincipalIn,
} from "./types";

const silent = (): void => undefined;

type AnyMethod = (...args: unknown[]) => Promise<unknown>;
type AnyCaller = Readonly<Record<string, Readonly<Record<string, AnyMethod>>>>;

/** The server of a worker. `test` has it as `server`; `open` is for a runner of an app's own. */
export class BrowserServer<
  S extends readonly AnyService[] = readonly AnyService[],
  D = unknown,
  Seeded = unknown,
> {
  private built: BuiltApp<S, D> | null = null;
  private people: People;
  private readonly refusals = new Refusals();

  private constructor(
    /** Where it listens, each time that it starts. */
    public readonly port: number,
    private readonly options: BrowserServerOptions<S, D, Seeded>,
  ) {
    this.people = peopleOf(options.database.prisma, undefined);
  }

  /** Opens the database and starts the server on it. */
  public static async open<S extends readonly AnyService[], D, Seeded = undefined>(
    options: BrowserServerOptions<S, D, Seeded>,
  ): Promise<BrowserServer<S, D, Seeded>> {
    definedBy(options.app, "BrowserServer");
    const { port = await freePort(), apiUrl = DEFAULT_API_URL, database, env } = options;
    applyEnv({ port, apiUrl }, env);
    const server = new BrowserServer(port, options);
    try {
      await database.open?.();
      await server.start();
    } catch (error) {
      await database.close().catch(silent);
      throw error;
    }
    return server;
  }

  /** Its address on this machine, for a test that asks it without a page. */
  public get url(): string {
    return `http://127.0.0.1:${String(this.port)}`;
  }

  /** The worker's own database: `prisma` to seed and to look at rows, `db` for a write that pages hear of. */
  public get database(): D {
    return this.options.database;
  }

  /** The server's parts, while it runs. */
  public get running(): BuiltApp<S, D> {
    if (this.built === null) {
      throw new Error("The server is stopped: start() starts it again");
    }
    return this.built;
  }

  /** Where sessions are, and their secret. */
  public get keys(): BuiltApp["keys"] {
    return this.running.keys;
  }

  /** Starts it, on the same port each time. One that runs already stays as it is. */
  public async start(): Promise<void> {
    if (this.built !== null) {
      return;
    }
    const { app, database, onStart } = this.options;
    // Every page and every test comes from this one address
    const options = { database, logger: quietLogger, [NO_LIMITS]: true };
    const built = await app.build(options);
    try {
      const { io, httpServer } = built.server;
      io.on("connection", (socket) => {
        socket.use((packet, next) => {
          this.refusals.pass(packet, next);
        });
      });
      await onStart?.(built);
      httpServer.listen(this.port);
      await once(httpServer, "listening");
    } catch (error) {
      await built.close().catch(silent);
      throw error;
    }
    this.built = built;
  }

  /** The server goes away, as in a deploy. The rows stay. */
  public async stop(): Promise<void> {
    const { built } = this;
    if (built === null) {
      return;
    }
    this.built = null;
    try {
      await this.options.onStop?.(built);
    } finally {
      await built.close();
    }
  }

  public async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  /** Ends it, and its database. */
  public async close(): Promise<void> {
    try {
      await this.stop();
    } finally {
      await this.options.database.close();
    }
  }

  /** What every test starts from: a server that runs, refuses nothing and counts nobody, and the rows of `seed` alone. */
  public async reset(): Promise<Seeded> {
    const { database, seed } = this.options;
    this.refusals.clear();
    await this.start();
    await database.reset?.();
    const seeded = await seed?.(database.prisma ?? database.db, database);
    this.people = peopleOf(database.prisma, seeded);
    return seeded as Seeded;
  }

  /**
   * Calls the server for somebody without a page, as whoever else writes,
   * invites or deletes: `await server.as("bo").taskService.rename({ id, title })`.
   * They have the grants that the app gives them.
   */
  public as(who: BrowserPerson<S, Seeded> | null): CallerOf<S> {
    return lazyMembers((service) =>
      lazyMembers<AnyMethod>((method) => async (...args) => {
        const principal = await this.principalOf(who);
        const caller = this.running.server.dispatcher.caller(principal) as unknown as AnyCaller;
        return await caller[service]?.[method]?.(...args);
      }),
    ) as CallerOf<S>;
  }

  /** Somebody by name, with their id for a row that a test makes. */
  public async person(who: Person<Seeded>): Promise<{ readonly id: string }> {
    return { id: await this.people.idOf(who) };
  }

  /** The session cookie's value for somebody, as a finished sign-in sets it. */
  public async sessionFor(who: Person<Seeded>): Promise<string> {
    return await sessionToken(this.keys, await this.people.idOf(who));
  }

  /** Refuses the next call of `method` from a page, once, as when its handler fails. */
  public refuseNext(method: CallName<S>, code: ErrorCode = "INTERNAL"): void {
    this.refusals.refuseNext(method, code);
  }

  /**
   * No live row can be read until the returned function runs, as when the
   * database is away. Afterwards a page gets it by itself within seconds, or
   * only once somebody asks.
   */
  public failRows(comes: Comes = "by itself"): () => void {
    return this.refusals.refuseAll("qd:sub", comes);
  }

  /** The same for the live lists. */
  public failLists(comes: Comes = "by itself"): () => void {
    return this.refusals.refuseAll("qd:col:sub", comes);
  }

  private async principalOf(who: BrowserPerson<S, Seeded> | null): Promise<PrincipalIn<S> | null> {
    if (who === null || (typeof who === "object" && "userId" in who)) {
      return who as PrincipalIn<S> | null;
    }
    const { app, database } = this.options;
    const userId = await this.people.idOf(who as Person);
    return (await principalOf(app, database, userId)) as PrincipalIn<S>;
  }
}
