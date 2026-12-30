// The Prisma operation table (RFC 0003 section 5.2): for each write, how the
// tracking hook learns the ids it touched, the fields it set, and the
// interested columns' values before and after, and what that costs.
//
// | Operation           | Recorded as | Ids and values from                | Extra statements             |
// |---------------------|-------------|------------------------------------|------------------------------|
// | create              | create      | the result                         | none                         |
// | upsert              | create, or  | the result; old values from a read | one read, only when `update` |
// |                     | update when | that also says the row existed     | sets an interested column or |
// |                     | read found  |                                    | holds a nested write         |
// | update              | update      | the result; old values from a read | one read, only when `data`   |
// |                     |             |                                    | sets an interested column or |
// |                     |             |                                    | holds a nested write         |
// | delete              | delete      | the result (the deleted row)       | none; for a via entry model, |
// |                     |             |                                    | one read per junction, and   |
// |                     |             |                                    | one for the id when `where`  |
// |                     |             |                                    | names no `id`                |
// | createMany          | create      | rewritten to createManyAndReturn   | none                         |
// | updateMany          | update      | rewritten to updateManyAndReturn   | as updateManyAndReturn       |
// | createManyAndReturn | create      | the result                         | none                         |
// | updateManyAndReturn | update      | the result; old values from a read | one read, only when `data`   |
// |                     |             |                                    | sets an interested column    |
// | deleteMany          | delete      | a read with the same `where`       | one read; for a via entry    |
// |                     |             |                                    | model, one per junction more |
// |                     |             |                                    | when the read found rows     |
//
// A `delete` or `deleteMany` of a via entry model (one whose junction a
// `via` collection registered: `registerLinks`) reads the junction rows that
// link the rows it deletes first, through the open transaction, and records
// them in each write's `links` (possibly none), so its flush tells only the
// scopes the row was linked to (the 5.1 audit's COLL-3; `links.ts`).
//
// `fields` are the keys of `data` (for upsert, of `update` when the row
// existed, of `create` when it did not, and of both when no read told; such
// a create is marked `mayHaveExisted`). An `update` (or an upsert's
// `update`) whose `data` holds a nested write may set a foreign key through
// a relation (`project: { connect }`, `parent: { disconnect: true }`), which
// its keys do not name: it reads every interested column first and lists
// them all in `fields`, so an access change it makes is seen (the 5.1
// audit's DATA-1). The rows the nested write itself creates, changes or
// deletes are not seen.
// When a `select` (or `omit`) would hide the `id` or an interested column,
// the hook adds it and strips it from the result again, so the caller gets
// exactly what it asked for. The hook's own reads, and the `...AndReturn`
// form a `createMany` or `updateMany` runs as, go through the client the
// operation came from: an interactive transaction's (`Runtime.delegate`),
// so they see its uncommitted rows, or the root client's, whose work runs
// outside every transaction even inside one's callback. A `deleteMany`
// with a `limit` deletes exactly the rows its read found.
//
// Inside an array-form `$transaction([...])` an operation cannot be replaced
// by another one, so `createMany` and `updateMany` run as they are there:
// `updateMany` reads its ids first, and `createMany` is tracked only when
// every row it creates has an explicit `id`. A batch has no transaction
// client, so every read made first there (`deleteMany`'s and `updateMany`'s
// ids, an `update`'s old values) runs on the root client, outside the batch,
// and misses what the batch's earlier statements changed: a development
// warning says so once per model and operation.
//
// A write that certainly changed nothing records nothing (finding F7.2 of
// the quickdraw-chat review), so no frame, delta, topic change,
// `refreshEntry` or `affects` hop follows it. Only the write itself tells:
//
// - a write that matched no row (`updateMany`, `updateManyAndReturn` or
//   `deleteMany`; in a batch, an `updateMany` answering count 0);
// - a `data` (or an upsert's `update`) with nothing to write, `{}` or only
//   `undefined` values, for which Prisma writes nothing at all.
//
// A write that sets a column to the value it held is recorded like any
// other. Comparing the values the hook read before the write with the ones
// it returned cannot tell: that read is not atomic with the write (in an
// array-form batch it runs before the whole batch, and elsewhere another
// write may land between the two), so a real change would be lost and its
// subscribers left on a value the database no longer holds. rc.5 skipped
// such writes; the final review of the release candidates showed both.
//
// An upsert whose `update` sets nothing changes a row only when it creates
// one, and nothing it returns tells which it did. Its read replaces it:
// `findUnique` with its `where` and selection answers for a row that exists
// (one statement, as the upsert was), and only a missing row runs the upsert
// after it, recorded as a create (one statement more). In a batch, where no
// operation can be replaced, it is still recorded as a create that may have
// found its row.
//
// The answer to a write may get lost, and with it everything the table takes
// from the result. So each such statement goes
// through `Runtime.send`, with the records that are known without an answer
// (`tried.ts`). A read made first takes every interested column for that,
// though the record of a write that was answered keeps only those it set: the
// others say whose row it is.

import { quietly } from "../server/devWarnings";
import type { LinkInterest } from "../server/storage";
import type { Statement } from "../server/uow/statementChecks";
import type { WriteRecord } from "../server/uow/types";
import type { WriteTracker } from "../server/uow/unitOfWork";
import { readLinks, withLinks, type Links } from "./links";
import { findNestedWrites } from "./nested";
import { idOf, isRecord, keysOf, pick, recordOf, rowsOf, type Row, type Values } from "./rows";
import type { UniqueKeys } from "./schemaText";
import {
  givenBy,
  namesOfRow,
  narrowed,
  triedCreate,
  triedDelete,
  triedNew,
  triedUpdate,
  type Change,
  type Target,
} from "./tried";

export { idOf };
export type { Row };

/** A Prisma operation's arguments. */
export type Args = Readonly<Record<string, unknown>>;

/** The model methods the hook's own queries use. */
export interface Delegate {
  findMany(args: Args): Promise<Row[]>;
  findUnique(args: Args): Promise<Row | null>;
  count(args: Args): Promise<number>;
  createManyAndReturn(args: Args): Promise<Row[]>;
  updateManyAndReturn(args: Args): Promise<Row[]>;
}

/**
 * What every operation handler shares. A tracked client has one for the
 * operations of its root client, and one for each interactive transaction
 * begun on it, its savepoints included (`trackPrisma.ts`), which differ in
 * where the hook's own queries run and where the writes are recorded.
 */
export interface Runtime {
  readonly tracker: WriteTracker;
  /**
   * False for a transaction's client once its transaction ended: the hook
   * then runs an operation as written, untracked, and Prisma refuses it.
   */
  live(): boolean;
  /**
   * True for an array-form batch's own operation: it runs in the batch, so
   * it cannot be replaced by another, and a read made first runs outside
   * the batch. Never for a transaction client's, which runs in its
   * transaction even when a batch holds it.
   */
  inBatch(): boolean;
  /**
   * The model's delegate for the hook's own queries: on the root client for
   * the root client's operations, which run outside every transaction even
   * inside one's callback; on the innermost open savepoint's client, else the
   * transaction's own, for a transaction client's, wherever it is used.
   */
  delegate(model: string): Delegate;
  /**
   * Runs the statement that stores a write. When its answer gets lost, `tried`
   * are the records nobody knows the end of: those the handler would have made
   * of the answer, as far as they are known without one.
   */
  send<T>(tried: () => readonly WriteRecord[], run: () => Promise<T>): Promise<T>;
  /** Records the writes of an operation where it ran (`WriteTracker.record`). */
  record(writes: readonly WriteRecord[]): void;
  /** Hands a statement to the development checks, where it ran (`WriteTracker.observe`). */
  observe(statement: Statement): void;
  interestOf(model: string): readonly string[];
  /** The junctions whose links a delete of `model` reads first (`registerLinks`). */
  linksOf(model: string): readonly LinkInterest[];
  /** The unique keys of `model`, when the client's schema is known. */
  keysOf(model: string): UniqueKeys | undefined;
  /** Models whose writes run untracked: no usable `id` column. */
  readonly untracked: Set<string>;
}

/** One write operation, as the hook received it. */
export interface Operation {
  readonly runtime: Runtime;
  /** The model, named as the client names it: `"task"`. */
  readonly model: string;
  /** The Prisma operation: `"deleteMany"`. */
  readonly operation: string;
  readonly args: Args;
  readonly query: (args: Args) => Promise<unknown>;
}

/**
 * Thrown when the hook's own read failed validation before the write ran;
 * the hook then runs the write as the caller wrote it (`runUntracked`).
 */
export class Untrackable extends Error {
  override readonly name = "Untrackable";
}

function isValidationError(error: unknown): boolean {
  return error instanceof Error && error.name === "PrismaClientValidationError";
}

/** Stops tracking `model` for the life of the process, and says why once. */
function untrack(op: Operation, reason: string): void {
  if (op.runtime.untracked.has(op.model)) {
    return;
  }
  op.runtime.untracked.add(op.model);
  op.runtime.tracker.logger.warn(
    `Writes to ${op.model} are not tracked: ${reason}. Tracked models need a string id column named "id"`,
    { category: "quickdraw.writes", model: op.model },
  );
}

/**
 * Runs the operation as the caller wrote it, after a query the hook built
 * failed validation (a model without an `id` column, or an interested column
 * it does not have). The hook stops tracking the model only when the
 * caller's own query then works: an error in the caller's arguments is
 * theirs, and reaches them.
 */
export async function runUntracked(op: Operation, reason: string): Promise<unknown> {
  // Its rows have no records, so nobody can look for them.
  const result = await op.runtime.send(
    () => [],
    () => op.query(op.args),
  );
  untrack(op, reason);
  return result;
}

/** The keys of `data` Prisma writes: those whose value is not `undefined`. */
function writtenKeys(data: unknown): string[] {
  return isRecord(data)
    ? Object.entries(data)
        .filter(([, value]) => value !== undefined)
        .map(([key]) => key)
    : [];
}

/** True for a `data` Prisma writes nothing for: an object with no key whose value is set. */
export function writesNothing(data: unknown): boolean {
  return isRecord(data) && writtenKeys(data).length === 0;
}

/** Counts a statement the hook runs past itself (`op.query`), and hands it to the development checks. */
function countOwn(op: Operation, operation: string, args: Args): void {
  op.runtime.tracker.countStatement();
  op.runtime.observe({ model: op.model, operation, args });
}

/**
 * Whether `data` holds a nested write, warning (in development) once per
 * write that the related rows are not tracked. It is found in every
 * environment: such a `data` may set a foreign key the tracker must read.
 */
function warnNested(op: Operation, data: unknown): boolean {
  const nested = findNestedWrites(data);
  for (const { field, operation } of nested) {
    op.runtime.tracker.warn({
      kind: "nested-write",
      subject: `${op.model}.${field}.${operation}`,
      message: `A nested write (${op.model}.${field}: { ${operation} }) is not tracked: the related rows it creates, changes or deletes send no frames and revoke nothing. The ${op.model} row is tracked, and an update of it reads its access and scope columns first, so a foreign key a to-one connect or disconnect sets on it is seen. Write related rows through their own model, or set the foreign key column`,
      meta: { model: op.model, field, operation },
    });
  }
  return nested.length > 0;
}

/** The keys of `data` and `columns`, each once: the fields of a write that holds a nested write. */
function withColumns(data: unknown, columns: readonly string[]): string[] {
  return [...new Set([...keysOf(data), ...columns])];
}

/** The interested columns `data` sets. */
function touchedInterest(op: Operation, data: unknown): string[] {
  const keys = new Set(keysOf(data));
  return op.runtime.interestOf(op.model).filter((column) => keys.has(column));
}

/** `args` with `columns` added to its `select`, or no longer omitted, and the columns that were added. */
function widen(args: Args, columns: readonly string[]): { args: Args; added: string[] } {
  const { select, omit } = args;
  if (isRecord(select)) {
    const added = columns.filter((column) => select[column] !== true);
    const widened = { ...select, ...Object.fromEntries(added.map((column) => [column, true])) };
    return { args: added.length === 0 ? args : { ...args, select: widened }, added };
  }
  if (isRecord(omit)) {
    const added = columns.filter((column) => omit[column] === true);
    const widened = { ...omit, ...Object.fromEntries(added.map((column) => [column, false])) };
    return { args: added.length === 0 ? args : { ...args, omit: widened }, added };
  }
  return { args, added: [] };
}

function strip(result: unknown, added: readonly string[]): unknown {
  const without = (row: unknown): unknown =>
    isRecord(row)
      ? Object.fromEntries(Object.entries(row).filter(([key]) => !added.includes(key)))
      : row;
  return Array.isArray(result) ? result.map(without) : without(result);
}

/**
 * Runs the operation with the `id` and interested columns in its result,
 * and returns the caller's result plus the rows to record. When adding them
 * fails validation (a model without an `id` column), the operation runs as
 * the caller wrote it and its rows are not recorded.
 */
async function runWidened(op: Operation): Promise<{ result: unknown; rows: Row[] }> {
  const { args, added } = widen(op.args, ["id", ...op.runtime.interestOf(op.model)]);
  if (added.length === 0) {
    const result = await op.query(op.args);
    return { result, rows: rowsOf(result) };
  }
  let result: unknown;
  try {
    result = await op.query(args);
  } catch (error) {
    if (!isValidationError(error)) {
      throw error;
    }
    return { result: await runUntracked(op, "selecting its id failed"), rows: [] };
  }
  return { result: strip(result, added), rows: rowsOf(result) };
}

/**
 * Warns once per model and operation that a read made first inside an
 * array-form `$transaction` runs on the root client: an array-form batch
 * has no transaction client to read through, so the read does not see what
 * the batch's earlier statements changed.
 */
function warnBatchRead(op: Operation): void {
  if (!op.runtime.inBatch()) {
    return;
  }
  op.runtime.tracker.warn({
    kind: "batch-read",
    subject: `${op.model}.${op.operation}`,
    message: `${op.operation} on ${op.model} inside an array-form $transaction reads its rows first on the root client, outside the batch, so rows the batch's earlier statements changed may be missed; use an interactive transaction to read inside it`,
    meta: { model: op.model, operation: op.operation },
  });
}

/**
 * Reads `columns` of the rows `where` matches, by id, through the client the
 * operation came from (`Runtime.delegate`): its transaction's, when it is a
 * transaction client's. The read is the tracker's own, not the app's, so the
 * development checks of statements leave it alone.
 */
async function readBefore(
  op: Operation,
  where: unknown,
  columns: readonly string[],
  options: { readonly unique: boolean; readonly take?: unknown },
): Promise<Map<string, Values>> {
  warnBatchRead(op);
  const select = Object.fromEntries(["id", ...columns].map((column) => [column, true]));
  const delegate = op.runtime.delegate(op.model);
  let rows: Row[];
  try {
    if (options.unique) {
      const row = await quietly(() => delegate.findUnique({ where, select }));
      rows = row === null ? [] : [row];
    } else {
      rows = await quietly(() =>
        delegate.findMany({
          where,
          select,
          ...(options.take === undefined ? {} : { take: options.take }),
        }),
      );
    }
  } catch (error) {
    if (isValidationError(error)) {
      throw new Untrackable("reading its id failed", { cause: error });
    }
    throw error;
  }
  const before = new Map<string, Values>();
  for (const row of rows) {
    const id = idOf(row);
    if (id !== undefined) {
      before.set(id, pick(row, columns) ?? {});
    }
  }
  return before;
}

/** The records of `rows`. Those of an update have the old values in `before`, and `data` has the new ones. */
function writesOf(
  op: Operation,
  kind: WriteRecord["op"],
  rows: readonly Row[],
  fields: readonly string[],
  { before, data }: { before?: ReadonlyMap<string, Values> | undefined; data?: unknown } = {},
): WriteRecord[] {
  const given = data === undefined ? undefined : givenBy(data);
  const written = { ...targetOf(op), op: kind, fields, given };
  const writes: WriteRecord[] = [];
  for (const row of rows) {
    const id = idOf(row);
    if (id === undefined) {
      untrack(op, "its rows have no id");
      return [];
    }
    writes.push(recordOf(written, id, row, before?.get(id)));
  }
  return writes;
}

/** The model an operation writes to, the columns of it somebody asked for, and its unique keys. */
function targetOf(op: Operation): Target {
  const { model, runtime } = op;
  return { model, interest: runtime.interestOf(model), keys: runtime.keysOf(model) };
}

function record(op: Operation, writes: readonly WriteRecord[]): void {
  op.runtime.record(writes);
}

async function create(op: Operation): Promise<unknown> {
  warnNested(op, op.args.data);
  return await runCreate(op);
}

/** Runs a create that returns its rows, and records them. */
async function runCreate(op: Operation): Promise<unknown> {
  const { result, rows } = await op.runtime.send(
    () => triedCreates(op),
    () => runWidened(op),
  );
  record(op, writesOf(op, "create", rows, keysOf(op.args.data)));
  return result;
}

/** The records of the rows a create names by id. With `skipDuplicates` they may have been there before. */
function triedCreates(op: Operation): WriteRecord[] {
  const { data, skipDuplicates } = op.args;
  const writes = triedCreate(targetOf(op), data);
  return skipDuplicates === true ? writes.map(mayHaveExisted) : writes;
}

function mayHaveExisted(write: WriteRecord): WriteRecord {
  return { ...write, mayHaveExisted: true };
}

/** The selection of a read that returns what `args` (an upsert's) would: its `select`, `include` and `omit`. */
function selectionOf(args: Args): Args {
  return Object.fromEntries(
    ["select", "include", "omit"]
      .filter((key) => args[key] !== undefined)
      .map((key) => [key, args[key]]),
  );
}

/**
 * An upsert whose `update` sets nothing (see the top of this file): the
 * read that tells whether its row exists takes its place, and answers it
 * when the row is there; only a missing row runs the upsert.
 */
async function upsertWithoutUpdate(op: Operation): Promise<unknown> {
  warnNested(op, op.args.create);
  const { args, added } = widen(op.args, ["id", ...op.runtime.interestOf(op.model)]);
  let found: Row | null;
  try {
    // Through the hook, which counts it as this call's one statement.
    found = await op.runtime
      .delegate(op.model)
      .findUnique({ where: op.args.where, ...selectionOf(args) });
  } catch (error) {
    if (!isValidationError(error)) {
      throw error;
    }
    // The hook counted the read that failed; the upsert runs in its place.
    return runUntracked(op, "reading its id failed");
  }
  if (found !== null) {
    // Prisma writes nothing to a row that exists when `update` sets nothing: no change.
    return strip(found, added);
  }
  countOwn(op, op.operation, op.args);
  const { result, rows } = await op.runtime.send(
    () => triedUpsertOfNew(op),
    () => runWidened(op),
  );
  // Created, unless another transaction created the row in between: then it may have existed.
  record(op, writesOf(op, "create", rows, keysOf(op.args.create)).map(mayHaveExisted));
  return result;
}

/** The record of an upsert whose read found no row. */
function triedUpsertOfNew(op: Operation): WriteRecord[] {
  const { where, create: data } = op.args;
  return triedNew(targetOf(op), where, data);
}

async function upsert(op: Operation): Promise<unknown> {
  if (writesNothing(op.args.update) && !op.runtime.inBatch()) {
    return upsertWithoutUpdate(op);
  }
  warnNested(op, op.args.create);
  const change = changeOf(op, op.args.update);
  // Reading the interested columns first also tells whether the row existed.
  const before = await readTouched(op, change, { unique: true });
  // Nothing read: the row may have existed, and been updated.
  const written = (rows: readonly Row[]): WriteRecord[] =>
    writesOf(op, "create", rows, keysOf([op.args.create, op.args.update])).map(mayHaveExisted);
  const tried = (): WriteRecord[] => {
    const target = targetOf(op);
    if (before === undefined) {
      return written(namesOfRow(target, op.args.where, op.args.update).map((id) => ({ id })));
    }
    return before.size === 0
      ? triedUpsertOfNew(op)
      : triedUpdate(target, op.args.where, change, before, { unique: true });
  };
  const { result, rows } = await op.runtime.send(tried, () => runWidened(op));
  if (before === undefined) {
    record(op, written(rows));
  } else if (before.size > 0) {
    record(op, updatesOf(op, rows, change, before));
  } else {
    record(op, writesOf(op, "create", rows, keysOf(op.args.create)));
  }
  return result;
}

/** What `data` changes, warning of a nested write, which may set a foreign key through a relation. */
function changeOf(op: Operation, data: unknown): Change {
  const nested = warnNested(op, data);
  const touched = nested ? [...op.runtime.interestOf(op.model)] : touchedInterest(op, data);
  return { data, nested, touched, fields: nested ? withColumns(data, touched) : keysOf(data) };
}

/**
 * The rows a change is about to touch, by id, with every interested column:
 * `undefined`, and no statement, when it sets none of them. The record of the
 * write keeps those it sets (`narrowed`). The others say whose row it is when
 * the answer gets lost.
 */
async function readTouched(
  op: Operation,
  { touched }: Change,
  options: { readonly unique: boolean },
): Promise<Map<string, Values> | undefined> {
  return touched.length === 0
    ? undefined
    : await readBefore(op, op.args.where, op.runtime.interestOf(op.model), options);
}

/** The records of the `rows` a change was made to. `before` are the ones a read found first. */
function updatesOf(
  op: Operation,
  rows: readonly Row[],
  { data, touched, fields }: Change,
  before: ReadonlyMap<string, Values> | undefined,
): WriteRecord[] {
  const old = before === undefined ? undefined : narrowed(before, touched);
  return writesOf(op, "update", rows, fields, { before: old, data });
}

async function update(op: Operation): Promise<unknown> {
  if (writesNothing(op.args.data)) {
    // Prisma only reads the row (and answers NOT_FOUND without one): nothing to record.
    return op.query(op.args);
  }
  return await runUpdate(op, changeOf(op, op.args.data), { unique: true });
}

/** Runs an update that returns its rows, and records them with the old values of what it changes. */
async function runUpdate(
  op: Operation,
  change: Change,
  options: { readonly unique: boolean },
): Promise<unknown> {
  const before = await readTouched(op, change, options);
  const { result, rows } = await op.runtime.send(
    () => triedUpdate(targetOf(op), op.args.where, change, before, options),
    () => runWidened(op),
  );
  // Matching no row, an `updateManyAndReturn` returns none, and records nothing.
  record(op, updatesOf(op, rows, change, before));
  return result;
}

/**
 * The links of the row a `delete` names (`readLinks`), and the id they were
 * read by: its `where.id`, or one that is read first. None, and no statement,
 * for a model without links.
 */
async function linksOfDelete(
  op: Operation,
): Promise<{ readonly id?: string | undefined; readonly links?: Links | undefined }> {
  if (op.runtime.linksOf(op.model).length === 0) {
    return {};
  }
  warnBatchRead(op);
  const { where } = op.args;
  const [id] =
    isRecord(where) && typeof where.id === "string"
      ? [where.id]
      : [...(await readBefore(op, where, [], { unique: true })).keys()];
  return { id, links: await readLinks(op.runtime, op.model, id === undefined ? [] : [id]) };
}

async function remove(op: Operation): Promise<unknown> {
  const { id, links } = await linksOfDelete(op);
  const { result, rows } = await op.runtime.send(
    () => withLinks(triedDelete(targetOf(op), op.args.where, id), links),
    () => runWidened(op),
  );
  record(op, withLinks(writesOf(op, "delete", rows, []), links));
  return result;
}

async function updateManyAndReturn(op: Operation): Promise<unknown> {
  if (writesNothing(op.args.data)) {
    // Prisma only reads the rows `where` matches: nothing to record.
    return op.query(op.args);
  }
  return await runUpdate(op, manyChange(op), { unique: false });
}

/** What the `data` of an update of many rows changes: Prisma takes no nested write there. */
function manyChange(op: Operation): Change {
  const { data } = op.args;
  return { data, nested: false, touched: touchedInterest(op, data), fields: keysOf(data) };
}

/** `createMany` inside an array-form transaction: tracked when every row names its id. */
async function createManyInBatch(op: Operation): Promise<unknown> {
  const items = (Array.isArray(op.args.data) ? op.args.data : [op.args.data]).filter(isRecord);
  const result = await op.runtime.send(
    () => triedCreates(op),
    () => op.query(op.args),
  );
  const rows = items.filter((item) => idOf(item) !== undefined);
  if (rows.length === items.length) {
    record(op, writesOf(op, "create", rows, keysOf(op.args.data)));
  } else {
    op.runtime.tracker.warn({
      kind: "batch-create-many",
      subject: op.model,
      message: `createMany on ${op.model} inside an array-form $transaction cannot report the rows it created, so they are not tracked; give each row an id, or use an interactive transaction`,
      meta: { model: op.model },
    });
  }
  return result;
}

/**
 * `updateMany` inside an array-form transaction: its ids are read first,
 * before the batch runs. With a `limit`, every row the read found is
 * recorded, which may be more rows than were updated.
 */
async function updateManyInBatch(op: Operation): Promise<unknown> {
  if (writesNothing(op.args.data)) {
    return op.query(op.args);
  }
  const change = manyChange(op);
  const before = await readBefore(op, op.args.where, op.runtime.interestOf(op.model), {
    unique: false,
  });
  const result = await op.runtime.send(
    () => triedUpdate(targetOf(op), op.args.where, change, before, { unique: false }),
    () => op.query(op.args),
  );
  // Only a count comes back: 0 means it updated nothing, whatever the read found.
  if (isRecord(result) && result.count === 0) {
    return result;
  }
  const rows = [...before.keys()].map((id) => ({ id }));
  record(op, updatesOf(op, rows, change, before));
  return result;
}

/**
 * `createMany` and `updateMany` outside a batch: the `...AndReturn` form,
 * through the client the operation came from (`Runtime.delegate`), so a
 * root client's write inside a transaction's callback stays outside the
 * transaction, which the hook then records like any other call of it.
 */
async function rewrite(
  op: Operation,
  run: (delegate: Delegate, args: Args) => Promise<Row[]>,
): Promise<unknown> {
  let rows: Row[];
  try {
    rows = await run(op.runtime.delegate(op.model), { ...op.args, select: { id: true } });
  } catch (error) {
    if (!isValidationError(error)) {
      throw error;
    }
    op.runtime.tracker.countStatement();
    return runUntracked(op, "selecting its id failed");
  }
  return { count: rows.length };
}

function createMany(op: Operation): Promise<unknown> {
  if (op.runtime.inBatch()) {
    return createManyInBatch(op);
  }
  return rewrite(op, (delegate, args) => delegate.createManyAndReturn(args));
}

function updateMany(op: Operation): Promise<unknown> {
  if (op.runtime.inBatch()) {
    return updateManyInBatch(op);
  }
  if (writesNothing(op.args.data)) {
    // As it is: Prisma writes nothing and answers count 0, which the rewrite would not.
    return op.query(op.args);
  }
  return rewrite(op, (delegate, args) => delegate.updateManyAndReturn(args));
}

async function deleteMany(op: Operation): Promise<unknown> {
  const { where, limit } = op.args;
  const interest = op.runtime.interestOf(op.model);
  const before = await readBefore(op, where, interest, { unique: false, take: limit });
  const ids = [...before.keys()];
  const links = await readLinks(op.runtime, op.model, ids);
  // With a limit, which rows go is up to the database: delete the rows read.
  const args =
    limit === undefined
      ? op.args
      : { ...op.args, where: { AND: [where ?? {}, { id: { in: ids } }] } };
  const rows = ids.map((id) => ({ id, ...before.get(id) }));
  const writes = withLinks(writesOf(op, "delete", rows, []), links);
  const result = await op.runtime.send(
    () => writes,
    () => op.query(args),
  );
  record(op, writes);
  return result;
}

/**
 * The write operations the hook tracks, by Prisma operation name. Every
 * other operation passes through untouched.
 */
export const WRITE_OPERATIONS: Readonly<Record<string, (op: Operation) => Promise<unknown>>> =
  Object.freeze({
    create,
    upsert,
    update,
    delete: remove,
    createMany,
    createManyAndReturn: runCreate,
    updateMany,
    updateManyAndReturn,
    deleteMany,
  });

/**
 * Whether a tracked operation hands its work to another one, which then
 * counts the statement (`createMany` and `updateMany` outside a batch, an
 * `upsert` whose `update` sets nothing outside a batch: its read): the hook
 * counts every other operation itself.
 */
export function delegates(runtime: Runtime, operation: string, args: Args | undefined): boolean {
  if (runtime.inBatch()) {
    return false;
  }
  switch (operation) {
    case "createMany":
      return true;
    case "updateMany":
      return !writesNothing(args?.data);
    case "upsert":
      return writesNothing(args?.update);
    default:
      return false;
  }
}
