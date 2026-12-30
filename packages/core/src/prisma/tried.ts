// The records of a write whose answer got lost, as far as they are known
// without it. The tracker takes a write's ids and values from what the
// database returns (`operations.ts`). When nothing comes back there is only
// what it knew before: the rows that a read found first, and what the caller
// passed, `data` and `where`.
//
// - The new value of a column is the one in `data`, `{ set: value }` too. What
//   only the database can work out is left out: `{ increment: 1 }`, and a
//   foreign key that a nested write sets (`{ project: { connect } }`).
// - A `delete` reads nothing first, so its row is known by its `where`: the
//   id, or a name made of the unique key there (`../server/uow/keys.ts`).
// - An update that sets no interested column has read nothing either. It's
//   known by the ids in its `where`, which is enough for a user's grants.
// - A create takes nothing from anybody, so none is made here.

import { nameOfKey } from "../server/uow/keys";
import type { WriteRecord } from "../server/uow/types";
import { idOf, isRecord, pick, recordOf, type Row, type Values, type Written } from "./rows";

/** What an update does to its rows. */
export interface Change {
  readonly data: unknown;
  /** The fields it sets. */
  readonly fields: readonly string[];
  /** Those of them that are interested columns: their old values are read first. */
  readonly touched: readonly string[];
  /** Whether `data` holds a nested write, which may set a foreign key through a relation. */
  readonly nested: boolean;
}

/** `rows`, by id, with none but `columns`. */
export function narrowed(
  rows: ReadonlyMap<string, Values>,
  columns: readonly string[],
): Map<string, Values> {
  return new Map([...rows].map(([id, row]) => [id, pick(row, columns) ?? {}]));
}

/** What Prisma can do to a column instead of giving it a value; `set` holds one. */
const CHANGES: ReadonlySet<string> = new Set([
  ...["set", "unset", "push"],
  ...["increment", "decrement", "multiply", "divide"],
]);

/** The value that `given`, a column's in `data`, leaves in it: `undefined` when only the database knows. */
function valueIn(given: unknown): unknown {
  const [change, ...others] = isRecord(given) ? Object.keys(given) : [];
  if (!isRecord(given) || change === undefined || others.length > 0 || !CHANGES.has(change)) {
    return given;
  }
  return given.set;
}

/**
 * A row after `change`, as far as anybody can tell without an answer: `row`
 * has the interested columns as they were. One that `data` doesn't name stays
 * as it is, unless a nested write may have set it. That can only be a foreign
 * key, which is never a list or an object.
 */
function valuesAfter({ data, nested }: Change, row: Values): Values {
  const given = isRecord(data) ? data : {};
  const stays = (value: unknown): boolean =>
    !nested || (typeof value === "object" && value !== null);
  return Object.fromEntries(
    Object.entries(row).flatMap(([column, old]): [string, unknown][] => {
      if (given[column] === undefined) {
        return stays(old) ? [[column, old]] : [];
      }
      const value = valueIn(given[column]);
      return value === undefined ? [] : [[column, value]];
    }),
  );
}

/** The ids a `where` names itself: `{ id: "a" }`, or `{ id: { in: ["a", "b"] } }`. */
export function namedIds(where: unknown): string[] {
  const id = isRecord(where) ? where.id : undefined;
  const listed = isRecord(id) ? (id.in ?? id.equals) : id;
  return (Array.isArray(listed) ? listed : [listed]).flatMap((one) => idOf({ id: one }) ?? []);
}

/**
 * The records an update tries to make. `rows` are those a read found first,
 * with every interested column, or `undefined` when none was made: then those
 * its `where` names by id.
 */
export function triedUpdate(
  { model, interest }: Pick<Written, "model" | "interest">,
  where: unknown,
  change: Change,
  rows: ReadonlyMap<string, Values> | undefined,
): WriteRecord[] {
  const written: Written = { model, op: "update", fields: change.fields, interest };
  if (rows === undefined) {
    return namedIds(where).map((id) => recordOf(written, id, {}));
  }
  return [...rows].map(([id, row]) =>
    recordOf(written, id, valuesAfter(change, row), pick(row, change.touched)),
  );
}

/** True for one value of a column, and not a filter or the parts of a key. */
function isValue(value: unknown): boolean {
  return value === null || value instanceof Date || !["object", "undefined"].includes(typeof value);
}

/**
 * True when `parts`, which a `where` has under `name`, are a unique key over
 * several columns: `chatId_userId`, whose name is made of theirs, or one with
 * a name of its own when there is nothing else in the `where`. Anything else
 * may be a filter on a related row.
 */
function isKey(name: string, parts: Row, isAlone: boolean): boolean {
  const columns = Object.keys(parts);
  const isNamedSo =
    columns.every((column) => name.includes(column)) && name.length === columns.join("_").length;
  return columns.length > 0 && Object.values(parts).every(isValue) && (isNamedSo || isAlone);
}

/** What a `where` for one row says of it: the columns it names with a value, and whether that is all it says. */
function namedValues(where: unknown): { readonly values: Row; readonly isWhole: boolean } {
  const entries = Object.entries(isRecord(where) ? where : {}).filter(
    ([, value]) => value !== undefined,
  );
  const values: Record<string, unknown> = {};
  let isWhole = true;
  for (const [name, value] of entries) {
    if (isValue(value)) {
      values[name] = value;
    } else if (isRecord(value) && isKey(name, value, entries.length === 1)) {
      Object.assign(values, value);
    } else {
      isWhole = false;
    }
  }
  return { values, isWhole };
}

/** The record a `delete` tries to make: of the row `id`, when a read found it, else of what its `where` says. */
export function triedDelete(
  { model, interest }: Pick<Written, "model" | "interest">,
  where: unknown,
  id: string | undefined,
): WriteRecord[] {
  const { values, isWhole } = namedValues(where);
  const name = id ?? idOf(values) ?? (isWhole ? nameOfKey(values) : undefined);
  return name === undefined
    ? []
    : [recordOf({ model, op: "delete", fields: [], interest }, name, values)];
}
