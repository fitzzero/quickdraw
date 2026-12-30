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
//   Whatever else is in there only says when the row may be deleted. A value
//   that it asks for is an old value of the row. But it's no part of the key,
//   or a row that somebody has changed meanwhile would count as gone.
// - An update that sets no interested column has read nothing either. It's
//   known by the ids in its `where`, or, when that finds one row, by the unique
//   key there, as the row has it once the update is stored. One that takes that
//   key away, and sets it to `null`, leaves nothing to find its row by: any
//   number of rows may have no key.
// - A created row is known by the id that `data` gives it. Without one nobody
//   can look for it, and there is no record.
// - What a change gives its row is kept beside its record, as far as a look can
//   compare it (`givenBy`): numbers, `true` or `false`, dates, `null` and short
//   texts, and by name the columns that only count.

import { hasId, nameOfKey } from "../server/uow/keys";
import type { Given } from "../server/uow/records";
import type { WriteRecord } from "../server/uow/types";
import {
  idOf,
  isRecord,
  keysOf,
  pick,
  recordOf,
  rowsOf,
  type Row,
  type Values,
  type Written,
} from "./rows";
import type { UniqueKeys } from "./schemaText";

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

/** What Prisma can do to a number that only the database knows. */
const COUNTS: ReadonlySet<string> = new Set(["increment", "decrement", "multiply", "divide"]);

/** What Prisma can do to a column instead of giving it a value; `set` holds one. */
const CHANGES: ReadonlySet<string> = new Set(["set", "unset", "push", ...COUNTS]);

/** The value that `given`, a column's in `data`, leaves in it: `undefined` when only the database knows. */
function valueIn(given: unknown): unknown {
  const [change, ...others] = isRecord(given) ? Object.keys(given) : [];
  if (!isRecord(given) || change === undefined || others.length > 0 || !CHANGES.has(change)) {
    return given;
  }
  return given.set;
}

/** A look compares no longer text than this. */
const LONGEST_TEXT = 200;

/** True for a value that a look can compare with what the row holds. */
function isPlain(value: unknown): boolean {
  return typeof value === "string"
    ? value.length <= LONGEST_TEXT
    : value === null ||
        value instanceof Date ||
        ["number", "bigint", "boolean"].includes(typeof value);
}

/** True for `{ increment: 1 }` and the like. */
function isCounted(value: unknown): boolean {
  const [change, ...others] = isRecord(value) ? Object.keys(value) : [];
  return change !== undefined && others.length === 0 && COUNTS.has(change);
}

/** What the `data` of a change gives a row, as far as a look can compare it. */
export function givenBy(data: unknown): Given {
  const columns = Object.entries(isRecord(data) ? data : {});
  return {
    values: Object.fromEntries(
      columns
        .map(([column, value]) => [column, valueIn(value)] as const)
        .filter(([, value]) => isPlain(value)),
    ),
    counted: columns.filter(([, value]) => isCounted(value)).map(([column]) => column),
  };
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

/** The model that is written to, and what a `where` can name its rows by. */
export interface Target extends Pick<Written, "model" | "interest"> {
  /** The unique keys of the model, when its schema is known. */
  readonly keys: UniqueKeys | undefined;
}

/**
 * The records an update tries to make. `rows` are those a read found first,
 * with every interested column, or `undefined` when none was made: then those
 * its `where` names. With `unique` that finds one row, by any unique key.
 */
export function triedUpdate(
  target: Target,
  where: unknown,
  change: Change,
  rows: ReadonlyMap<string, Values> | undefined,
  { unique }: { readonly unique: boolean },
): WriteRecord[] {
  const { model, interest } = target;
  const given = givenBy(change.data);
  const written: Written = { model, op: "update", fields: change.fields, interest, given };
  if (rows === undefined) {
    const names = unique ? namesOfRow(target, where, change.data) : namedIds(where);
    return names.map((name) => recordOf(written, name, {}));
  }
  return [...rows].map(([id, row]) =>
    recordOf(written, id, valuesAfter(change, row), pick(row, change.touched)),
  );
}

/** The records a create of `data`, one row or several, tries to make: of the rows that have an id there. */
export function triedCreate({ model, interest }: Target, data: unknown): WriteRecord[] {
  const written: Written = { model, op: "create", fields: keysOf(data), interest };
  return rowsOf(data).flatMap((row) => {
    const id = idOf(row);
    const values = interest
      .map((column) => [column, valueIn(row[column])] as const)
      .filter(([, value]) => value !== undefined);
    return id === undefined ? [] : [recordOf(written, id, Object.fromEntries(values))];
  });
}

/** True for one value of a column, and not a filter or the parts of a key. */
function isValue(value: unknown): boolean {
  return value === null || value instanceof Date || !["object", "undefined"].includes(typeof value);
}

/** True for a value that a unique key finds a row by. Any number of rows may have `null` there. */
function isUnique(value: unknown): boolean {
  return value !== null && isValue(value);
}

/** What a `where` asks of a column when it asks for one value: `{ equals: "Read" }` is `"Read"`. */
function valueAsked(asked: unknown): unknown {
  const isOne = isRecord(asked) && Object.keys(asked).join() === "equals" && isValue(asked.equals);
  return isOne ? asked.equals : asked;
}

/**
 * True when `parts`, which a `where` has under `name`, are a unique key over
 * several columns. Without the schema it's one whose name is made of theirs, as
 * `chatId_userId` is, or whatever is there with nothing beside it. Anything
 * else may be a filter on a related row.
 */
function isKey(name: string, parts: Row, keys: UniqueKeys | undefined, isAlone: boolean): boolean {
  const columns = Object.keys(parts);
  if (columns.length < 2 || !Object.values(parts).every(isUnique)) {
    return false;
  }
  const isNamedSo =
    columns.every((column) => name.includes(column)) && name.length === columns.join("_").length;
  return keys === undefined ? isNamedSo || isAlone : keys.has(name);
}

/** What a `where` for one row says of it. */
interface Named {
  /** The columns that it names with a value. */
  readonly values: Row;
  /** Those of one unique key, which find that row and no other. None when nobody can tell which they are. */
  readonly key: Row;
}

/**
 * Reads a `where` with the unique `keys` of its model, or without the schema.
 * Prisma takes no `where` without such a key. So when the schema shows none in
 * there, it isn't all there. Then a key over several columns still counts, by its
 * name or by being alone. A single column doesn't: the schema has it, and
 * doesn't say that it's unique.
 */
function namedRow(where: unknown, keys?: UniqueKeys): Named {
  const asked = Object.entries(isRecord(where) ? where : {}).flatMap(([name, value]) =>
    value === undefined ? [] : [[name, valueAsked(value)] as const],
  );
  const single = asked.filter(([, value]) => isValue(value));
  const togetherBy = (uniques: UniqueKeys | undefined): Row[] =>
    asked.flatMap(([name, value]) =>
      isRecord(value) && isKey(name, value, uniques, asked.length === 1) ? [value] : [],
    );
  const finding = single.filter(([, value]) => isUnique(value));
  const unique = finding.find(([name]) => keys?.has(name));
  const declared = togetherBy(keys);
  const together = declared.length > 0 || unique !== undefined ? declared : togetherBy(undefined);
  const values = Object.assign(Object.fromEntries(single), ...together) as Row;
  const [key] = together;
  if (key !== undefined) {
    return { values, key };
  }
  if (keys !== undefined) {
    return { values, key: unique === undefined ? {} : Object.fromEntries([unique]) };
  }
  // One of the columns is unique, unless the key is among the rest, by a name of its own.
  const mayBeElsewhere = asked.some(
    ([, value]) => Array.isArray(value) || (isRecord(value) && Object.keys(value).length > 1),
  );
  return { values, key: mayBeElsewhere ? {} : Object.fromEntries(finding) };
}

/**
 * What the one row is known by that a `where` finds, if anything: its id, or a
 * name made of the key there, with what `data` changes in that key. A row that
 * still goes by the old one isn't changed yet. A table without an id has no
 * records.
 */
export function namesOfRow({ keys }: Target, where: unknown, data: unknown): string[] {
  const ids = namedIds(where);
  if (ids.length > 0 || keys?.has("id") === false) {
    return ids;
  }
  const given = isRecord(data) ? data : {};
  const key = Object.entries(namedRow(where, keys).key).map(
    ([column, value]) =>
      [column, given[column] === undefined ? value : valueIn(given[column])] as const,
  );
  const name = key.every(([, value]) => isUnique(value))
    ? nameOfKey(Object.fromEntries(key))
    : undefined;
  return name === undefined ? [] : [name];
}

/**
 * The record of an upsert that creates its row from `data`, since a read found
 * none by its `where`: by the id in `data`, or by the key that finds it from
 * then on. An id in `where` alone isn't the one that the row gets.
 */
export function triedNew(target: Target, where: unknown, data: unknown): WriteRecord[] {
  const created = triedCreate(target, data);
  return created.length > 0
    ? created
    : namesOfRow(target, where, data)
        .filter((id) => !hasId({ id }))
        .map((id) => ({ model: target.model, id, op: "create", fields: keysOf(data) }));
}

/**
 * The record a `delete` tries to make: of the row `id`, when a read found it,
 * else of what its `where` says.
 */
export function triedDelete(
  { model, interest, keys }: Target,
  where: unknown,
  id: string | undefined,
): WriteRecord[] {
  const { values, key } = namedRow(where, keys);
  const name = id ?? idOf(values) ?? nameOfKey(key);
  return name === undefined
    ? []
    : [recordOf({ model, op: "delete", fields: [], interest }, name, values)];
}
