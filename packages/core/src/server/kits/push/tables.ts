// The table of the push kit: one row for each browser that wants
// notifications. It's in the app's own Prisma schema, with its migrations and
// whatever else the app wants of it:
//
//   model PushSubscription {
//     id        String   @id @default(cuid())
//     userId    String
//     endpoint  String   @unique
//     p256dh    String
//     auth      String
//     createdAt DateTime @default(now())
//     updatedAt DateTime @updatedAt
//     user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
//
//     @@index([userId])
//   }
//
// What the kit needs of it is said once, below, and asked twice, as the tables
// of a sign-in are (`../../auth/tables.ts`): by the types, where the service is
// defined, and by the server as it starts. Only then, since to read the
// schema's text opens the client, which throws before the app has its
// `DATABASE_URL`.

import type { AnyContract } from "../../../contract/defineContract";
import { pushEntity } from "../../../contract/kits/pushSchemas";
import type { KitSchema } from "../../../contract/kits/schemas";
import type { PushSubscriptionRow } from "../../../contract/kits/pushSchemas";
import { lacksOf, type Table } from "../../../prisma/neededTables";
import { prismaSchemaOf } from "../../../prisma/schemaText";
import { modelKey } from "../../storage";

/** What a push needs. */
const COLUMNS = {
  id: "String",
  userId: "String",
  endpoint: "String",
  p256dh: "String",
  auth: "String",
} as const;

/** What `push.entity` has beside that, for an admin screen. */
const TIMES = { createdAt: "DateTime", updatedAt: "DateTime" } as const;

/** The model's name on the client, unless an app gives another. */
export const PUSH_MODEL = "pushSubscription";

/** One browser, as a person's `subscribePush` stores it. */
interface NewRow {
  readonly userId: string;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}

/** A table that stores a browser by its address, and needs no more of it than `NewRow`. */
interface ByEndpoint {
  readonly upsert: (args: {
    readonly where: { readonly endpoint: string };
    readonly create: NewRow;
    readonly update: Omit<NewRow, "endpoint">;
    readonly select: { readonly id: true };
  }) => PromiseLike<{ readonly id: string }>;
}

/**
 * The table of the push kit as Prisma's client has it (`prisma.pushSubscription`):
 * its columns, of their types, with an `endpoint` that is `@unique`. `Entity` is
 * the contract's: with `push.entity` the table has `createdAt` and `updatedAt` too.
 */
export type PushSubscriptionTable<Entity = undefined> = ByEndpoint &
  Table<
    Entity extends KitSchema<PushSubscriptionRow> ? typeof COLUMNS & typeof TIMES : typeof COLUMNS
  >;

/** An app's database client with the table of the push kit, named `Model`. */
export type PushDatabase<
  C extends AnyContract = AnyContract,
  Model extends string = typeof PUSH_MODEL,
> = { readonly [Name in Model]: PushSubscriptionTable<C["entity"]> };

/** A stored browser, as a push reads it. */
export type StoredRow = NewRow & { readonly id: string };

/** The table, as the kit calls it. */
export interface PushTable {
  upsert(args: Parameters<ByEndpoint["upsert"]>[0]): PromiseLike<{ readonly id: string }>;
  findMany(args: object): PromiseLike<readonly StoredRow[]>;
  deleteMany(args: object): PromiseLike<{ readonly count: number }>;
}

/** The table `model` of a client that {@link pushTableProblems} has nothing to say about. */
export function pushTableOf(db: unknown, model: string): PushTable {
  return Reflect.get(db as object, modelKey(model)) as PushTable;
}

/**
 * What `db` lacks of the kit's table, each with what mends it. Nothing asks the
 * database: the client has the schema's text. Of a client without one, such as a
 * test's own, only the table and its methods can be seen.
 */
export function pushTableProblems(db: unknown, model: string, contract: AnyContract): string[] {
  const schema = prismaSchemaOf(db);
  if (schema !== undefined) {
    const columns = contract.entity === pushEntity ? { ...COLUMNS, ...TIMES } : COLUMNS;
    // A schema writes a model's name with a capital, and the client without
    const name = `${model.charAt(0).toUpperCase()}${model.slice(1)}`;
    return lacksOf({ model: name, columns, unique: ["endpoint"] }, schema);
  }
  const table = (typeof db === "object" && db !== null ? pushTableOf(db, model) : undefined) as
    | Readonly<Record<string, unknown>>
    | undefined;
  const isThere = ["upsert", "findMany", "deleteMany"].every(
    (method) => typeof table?.[method] === "function",
  );
  return isThere ? [] : [`The database has no table ${model}. Add it`];
}
