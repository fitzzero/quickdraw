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
// | values are known                  | hold the new values, and     | those whose old values |
// |                                   | that proves it (below)       | are known hold them    |
// | a column counts up or down        | nobody can say               |                        |
// | anything else: JSON, a long text, | nobody can say               |                        |
// | an upsert, a `ctx.touch`          |                              |                        |
//
// Whatever nobody can say is unclear, and so is a row that somebody else has
// written meanwhile. Then everybody is told what the row is now, which a flush
// does anyway. That costs a frame, and to say nothing could leave a page wrong.
// They are told once more when a later look reads something else in the columns
// that count: those that were changed, or those that access hangs on. When no
// such column would show it, once more after half a minute, and that's it.
//
// A new value proves nothing by itself: a form that sends all of its fields sets
// the title to what it was. So a row that holds the new values is one whose
// change is stored only when that is known: the old value of a column was
// another one, or an earlier look has read another one. Without that it's enough
// when these columns are all that was written, since there is nothing else to
// miss then. Otherwise, with JSON beside the title or another row beside this
// one, it's unclear.
//
// The same goes for an old value that a look can't tell from the new one: a
// column that keeps only the day of a date held that day before, and holds it
// afterwards. It says nothing, neither that the change is stored nor that it
// isn't. So another column whose old value is known speaks instead, if any. A
// column whose old value nobody has read gives way to that one, too, as long as it
// holds what it was given. When it holds something else, both speak.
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
  /** A row that holds all of them says that everything is stored, though it may have held them before. */
  readonly isEnough: boolean;
  /** Everything may arrive without a change in `columns`: whoever was told is told once more after a while. */
  readonly isSilent: boolean;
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
  /** A look has read another value than a new one. So once the row holds them all, the change has arrived. */
  hasDiffered: boolean;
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
  /** The speaker held something else than the new values. */
  readonly differs?: boolean;
  /** Everybody is told for the second time, and no look would say more. */
  readonly isLast?: boolean;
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

/** True when somebody has read the old value, and a look can tell it from the new one. */
function isKnown(sign: Sign): boolean {
  return Object.hasOwn(sign, "old") && isGiven(sign.old, sign.value) === false;
}

/** True when a row that holds the new values in `columns` has everything that `write` gave it. */
function saysAll(
  { fields, before = {}, after = {} }: WriteRecord,
  columns: readonly string[],
  counted: readonly string[],
): boolean {
  // One that has kept its value is there in any case.
  const isKept = (field: string): boolean =>
    Object.hasOwn(before, field) &&
    Object.hasOwn(after, field) &&
    isDeepStrictEqual(before[field], after[field]);
  return counted.length === 0 && fields.every((field) => columns.includes(field) || isKept(field));
}

/** The write that speaks for `all`, of which `taking` take something from somebody. */
function speakerOf(all: readonly WriteRecord[], taking: readonly Taking[]): Speaker | undefined {
  if (taking.length > 0) {
    const speakers = taking.map((one): Speaker => {
      const signs = changed(one.write);
      const isEnough = signs.some(isKnown);
      const isSilent = one.columns.length === 0 || (signs.length > 0 && !isEnough);
      return { ...one, signs, isEnough, isSilent };
    });
    return (
      speakers.find(({ write, isEnough }) => write.op === "delete" || isEnough) ??
      speakers.find(({ signs }) => signs.length > 0) ??
      speakers[0]
    );
  }
  const there = all.find(isNew) ?? all.find(({ op }) => op === "delete");
  if (there !== undefined) {
    // Whether a row is gone can be unclear, and then no column shows it either.
    const isSilent = there.op === "delete";
    return { write: there, columns: [], signs: [], isEnough: true, isSilent };
  }
  const speakers = all.map((write): Speaker => {
    const signs = signsOf(write);
    const { counted } = valuesOf(write);
    const columns = [...new Set([...signs.map(({ column }) => column), ...counted])];
    const isAll = signs.length > 0 && all.length === 1 && saysAll(write, columns, counted);
    const isEnough = isAll || signs.some(isKnown);
    return { write, columns, signs, isEnough, isSilent: !isEnough && counted.length === 0 };
  });
  return (
    speakers.find(({ signs }) => signs.some(isKnown)) ??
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
        hasDiffered: false,
      };
}

/** True when it's time to tell writes once more that may have arrived without a sign. */
function isAgain({ speaker, told }: InDoubt, now: number): boolean {
  return speaker.isSilent && told !== undefined && now - told.at >= TELL_AGAIN_MS;
}

/** False for writes that were told, and that no look can say more about before it's time to tell them again. */
export function isDue(one: InDoubt, now: number): boolean {
  return one.told === undefined || one.speaker.columns.length > 0 || isAgain(one, now);
}

function pick(row: StorageRow, columns: readonly string[]): StorageRow {
  return Object.fromEntries(columns.map((column) => [column, row[column]]));
}

const DAY_MS = 86_400_000;

/** So many digits a number holds for sure. */
const EXACT_DIGITS = 15;

/** Two dates: a column may keep only the day of one, or only its time, on the first day of 1970. */
function isSameDate(now: Date, value: unknown): boolean | undefined {
  if (!(value instanceof Date) && typeof value !== "string" && typeof value !== "number") {
    return false;
  }
  const given = new Date(value).getTime();
  const apart = Math.abs(now.getTime() - given);
  if (Number.isNaN(apart) || apart === 0) {
    return apart === 0 || undefined;
  }
  const isTime = now.getTime() >= 0 && now.getTime() < DAY_MS && apart % DAY_MS === 0;
  return apart < DAY_MS || isTime ? undefined : false;
}

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

/** True for an object with braces, as JSON has it, and not one of a class, such as a decimal. */
function isPlainObject(value: unknown): boolean {
  return (
    typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype
  );
}

/** What `read` gives, or `undefined` when it throws: an object may have a `toString` or a `toJSON` that does. */
function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** The digits of a number, a bigint, a decimal or a text of one. `undefined` for anything else, such as JSON or bytes. */
function digitsOf(value: unknown): string | undefined {
  // Bytes have a text, too: that of `[7]` is "7", and so is that of a `Buffer` with the letter 7.
  const isWritten =
    typeof value === "object"
      ? value !== null &&
        !Array.isArray(value) &&
        !ArrayBuffer.isView(value) &&
        !(value instanceof Date) &&
        !isPlainObject(value)
      : ["number", "bigint", "string"].includes(typeof value);
  const text = isWritten ? attempt(() => String(value).trim()) : undefined;
  return text !== undefined && NUMBER.test(text) ? text : undefined;
}

/** True for the digits of 0, and not for those of a number that is only too small for JavaScript. */
function isZero(digits: string): boolean {
  return !/[1-9]/.test(digits.replace(/e.*$/i, ""));
}

/** Two numbers, of which one may be a text, a bigint or a decimal. */
function isSameNumber(now: unknown, value: unknown): boolean | undefined {
  const [held, given] = [digitsOf(now), digitsOf(value)];
  if (held === undefined || given === undefined) {
    return false;
  }
  if (held === given) {
    return true;
  }
  if (typeof now === "bigint" && typeof value === "bigint") {
    return false;
  }
  const apart = Math.abs(Number(held) - Number(given));
  if (Number.isNaN(apart)) {
    // Both are too big for JavaScript, which takes either for `Infinity`.
    return undefined;
  }
  if (apart === 0) {
    if (isZero(held) !== isZero(given)) {
      return false;
    }
    const isExact = [held, given].every((one) => one.replace(/\D/g, "").length <= EXACT_DIGITS);
    const isTooSmall = Number(held) === 0 && !isZero(held);
    return (isExact && !isTooSmall) || undefined;
  }
  return apart < 1 && !Number.isInteger(Number(given)) ? undefined : false;
}

/** A text without what a column may spell its own way: it may fill one up with blanks, or have UUIDs in small letters. */
function plain(text: string): string {
  return text.trimEnd().toLowerCase();
}

/** Two texts, of which a column may have spelled one its own way. */
function isSameText(now: string, value: string): boolean | undefined {
  return plain(now) === plain(value) ? undefined : false;
}

/**
 * True for two lists or objects that are the same once they are stored as JSON:
 * that drops a key which is `undefined`, and makes a text of a date.
 */
function isSameJson(now: unknown, value: unknown): boolean {
  const isJson = [now, value].every((one) => Array.isArray(one) || isPlainObject(one));
  // A list of bigints is a column of its own kind, and JSON has none.
  const stored = (one: unknown): unknown =>
    JSON.parse(
      JSON.stringify(one, (_key, part: unknown) =>
        typeof part === "bigint" ? String(part) : part,
      ),
    );
  // JSON can't hold an object that is in itself.
  return isJson && attempt(() => isDeepStrictEqual(stored(now), stored(value))) === true;
}

/**
 * Whether a column that holds `now` was given `value`. A caller may write a
 * number, a date or a decimal as a text, and a column may keep less of it, or
 * spell it another way. `undefined` when it could be that.
 */
function isGiven(now: unknown, value: unknown): boolean | undefined {
  if (isDeepStrictEqual(now, value) || isSameJson(now, value)) {
    return true;
  }
  if (now instanceof Uint8Array && value instanceof Uint8Array) {
    // A `Buffer` is stored as bytes, and read as a `Uint8Array`.
    return Buffer.compare(now, value) === 0;
  }
  // `true` and `false` have one spelling, and no column keeps less of them.
  if ([now, value].some((one) => one === null || typeof one === "boolean") || now === undefined) {
    return false;
  }
  if (typeof now === "string" && typeof value === "string") {
    return isSameText(now, value);
  }
  return now instanceof Date ? isSameDate(now, value) : isSameNumber(now, value);
}

/** What a column that holds `now` says of the change to it. */
function saidBy(sign: Sign, now: unknown): Found["finding"] {
  const isStored = isGiven(now, sign.value);
  if (isStored === true) {
    return "stored";
  }
  const isOld = !Object.hasOwn(sign, "old") || isDeepStrictEqual(now, sign.old);
  return isStored === false && isOld ? "not yet" : "unclear";
}

/**
 * Those of `signs` that say something of `row`. Beside a known one, any other
 * says something only when its column holds another value than the new one: it
 * may have held the new one before.
 */
function telling(signs: readonly Sign[], row: StorageRow): readonly Sign[] {
  return signs.some(isKnown)
    ? signs.filter((sign) => isKnown(sign) || isGiven(row[sign.column], sign.value) === false)
    : signs;
}

/** What `row`, as it is now, says of the write to it. */
function judge(
  { speaker: { write, signs, isEnough }, hasDiffered }: InDoubt,
  row: StorageRow | undefined,
  isAmbiguous: boolean,
): Found["finding"] {
  if (write.op === "delete") {
    if (isAmbiguous) {
      return "unclear";
    }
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
  const [said, ...others] = new Set(
    telling(signs, row).map((sign) => saidBy(sign, row[sign.column])),
  );
  if (said === undefined || others.length > 0) {
    return "unclear";
  }
  return said === "stored" && !isEnough && !hasDiffered ? "unclear" : said;
}

/** True when the speaker doesn't hold the new values. A column that may keep less of one says nothing. */
function differs({ signs }: Speaker, row: StorageRow | undefined): boolean {
  return signs.some(({ column, value }) => isGiven(row?.[column], value) === false);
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

/** True when `row` may be the one that `key` finds, however its columns spell that. */
function isAlike(row: StorageRow, key: StorageRow): boolean {
  return Object.entries(key).every(([column, value]) => isGiven(row[column], value) !== false);
}

/** The name of `key`, the same for every spelling of the texts in it. */
function plainName(key: StorageRow): string | undefined {
  return nameOfKey(
    Object.fromEntries(
      Object.entries(key).map(([column, value]) => [
        column,
        typeof value === "string" ? plain(value) : value,
      ]),
    ),
  );
}

/** The rows a read has found, by the ids and names of the writes to them. */
interface ReadRows {
  readonly found: ReadonlyMap<string, StorageRow>;
  /** The names whose key finds rows, but not one that is the row for sure. None of those is in `found`. */
  readonly ambiguous: ReadonlySet<string>;
}

/**
 * Reads rows of one table, whatever their number in one statement, but for a
 * key that a column spells its own way. Each is found by its id, or by the key
 * its write has named it with (`keys.ts`), and goes by that in the answer. Only
 * a delete is made in a table without an id, which is read by keys alone.
 */
async function readRows(storage: Reads, asked: readonly Taking[]): Promise<ReadRows> {
  const names = [...new Set(asked.map(({ write }) => write.id))];
  const named = names.flatMap((name) => {
    const key = keyInName(name);
    return key === undefined ? [] : [{ name, key }];
  });
  const allKeys = named.map(({ key }) => key);
  const ids = names.filter((id) => hasId({ id }));
  const needsId = asked.some(({ write }) => write.op !== "delete");
  const columns = asked.flatMap((one) => one.columns);
  const read = async (byId: readonly unknown[], keys = allKeys): Promise<StorageRow[]> => {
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
  const ambiguous = new Set<string>();
  /** How many rows there are for a key, however they spell it. */
  const spelled = new Map<string | undefined, number>();
  // Most often there is one kind of key, however many rows go by it.
  for (const kind of new Set(allKeys.map((key) => JSON.stringify(Object.keys(key))))) {
    const parts = JSON.parse(kind) as string[];
    for (const row of rows) {
      const key = pick(row, parts);
      const name = nameOfKey(key);
      const plainly = plainName(key);
      spelled.set(plainly, (spelled.get(plainly) ?? 0) + 1);
      if (name !== undefined && found.has(name)) {
        ambiguous.add(name);
      } else if (name !== undefined) {
        found.set(name, row);
      }
    }
  }
  // A key that isn't unique after all says nothing of which row it was.
  for (const name of ambiguous) {
    found.delete(name);
  }
  // A column may spell a key its own way: a UUID, a text without upper and lower case, or one of a
  // fixed length. Among several rows one may only look like it, so the database says which it finds.
  // It may find more than the one that is spelled as the key is, and then none is the row for sure.
  const isOne = names.length === 1;
  const isOpen = (name: string, key: StorageRow): boolean => {
    if (found.has(name)) {
      return (isOne ? rows.length : (spelled.get(plainName(key)) ?? 0)) > 1;
    }
    return isOne || rows.some((row) => isAlike(row, key));
  };
  await Promise.all(
    named
      .filter(({ name, key }) => !ambiguous.has(name) && isOpen(name, key))
      .map(async ({ name, key }) => {
        const [row, ...others] = isOne ? rows : await read([], [key]);
        if (row !== undefined && others.length === 0 && isAlike(row, key)) {
          found.set(name, row);
        } else if (row !== undefined) {
          found.delete(name);
          ambiguous.add(name);
        }
      }),
  );
  return { found, ambiguous };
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
      const { found } = await readRows(storage, table);
      return table.map(({ write }) => [rowKey(write), found.get(write.id)] as const);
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
  const { found: rows, ambiguous } = await readRows(
    storage,
    all.map(({ speaker: { write, columns, signs } }) => ({
      write,
      columns: [...columns, ...signs.map(({ column }) => column), ...missing(storage, write)],
    })),
  );
  const said = all.map((one) => {
    const { write, columns } = one.speaker;
    const row = rows.get(write.id);
    const finding = judge(one, row, ambiguous.has(write.id));
    const values = row === undefined ? undefined : pick(row, columns);
    const isOther = one.told === undefined || !isDeepStrictEqual(one.told.values, values);
    const isOff = differs(one.speaker, row);
    // Once a column has differed, it shows by itself when the change arrives.
    const mayBeMissed = finding === "unclear" && !isOff && !one.hasDiffered;
    const isLast = mayBeMissed && isAgain(one, performance.now());
    const tells = finding === "stored" || (finding === "unclear" && (isOther || isLast));
    return { one, row, finding, values, tells, isLast, differs: isOff };
  });
  const others = await readOthers(
    storage,
    said.filter(({ tells }) => tells).flatMap(({ one }) => one.others),
  );
  return new Map(
    said.map(({ one, row, tells, ...found }) => {
      const read = new Map(others).set(rowKey(one.speaker.write), row);
      return [one, { ...found, news: tells ? newsOf(storage, one.writes, read) : undefined }];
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
