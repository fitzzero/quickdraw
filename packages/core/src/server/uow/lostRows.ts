// How the server finds out whether a write is stored whose answer got lost
// (`lostWrites.ts`): it reads one row. A transaction is stored as a whole or
// not at all, so one row speaks for everything a call has written: the first
// that can be judged.
//
// | What was done to the row          | It's stored                  | Not yet                |
// |-----------------------------------|------------------------------|------------------------|
// | it was deleted                    | when the row is gone         | when it's still there  |
// | it was changed, and its old and   | when the changed columns     | when they hold the old |
// | its new values are known          | hold the new values          | ones                   |
//
// Anything else is unclear: the columns hold neither, since somebody else has
// written the row meanwhile, or nobody has read the old values (a user's
// grants, a `ctx.touch`). Then everybody is told what the row is now, which a
// flush does anyway, and once more when a later look reads something else in
// the columns that access hangs on.
//
// A flush tells of a deleted row without looking. So before it, one more read
// for each table leaves out the deleted rows that are still there.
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
import { mergeInDoubt } from "./records";
import type { WriteRecord } from "./types";

/** How the rows are read. */
type Reads = Pick<StorageAdapter, "findMany">;

/** Everything a call has written, while nobody knows whether it's stored. */
export interface InDoubt {
  readonly writes: readonly WriteRecord[];
  /** What it takes from whom, if it's stored. */
  readonly taken: Pick<Taken, "users" | "changes">;
  /** The row that speaks for all of it, and the columns a look reads of that. */
  readonly speaker: Taking;
  /** The rows it deletes. */
  readonly deletes: readonly WriteRecord[];
  /** What the speaker held when it was unclear, and everybody was told. */
  told: Told | undefined;
}

/** What a row held, in the columns a look has asked for: `undefined` for one that is gone. */
interface Told {
  readonly values: StorageRow | undefined;
}

/** What a look has found out about a call's writes. */
export interface Found extends Told {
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
function changed({ op, before = {}, after = {} }: WriteRecord): string[] {
  return op === "delete"
    ? []
    : Object.keys(before).filter(
        (column) =>
          Object.hasOwn(after, column) && !isDeepStrictEqual(before[column], after[column]),
      );
}

/**
 * What there is to look for of a call's `writes`: those that may have taken
 * something, as `doubt` says. `undefined` when none did: somebody may see
 * something late then, and nobody goes on reading what they may not.
 */
export function inDoubt(writes: readonly WriteRecord[], doubt: FindTaken): InDoubt | undefined {
  const all = mergeInDoubt(writes);
  const { writes: taking, users, changes } = doubt(all);
  const [first] = taking;
  if (first === undefined) {
    return undefined;
  }
  const isJudged = ({ write }: Taking): boolean =>
    write.op === "delete" || changed(write).length > 0;
  return {
    writes,
    taken: { users, changes },
    speaker: taking.find(isJudged) ?? first,
    deletes: all.filter((write) => write.op === "delete"),
    told: undefined,
  };
}

function pick(row: StorageRow, columns: readonly string[]): StorageRow {
  return Object.fromEntries(columns.map((column) => [column, row[column]]));
}

/** What `row`, as it is now, says of the write to it. */
function judge(write: WriteRecord, row: StorageRow | undefined): Found["finding"] {
  if (write.op === "delete") {
    return row === undefined ? "stored" : "not yet";
  }
  const columns = changed(write);
  const holds = (values: StorageRow = {}): boolean =>
    row !== undefined &&
    columns.length > 0 &&
    columns.every((column) => isDeepStrictEqual(row[column], values[column]));
  if (holds(write.after)) {
    return "stored";
  }
  return holds(write.before) ? "not yet" : "unclear";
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
 * found by its id, or by the key a delete has named it with (`keys.ts`), and
 * goes by that in the answer. A table without an id is read by keys alone.
 */
async function readRows(
  storage: Reads,
  asked: readonly Taking[],
): Promise<ReadonlyMap<string, StorageRow>> {
  const names = [...new Set(asked.map(({ write }) => write.id))];
  const keys = names.map(keyInName).filter((key) => key !== undefined);
  const ids = names.filter((id) => hasId({ id }));
  const columns = asked.flatMap((one) => [...one.columns, ...changed(one.write)]);
  const read = async (byId: readonly unknown[]): Promise<StorageRow[]> => {
    const wanted = [...(byId.length === 0 ? [] : [{ id: { in: byId } }]), ...keys];
    return await storage.findMany(asked[0]?.write.model ?? "", {
      where: wanted.length === 1 ? wanted[0] : { OR: wanted },
      select: Object.fromEntries(
        [
          ...(byId.length === 0 ? [] : ["id"]),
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

/** Those of `deletes` whose rows are still there, by `rowKey`. */
async function stillThere(
  storage: Reads,
  deletes: readonly WriteRecord[],
): Promise<ReadonlySet<string>> {
  const left = await Promise.all(
    byTable(deletes, (write) => write).map(async (table) => {
      const rows = await readRows(
        storage,
        table.map((write) => ({ write, columns: [] })),
      );
      return table.filter((write) => rows.has(write.id)).map(rowKey);
    }),
  );
  return new Set(left.flat());
}

/** Looks for the writes of several calls whose speakers are in one table. */
async function findInTable<D extends InDoubt>(
  storage: Reads,
  all: readonly D[],
): Promise<Map<D, Found>> {
  const rows = await readRows(
    storage,
    all.map(({ speaker }) => speaker),
  );
  const said = all.map((one) => {
    const { write, columns } = one.speaker;
    const row = rows.get(write.id);
    const finding = judge(write, row);
    const values = row === undefined ? undefined : pick(row, columns);
    const isNew = one.told === undefined || !isDeepStrictEqual(one.told.values, values);
    const tells = finding === "stored" || (finding === "unclear" && isNew);
    return { one, finding, values, tells };
  });
  const left = await stillThere(
    storage,
    said
      .filter(({ tells }) => tells)
      // What has become of the speaker is known.
      .flatMap(({ one }) => one.deletes.filter((write) => write !== one.speaker.write)),
  );
  return new Map(
    said.map(({ one, finding, values, tells }) => {
      const news = tells
        ? withoutKeys(one.writes.filter((write) => !left.has(rowKey(write))))
        : undefined;
      return [one, { finding, values, news }];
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
