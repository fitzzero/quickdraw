// How the server finds out whether a write is stored whose answer got lost
// (`lostWrites.ts`): it reads one row. A transaction is stored as a whole or
// not at all, so one row speaks for everything a call has written. When the
// writes take something from somebody, it's the first of those that can be
// judged. Else it's the first of these that there is:
//
// | What was done to the row          | It's stored                  | Not yet                |
// |-----------------------------------|------------------------------|------------------------|
// | it was created                    | when it's there              | when it isn't          |
// | it was deleted                    | when the row is gone         | when it's still there  |
// | it was changed, and its new       | when the changed columns     | when none does, and    |
// | values are known                  | hold the new values          | those whose old values |
// |                                   |                              | are known hold them    |
// | a column counts up or down        | nobody can say               |                        |
// | anything else: JSON, a long text, | nobody can say               |                        |
// | an upsert, a `ctx.touch`          |                              |                        |
//
// Whatever nobody can say is unclear, and so is a row that somebody else has
// written meanwhile. Then everybody is told what the row is now, which a flush
// does anyway. That costs a frame, and to say nothing could leave a page wrong.
// They are told once more when a later look reads something else in the columns
// that count: those that were changed, or those that access hangs on. When there
// is no such column, once more after half a minute, and that's it.
//
// A flush tells of a deleted row without looking. So before it, one more read
// for each table leaves out the deleted rows that are still there. The same read
// finds the id of a row that is known by another key (`keys.ts`), and the
// columns that say which lists a row is in, when its write doesn't have them. So
// when the flush fails after all, only those lists load anew.
//
// A read that fails is one without an answer, and the next one may get it. But
// some can't work, whatever the database is up to: there's no such column, or it
// can't hold such a value. Nobody will ever know about that write then. In one
// read for a whole table it would keep the others from being found, so they are
// read again, each alone.

import { isDeepStrictEqual } from "node:util";
import type { FindTaken, Taken, Taking } from "../access/changes";
import { modelKey, type StorageAdapter, type StorageRow } from "../storage";
import { hasId, keyInName, nameOfKey, rowKey, withoutKeys } from "./keys";
import { isNew, mergeInDoubt, valuesOf } from "./records";
import { ANY_FIELD, type WriteRecord } from "./types";

/** How the rows are read, and which of their columns say what lists they are in. */
export type Reads = Pick<StorageAdapter, "findMany" | "interestOf">;

/** What nobody can judge, and no column says anything of, is told once more after so long. */
export const TELL_AGAIN_MS = 30_000;

/** What a change did to one column: the value it has given it, and the one before, if anybody has read that. */
interface Sign {
  readonly column: string;
  readonly value: unknown;
  readonly old?: unknown;
}

/** The row that speaks for everything a call has written. */
interface Speaker extends Taking {
  /** What a look finds in the row when the change to it is stored. None when nobody can say. */
  readonly signs: readonly Sign[];
}

/** Everything a call has written, while nobody knows whether it's stored. */
export interface InDoubt {
  readonly writes: readonly WriteRecord[];
  /** What it takes from whom, if it's stored. */
  readonly taken: Pick<Taken, "users" | "changes">;
  /** The row that speaks for all of it, and the columns whose change is worth telling again. */
  readonly speaker: Speaker;
  /** The other rows, merged. */
  readonly others: readonly WriteRecord[];
  /** What the speaker held when it was unclear, and everybody was told. */
  told: Told | undefined;
}

/** What a row held, in the columns a look has asked for: `undefined` for one that is gone. */
interface Told {
  readonly values: StorageRow | undefined;
  /** When everybody was told. */
  readonly at: number;
}

/** What a look has found out about a call's writes. */
export interface Found extends Pick<Told, "values"> {
  readonly finding: "stored" | "not yet" | "unclear" | "unreadable";
  /**
   * Those of the writes to flush, when there is something to tell: they are
   * stored, or the speaker is unclear and holds something new.
   */
  readonly news: readonly WriteRecord[] | undefined;
  /** Why no look will ever read the speaker, when it's unreadable. */
  readonly error?: unknown;
}

/** The columns a change gave another value, as far as the old and the new one are known. */
function changed({ op, before = {}, after = {} }: WriteRecord): Sign[] {
  return op === "delete"
    ? []
    : Object.keys(before)
        .filter(
          (column) =>
            Object.hasOwn(after, column) && !isDeepStrictEqual(before[column], after[column]),
        )
        .map((column) => ({ column, value: after[column], old: before[column] }));
}

/** The same, and the plain values that it has given to columns nobody has read before. */
function signsOf(write: WriteRecord): Sign[] {
  const { before = {} } = write;
  const given = Object.entries(valuesOf(write).values)
    .filter(([column]) => !Object.hasOwn(before, column))
    .map(([column, value]) => ({ column, value }));
  return [...changed(write), ...given];
}

/** The write that speaks for `all`, of which `taking` take something from somebody. */
function speakerOf(all: readonly WriteRecord[], taking: readonly Taking[]): Speaker | undefined {
  if (taking.length > 0) {
    const speakers = taking.map((one) => ({ ...one, signs: changed(one.write) }));
    return (
      speakers.find(({ write, signs }) => write.op === "delete" || signs.length > 0) ?? speakers[0]
    );
  }
  const there = all.find(isNew) ?? all.find(({ op }) => op === "delete");
  if (there !== undefined) {
    return { write: there, columns: [], signs: [] };
  }
  const speakers = all.map((write): Speaker => {
    const signs = signsOf(write);
    const columns = signs.length > 0 ? signs.map(({ column }) => column) : valuesOf(write).counted;
    return { write, columns, signs };
  });
  return (
    speakers.find(({ signs }) => signs.length > 0) ??
    speakers.find(({ columns }) => columns.length > 0) ??
    speakers[0]
  );
}

/**
 * What there is to look for of a call's `writes`. `doubt` says which of them
 * may have taken something. `undefined` when nobody knows of any row.
 */
export function inDoubt(writes: readonly WriteRecord[], doubt: FindTaken): InDoubt | undefined {
  const all = mergeInDoubt(writes);
  const { writes: taking, users, changes } = doubt(all);
  const speaker = speakerOf(all, taking);
  return speaker === undefined
    ? undefined
    : {
        writes,
        taken: { users, changes },
        speaker,
        others: all.filter((write) => write !== speaker.write),
        told: undefined,
      };
}

/** False for writes that were told, and that no look can say more about before it's time to tell them again. */
export function isDue({ speaker, told }: InDoubt, now: number): boolean {
  return told === undefined || speaker.columns.length > 0 || now - told.at >= TELL_AGAIN_MS;
}

function pick(row: StorageRow, columns: readonly string[]): StorageRow {
  return Object.fromEntries(columns.map((column) => [column, row[column]]));
}

const DAY_MS = 86_400_000;

/**
 * Whether a column that holds `now` was given `value`. A caller may write a
 * number, a date or a decimal as a text, and a column may keep less of it: only
 * the day, or two digits. `undefined` when it could be that.
 */
function isGiven(now: unknown, value: unknown): boolean | undefined {
  if (isDeepStrictEqual(now, value)) {
    return true;
  }
  if (now === null || now === undefined || value === null) {
    return false;
  }
  if (typeof now === "string" && typeof value === "string") {
    return now.trimEnd() === value.trimEnd() ? undefined : false;
  }
  const isDate = now instanceof Date;
  const [held, given] = isDate
    ? [now.getTime(), new Date(value as string).getTime()]
    : [Number(now), Number(value)];
  const apart = Math.abs(held - given);
  if (Number.isNaN(apart)) {
    return undefined;
  }
  const isRounded = isDate ? apart < DAY_MS : apart < 1 && !Number.isInteger(given);
  return apart === 0 || (isRounded ? undefined : false);
}

/** What a column that holds `now` says of the change to it. */
function saidBy(sign: Sign, now: unknown): Found["finding"] {
  const isStored = isGiven(now, sign.value);
  if (isStored === true) {
    return "stored";
  }
  const isOld = Object.hasOwn(sign, "old") ? isDeepStrictEqual(now, sign.old) : isStored === false;
  return isOld ? "not yet" : "unclear";
}

/** What `row`, as it is now, says of the write to it. */
function judge({ write, signs }: Speaker, row: StorageRow | undefined): Found["finding"] {
  if (write.op === "delete") {
    return row === undefined ? "stored" : "not yet";
  }
  if (row === undefined) {
    // One that was there before may be gone by now. One that goes by a key has it once it's stored.
    const wasThere = hasId(write) && (write.op === "update" || write.before !== undefined);
    return wasThere ? "unclear" : "not yet";
  }
  if (isNew(write)) {
    return "stored";
  }
  const [said, ...others] = new Set(signs.map((sign) => saidBy(sign, row[sign.column])));
  return said === undefined || others.length > 0 ? "unclear" : said;
}

/** `all`, by the table that `writeOf` each of them is in: a look asks each table once. */
function byTable<T>(all: readonly T[], writeOf: (one: T) => WriteRecord): T[][] {
  const tables = new Map<string, T[]>();
  for (const one of all) {
    const model = modelKey(writeOf(one).model);
    const table = tables.get(model) ?? [];
    table.push(one);
    tables.set(model, table);
  }
  return [...tables.values()];
}

/** An id as a table holds it that numbers its rows. */
function numberOf(id: string): number | bigint {
  return Number.isSafeInteger(Number(id)) ? Number(id) : BigInt(id);
}

/**
 * Prisma's codes for a read that can't work: the column can't hold such a value
 * (`P2007`, `P2020`, `P2023`), or there's no such table (`P2021`) or column
 * (`P2022`). What it finds out by itself is a `PrismaClientValidationError`.
 */
const UNREADABLE: ReadonlySet<unknown> = new Set(["P2007", "P2020", "P2021", "P2022", "P2023"]);

/** True when the same read would fail again. After any other error the next one may be answered. */
function isUnreadable(error: unknown): boolean {
  const { name, code } = (error ?? {}) as { readonly name?: unknown; readonly code?: unknown };
  return name === "PrismaClientValidationError" || UNREADABLE.has(code);
}

/**
 * Reads rows of one table, whatever their number in one statement. Each is
 * found by its id, or by the key its write has named it with (`keys.ts`), and
 * goes by that in the answer. Only a delete is made in a table without an id,
 * which is read by keys alone.
 */
async function readRows(
  storage: Reads,
  asked: readonly Taking[],
): Promise<ReadonlyMap<string, StorageRow>> {
  const names = [...new Set(asked.map(({ write }) => write.id))];
  const keys = names.map(keyInName).filter((key) => key !== undefined);
  const ids = names.filter((id) => hasId({ id }));
  const needsId = asked.some(({ write }) => write.op !== "delete");
  const columns = asked.flatMap((one) => one.columns);
  const read = async (byId: readonly unknown[]): Promise<StorageRow[]> => {
    const wanted = [...(byId.length === 0 ? [] : [{ id: { in: byId } }]), ...keys];
    return await storage.findMany(asked[0]?.write.model ?? "", {
      where: wanted.length === 1 ? wanted[0] : { OR: wanted },
      select: Object.fromEntries(
        [
          ...(byId.length > 0 || needsId ? ["id"] : []),
          ...columns,
          ...keys.flatMap((key) => Object.keys(key)),
        ].map((column) => [column, true]),
      ),
    });
  };
  let rows: StorageRow[];
  try {
    rows = await read(ids);
  } catch (error) {
    // A record's id is text. A table that numbers its rows refuses that, before it asks the database.
    if (ids.length === 0 || !ids.every((id) => /^\d+$/.test(id))) {
      throw error;
    }
    rows = await read(ids.map(numberOf));
  }
  const found = new Map(
    rows.filter((row) => row.id !== undefined).map((row) => [String(row.id), row]),
  );
  // Most often there is one kind of key, however many rows go by it.
  for (const kind of new Set(keys.map((key) => JSON.stringify(Object.keys(key))))) {
    const parts = JSON.parse(kind) as string[];
    for (const row of rows) {
      found.set(nameOfKey(pick(row, parts)) ?? "", row);
    }
  }
  return found;
}

/**
 * The columns that say which lists a row is in, as far as its write doesn't
 * have them. A `ctx.touch` stays without: nobody knows where its row was
 * before, and with them it would look as if somebody did.
 */
function missing(storage: Reads, { op, model, fields, after = {} }: WriteRecord): string[] {
  return op === "delete" || fields.includes(ANY_FIELD)
    ? []
    : storage.interestOf(model).filter((column) => !Object.hasOwn(after, column));
}

/** Rows that were read, by the `rowKey` of their writes: `undefined` for one that isn't there. */
type Rows = ReadonlyMap<string, StorageRow | undefined>;

/** Reads those of the rows of `writes` that a flush would tell wrong otherwise. */
async function readOthers(storage: Reads, writes: readonly WriteRecord[]): Promise<Rows> {
  const asked = writes
    .map((write) => ({ write, columns: missing(storage, write) }))
    .filter(({ write, columns }) => write.op === "delete" || !hasId(write) || columns.length > 0);
  const tables = await Promise.all(
    byTable(asked, ({ write }) => write).map(async (table) => {
      const rows = await readRows(storage, table);
      return table.map(({ write }) => [rowKey(write), rows.get(write.id)] as const);
    }),
  );
  return new Map(tables.flat());
}

/** `write` as it's flushed, by the `rows` that were read. None when there is nothing to tell of it. */
function completed(storage: Reads, write: WriteRecord, rows: Rows): WriteRecord[] {
  const key = rowKey(write);
  const row = rows.get(key);
  const isDeleted = write.op === "delete";
  if (row === undefined) {
    // Nobody can read a row by the name that a key has given it.
    return isDeleted || hasId(write) ? [write] : [];
  }
  if (isDeleted) {
    return [];
  }
  const columns = missing(storage, write).filter((column) => Object.hasOwn(row, column));
  const after = columns.length === 0 ? {} : { after: { ...pick(row, columns), ...write.after } };
  return [{ ...write, id: hasId(write) ? write.id : String(row.id), ...after }];
}

/** Those of a call's writes to flush, by the `rows` that were read. */
function newsOf(storage: Reads, writes: readonly WriteRecord[], rows: Rows): WriteRecord[] {
  // Whatever else was done to a row that is deleted, and still there, isn't stored either.
  const left = new Set(
    writes.filter((write) => write.op === "delete" && rows.get(rowKey(write))).map(rowKey),
  );
  return withoutKeys(
    writes
      .filter((write) => !left.has(rowKey(write)))
      .flatMap((write) => completed(storage, write, rows)),
  );
}

/** Looks for the writes of several calls whose speakers are in one table. */
async function findInTable<D extends InDoubt>(
  storage: Reads,
  all: readonly D[],
): Promise<Map<D, Found>> {
  const rows = await readRows(
    storage,
    all.map(({ speaker: { write, columns, signs } }) => ({
      write,
      columns: [...columns, ...signs.map(({ column }) => column), ...missing(storage, write)],
    })),
  );
  const said = all.map((one) => {
    const { write, columns } = one.speaker;
    const row = rows.get(write.id);
    const finding = judge(one.speaker, row);
    const values = row === undefined ? undefined : pick(row, columns);
    const isOther = one.told === undefined || !isDeepStrictEqual(one.told.values, values);
    const isAgain = columns.length === 0 && isDue(one, performance.now());
    const tells = finding === "stored" || (finding === "unclear" && (isOther || isAgain));
    return { one, row, finding, values, tells };
  });
  const others = await readOthers(
    storage,
    said.filter(({ tells }) => tells).flatMap(({ one }) => one.others),
  );
  return new Map(
    said.map(({ one, row, finding, values, tells }) => {
      const read = new Map(others).set(rowKey(one.speaker.write), row);
      return [
        one,
        { finding, values, news: tells ? newsOf(storage, one.writes, read) : undefined },
      ];
    }),
  );
}

/** Looks for the same writes, and finds those that can be read when some can't. */
async function findReadable<D extends InDoubt>(
  storage: Reads,
  all: readonly D[],
): Promise<ReadonlyMap<D, Found>> {
  try {
    return await findInTable(storage, all);
  } catch (error) {
    if (!isUnreadable(error)) {
      throw error;
    }
    if (all.length === 1) {
      const nothing = { finding: "unreadable", values: undefined, news: undefined, error } as const;
      return new Map(all.map((one) => [one, nothing]));
    }
    const each = await Promise.all(all.map(async (one) => await findReadable(storage, [one])));
    return new Map(each.flatMap((found) => [...found]));
  }
}

/**
 * Looks for the writes of several calls. One answer comes for each table that
 * has a speaker, since one may hang while the others come. An answer rejects
 * when the database gives none to any of its reads: nothing is known then.
 */
export function find<D extends InDoubt>(
  storage: Reads,
  all: readonly D[],
): Promise<ReadonlyMap<D, Found>>[] {
  return byTable(all, ({ speaker }) => speaker.write).map(
    async (some) => await findReadable(storage, some),
  );
}
