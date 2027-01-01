// Whether an app's Prisma schema has the tables of quickdraw's own sign-in
// (`../auth/tables.ts`), with their columns and their keys. The client carries
// the schema's text, so the database isn't asked anything: a server says as it
// starts what the first person who signs in would have found.
//
// To read the text opens a client of `openDatabase`, which throws without
// `DATABASE_URL`. So this is only asked of an app that is about to run, and
// never as its module is loaded.

import { errorText } from "../../contract/logger";
import { lacksOf, type NeededTable } from "../../prisma/neededTables";
import { prismaSchemaOf } from "../../prisma/schemaText";
import {
  ACCOUNT,
  SESSION,
  USER,
  USER_COLUMNS,
  type SessionTable,
  type SignInDatabase,
  type UserTable,
} from "../auth/tables";
import type { AppDatabase } from "./app";

/** A part of a sign-in that an app may leave to quickdraw. */
export type ManagedPart = "sessions" | "onLogin" | "grants" | "demoUsers";

/** A database with the tables of a sign-in, once `tableProblems` has nothing to say about it. */
export interface SignInTables {
  readonly db: SignInDatabase;
  readonly prisma: { readonly user: UserTable<keyof typeof USER>; readonly session: SessionTable };
}

const userWith = (names: readonly (keyof typeof USER)[]): Record<string, string> =>
  Object.fromEntries(names.map((name) => [name, USER[name]]));

const NEEDED: Readonly<Record<ManagedPart, readonly NeededTable[]>> = {
  sessions: [{ model: "Session", columns: SESSION }],
  onLogin: [
    { model: "User", columns: userWith(USER_COLUMNS.onLogin), unique: ["email"] },
    { model: "Account", columns: ACCOUNT, unique: ["provider", "providerAccountId"] },
  ],
  grants: [{ model: "User", columns: userWith(USER_COLUMNS.grants) }],
  demoUsers: [{ model: "User", columns: userWith(USER_COLUMNS.demoUsers), isOnlyRead: true }],
};

/** What a part lacks in `database`. Only `onLogin` writes what pages show, so it takes the tracked client. */
function lacksFor(
  part: ManagedPart,
  database: AppDatabase & { readonly prisma?: unknown },
): string[] {
  const isTracked = part === "onLogin";
  if (!isTracked && !("prisma" in database)) {
    return ["The database has no Prisma client, as `prisma`. Add it"];
  }
  const client = isTracked ? database.db : database.prisma;
  const schema = prismaSchemaOf(client);
  if (schema !== undefined) {
    return NEEDED[part].flatMap((table) => lacksOf(table, schema));
  }
  // No text to read: the tables are all that can be seen
  const { user, account, session } = (client ?? {}) as Readonly<Record<string, unknown>>;
  const tables: Readonly<Record<string, unknown>> = {
    User: user,
    Account: account,
    Session: session,
  };
  return NEEDED[part]
    .filter(({ model }) => tables[model] === undefined)
    .map(({ model }) => `The database has no table ${model}. Add it`);
}

/** `["a", "b", "c"]` as `"a, b and c"`. */
const listed = (names: readonly string[]): string =>
  [names.slice(0, -1).join(", "), ...names.slice(-1)].filter((name) => name !== "").join(" and ");

/**
 * Why quickdraw can't make these parts of a sign-in over `database`: a
 * sentence for each thing that is missing, with both ways out of it. It's
 * said once, whichever parts miss it.
 */
export function tableProblems(parts: readonly ManagedPart[], database: AppDatabase): string[] {
  const missedBy = new Map<string, ManagedPart[]>();
  try {
    for (const part of parts) {
      for (const lack of lacksFor(part, database)) {
        missedBy.set(lack, [...(missedBy.get(lack) ?? []), part]);
      }
    }
  } catch (error) {
    // A client that can't be opened: `DATABASE_URL` is missing, say
    return [errorText(error)];
  }
  return [...missedBy].map(
    ([lack, by]) => `${lack}, or give signIn ${listed(by)} of the app's own`,
  );
}
