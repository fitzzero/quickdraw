// Where signed-in sessions live in an app with Prisma: a `SessionStore` over
// its table `Session`. Nobody watches a session, so they are written through
// the untracked client. Sign-out deletes the row, and `socketAuth` reads it at
// every handshake, so whoever is signed out is out at once. The quickdraw
// template had it in `apps/api/src/auth/sessions.ts`.

import type { AuthSession, SessionStore } from "./routes/sessions";
import type { NewSession, SessionTable } from "./tables";

/** A session that is over. */
type Ended = Pick<AuthSession, "id" | "expiresAt">;

/** Which sessions are over, and come behind another one. */
interface Over {
  expiresAt: { gte?: Date; lte: Date };
  OR?: [{ expiresAt: { gt: Date } }, { id: { gt: string } }];
}

/** The calls to the table. `SessionTable` is what an app's client is held against. */
export interface SessionRows {
  create(args: { data: NewSession; select: typeof FIELDS }): Promise<AuthSession>;
  findUnique(args: { where: { id: string }; select: typeof FIELDS }): Promise<AuthSession | null>;
  findMany(args: {
    where: Over;
    select: { id: true; expiresAt: true };
    orderBy: [{ expiresAt: "asc" }, { id: "asc" }];
    take: number;
  }): Promise<Ended[]>;
  deleteMany(args: {
    where: { id: string | { in: string[] } } | { userId: string };
  }): Promise<{ readonly count: number }>;
}

const FIELDS = { id: true, userId: true, expiresAt: true } as const;

/** How many sessions that are over one step deletes. */
const SESSIONS_PAGE = 1000;

/** An app's untracked client, with its table `Session`. */
interface SessionClient {
  readonly session: SessionTable;
}

/** The table, asked for with each call: `openDatabase`'s client opens at its first use. */
const rowsOf = ({ session }: SessionClient): SessionRows => session as unknown as SessionRows;

/**
 * `id`, when it is one. Prisma takes `undefined` in a filter for no filter at
 * all, so a delete by an id that is missing would sign everybody out.
 */
function idOf(id: unknown, what: string): string {
  if (typeof id !== "string" || id === "") {
    throw new TypeError(`prismaSessions: ${what} needs an id, and got ${JSON.stringify(id)}`);
  }
  return id;
}

/** What is over at `now`, or of that what comes behind `last`, the oldest first. */
const overAt = (now: Date, last: Ended | undefined): Over =>
  last === undefined
    ? { expiresAt: { lte: now } }
    : {
        expiresAt: { gte: last.expiresAt, lte: now },
        OR: [{ expiresAt: { gt: last.expiresAt } }, { id: { gt: last.id } }],
      };

/**
 * Deletes the sessions that are over at `now`, and answers how many. Nobody
 * gets in with one of them: this keeps the table small.
 *
 * It goes a page at a time, with no transaction around the pages. The database
 * stops a statement that takes too long and undoes it, so one delete of very
 * many rows would begin anew each hour and never end. What a page has deleted
 * stays deleted.
 *
 * Each page begins behind the last one, whether that is gone or not. Another
 * server may have deleted it first, and a database can keep rows without a
 * word (a policy or a trigger of its own): those are passed once, and stay.
 */
export async function deleteExpiredSessions(
  client: SessionClient,
  now: Date = new Date(),
): Promise<number> {
  const rows = rowsOf(client);
  let deleted = 0;
  let last: Ended | undefined;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a page after the other, or it would be one large delete again
    const page = await rows.findMany({
      where: overAt(now, last),
      select: { id: true, expiresAt: true },
      orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
      take: SESSIONS_PAGE,
    });
    const end = page.at(-1);
    // The same page once more: rows that stay, in a column that is finer than a `Date`, say
    if (end === undefined || end.id === last?.id) {
      return deleted;
    }
    // oxlint-disable-next-line no-await-in-loop -- as above
    const { count } = await rows.deleteMany({ where: { id: { in: page.map(({ id }) => id) } } });
    deleted += count;
    if (page.length < SESSIONS_PAGE) {
      return deleted;
    }
    last = end;
  }
}

/**
 * A {@link SessionStore} over the table `Session` of an app's Prisma schema.
 * Give it the untracked client: nobody watches a session.
 *
 * `revokeAll` ends every session of a user, whatever its `provider` says. So
 * whoever signs out everywhere also takes back what an app keeps in there
 * beside the sign-ins, such as the key of an agent.
 *
 * @example
 * const keys = { sessions: prismaSessions(prisma), jwtSecret };
 */
export function prismaSessions(client: SessionClient): SessionStore {
  return {
    create: (userId, { provider, expiresAt, userAgent = null, ip = null }) =>
      rowsOf(client).create({
        data: { userId, provider, expiresAt, userAgent, ip },
        select: FIELDS,
      }),
    get: (id) => rowsOf(client).findUnique({ where: { id }, select: FIELDS }),
    revoke: (id) => rowsOf(client).deleteMany({ where: { id: idOf(id, "revoke") } }),
    revokeAll: (userId) =>
      rowsOf(client).deleteMany({ where: { userId: idOf(userId, "revokeAll") } }),
    deleteExpired: (now) => deleteExpiredSessions(client, now),
  };
}
