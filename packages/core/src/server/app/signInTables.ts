// Whether an app's Prisma schema has the tables of quickdraw's own sign-in
// (`../auth/tables.ts`), with their columns and their keys. The client carries
// the schema's text, so the database isn't asked anything: a server says as it
// starts what the first person who signs in would have found.
//
// To read the text opens a client of `openDatabase`, which throws without
// `DATABASE_URL`. So this is only asked of an app that is about to run, and
// never as its module is loaded.

import { errorText } from "../../contract/logger";
import { prismaSchemaOf, type PrismaSchemaFacts, type SchemaField } from "../../prisma/schemaText";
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

/** A table, as far as a part needs it. */
interface NeededTable {
  readonly model: "User" | "Account" | "Session";
  /** Its columns, with the type that each has to have. */
  readonly columns: Readonly<Record<string, string>>;
  /** Whether the part only reads them: then none has to hold null. */
  readonly isOnlyRead?: boolean;
  /** Which columns no two rows may have the same in: a sign-in finds one row by them, or none. */
  readonly unique?: readonly string[];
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

const typeOf = ({ type, list, optional }: SchemaField): string =>
  `${type}${list ? "[]" : ""}${optional ? "?" : ""}`;

/** What is wrong with a column that has to be `wanted`, and what mends it, or `null`. */
function columnProblem(
  place: string,
  wanted: string,
  found: SchemaField | undefined,
  isOnlyRead: boolean,
): string | null {
  if (found === undefined) {
    return `The Prisma schema has no ${place}. Add it as ${wanted}`;
  }
  const fits =
    found.type === wanted.replace("?", "") &&
    !found.list &&
    (found.optional || isOnlyRead || !wanted.endsWith("?"));
  return fits ? null : `${place} is ${typeOf(found)} in the Prisma schema. Make it ${wanted}`;
}

/** What `schema` lacks of a table, each with what mends it. */
function lacksOf(
  { model, columns, isOnlyRead = false, unique }: NeededTable,
  schema: PrismaSchemaFacts,
): string[] {
  if (!schema.hasModel(model)) {
    return [`The Prisma schema has no model ${model}. Add it`];
  }
  const lacks = Object.entries(columns)
    .map(([name, type]) =>
      columnProblem(`${model}.${name}`, type, schema.field(model, name), isOnlyRead),
    )
    .filter((problem) => problem !== null);
  const isKey = (key: readonly string[]): boolean =>
    key.length === unique?.length && unique.every((name) => key.includes(name));
  if (unique !== undefined && ![...(schema.keys(model)?.values() ?? [])].some(isKey)) {
    const [first = "", ...more] = unique;
    lacks.push(
      more.length === 0
        ? `${model}.${first} isn't @unique in the Prisma schema. Make it so`
        : `${model} has no @@unique([${unique.join(", ")}]) in the Prisma schema. Add it`,
    );
  }
  return lacks;
}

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
  const tables = { User: user, Account: account, Session: session };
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
