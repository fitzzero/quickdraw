// What a part of quickdraw needs of a table in an app's own Prisma schema: its
// columns with their types, and the keys that it finds a row by. It's said once,
// as a list, and asked twice. The types are made of the list, so an app that lacks
// a column doesn't compile. And a server holds the schema against it as it starts,
// which also finds a key that isn't unique: the client carries the schema's text
// (`schemaText.ts`), so the database isn't asked anything.
//
// The tables of a sign-in (`../server/auth/tables.ts`) and the one of the push kit
// (`../server/kits/push/tables.ts`) are said this way.

import type { PrismaSchemaFacts, SchemaField } from "./schemaText";

type TypeName<Type> = Type extends `${infer Name}?` ? Name : Type;

/**
 * A table with `Columns`, as Prisma's client lists them: `prisma.session.fields`.
 * A type with a `?` has to hold null in the schema, which this can't tell:
 * `lacksOf` does.
 */
export interface Table<Columns> {
  readonly fields: {
    readonly [Name in keyof Columns]: { readonly typeName: TypeName<Columns[Name]> };
  };
}

/** A table, as far as somebody needs it. */
export interface NeededTable {
  /** Its model, as the schema names it: `"Session"`. */
  readonly model: string;
  /** Its columns, with the type that each has to have. One with a `?` has to hold null. Any other may. */
  readonly columns: Readonly<Record<string, string>>;
  /** Whether nobody writes it: then none of its columns has to hold null. */
  readonly isOnlyRead?: boolean;
  /** Which columns no two rows may have the same in: whoever needs it finds one row by them, or none. */
  readonly unique?: readonly string[];
}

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
export function lacksOf(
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
