// Merging a unit of work's writes per row (RFC 0003 section 5.3, step 1).
// A handler that updates one row ten times flushes one record, so a sink
// reads that row once and a subscriber receives one frame.
//
// Per row, in the order the writes happened:
//
// - A row the unit created and then deleted is dropped: it never existed
//   outside the unit, so no sink, change log or topic hears of it. Its create
//   must be certain: an `upsert` that read nothing (`mayHaveExisted`) may
//   have updated a row that existed, whose delete is kept, with the values
//   the writes carry.
// - Otherwise `delete` beats `create` beats `update`, read as "the row's
//   final state": a row whose last write deleted it is a `delete`; a row
//   that was created, or deleted and created again, is a `create`, which
//   sinks send whole; anything else is an `update`.
// - `fields` are unioned.
// - `before` keeps the earliest value of each column: the row as subscribers
//   last saw it, since nothing was emitted during the unit. A row the unit
//   created has none.
// - `after` keeps the latest value of each column written since the row was
//   last deleted; a deleted row has none.
// - A row whose merged write is a `delete` carries the junction `links` its
//   delete records read, per junction, concatenated; none unless every one
//   of them read that junction's.
//
// What a change has given its row stays beside its record (`remember`), for
// whoever has to find out whether it's stored (`lostRows.ts`). It's no part of
// the record: apps compare whole records in their tests.

import { rowKey } from "./keys";
import { ANY_FIELD, type WriteRecord } from "./types";

// Whoever reads merged records tells their rows apart by it, from here within its import budget.
export { rowKey } from "./keys";

type Values = Readonly<Record<string, unknown>>;

/** What a change has given its row, as far as a look can compare it. */
export interface Given {
  /** The new values that are plain and short, by their column. */
  readonly values: Values;
  /** The columns that only count up or down: `{ increment: 1 }`. */
  readonly counted: readonly string[];
}

const NOTHING_GIVEN: Given = Object.freeze({ values: Object.freeze({}), counted: [] });

const givenTo = new WeakMap<WriteRecord, Given>();

/** Keeps what a change has given its row, and gives `record` back. */
export function remember(record: WriteRecord, given: Given): WriteRecord {
  givenTo.set(record, given);
  return record;
}

/** What a change has given its row: {@link remember}. Nothing for any other write, such as a touch. */
export function valuesOf(record: WriteRecord): Given {
  return givenTo.get(record) ?? NOTHING_GIVEN;
}

/** What several changes of a row have given it in the end: a field that was set again has nothing of before. */
function lastGiven(history: readonly WriteRecord[]): Given {
  const values = new Map<string, unknown>();
  const counted = new Set<string>();
  for (const record of history) {
    const given = valuesOf(record);
    // After a touch, any column may hold anything.
    if (record.fields.includes(ANY_FIELD)) {
      values.clear();
      counted.clear();
    }
    for (const field of record.fields) {
      values.delete(field);
      counted.delete(field);
    }
    for (const [column, value] of Object.entries(given.values)) {
      values.set(column, value);
    }
    for (const column of given.counted) {
      counted.add(column);
    }
  }
  return { values: Object.fromEntries(values), counted: [...counted] };
}

/** One row's writes, oldest first. */
type History = readonly [WriteRecord, ...WriteRecord[]];

function mergeFields(history: History): readonly string[] {
  const fields = new Set<string>();
  for (const record of history) {
    for (const field of record.fields) {
      fields.add(field);
    }
  }
  return fields.has(ANY_FIELD) ? [ANY_FIELD] : [...fields];
}

/** Merges value maps; with `keepFirst`, the first value of a key wins, otherwise the last. */
function mergeValues(
  maps: readonly (Values | undefined)[],
  keepFirst: boolean,
): Values | undefined {
  let merged: Record<string, unknown> | undefined;
  for (const values of maps) {
    if (values === undefined) {
      continue;
    }
    merged ??= {};
    for (const [key, value] of Object.entries(values)) {
      if (!keepFirst || !Object.hasOwn(merged, key)) {
        merged[key] = value;
      }
    }
  }
  return merged;
}

function finalOp(history: History): WriteRecord["op"] {
  if (history[history.length - 1]?.op === "delete") {
    return "delete";
  }
  return history.some((record) => record.op === "create") ? "create" : "update";
}

/** The writes since the row was last deleted: what its `after` values describe. */
function sinceLastDelete(history: readonly WriteRecord[]): readonly WriteRecord[] {
  let start = 0;
  history.forEach((record, index) => {
    if (record.op === "delete") {
      start = index + 1;
    }
  });
  return history.slice(start);
}

/** True when the row's first write certainly created it: not an upsert that read nothing. */
function created(first: WriteRecord): boolean {
  return first.op === "create" && first.mayHaveExisted !== true;
}

/** True for a merged record of a row that is new for sure: nobody had anything of it before. */
export function isNew(write: WriteRecord): boolean {
  return created(write) && write.before === undefined;
}

/** The `links` of a row merged into a delete: every delete record's, per junction each read. */
function mergeLinks(history: History): WriteRecord["links"] {
  const deletes = history.filter((record) => record.op === "delete");
  const [first] = deletes;
  if (first?.links === undefined || deletes.some((record) => record.links === undefined)) {
    return undefined;
  }
  const junctions = Object.keys(first.links).filter((junction) =>
    deletes.every((record) => record.links !== undefined && Object.hasOwn(record.links, junction)),
  );
  return Object.fromEntries(
    junctions.map((junction) => [
      junction,
      deletes.flatMap((record) => record.links?.[junction] ?? []),
    ]),
  );
}

/** The row's one merged record, or `undefined` for a row the unit created and deleted again. */
function mergeRow(history: History): WriteRecord | undefined {
  const [first] = history;
  if (created(first) && history[history.length - 1]?.op === "delete") {
    return undefined;
  }
  if (history.length === 1) {
    return first;
  }
  const op = finalOp(history);
  const before = created(first)
    ? undefined
    : mergeValues(
        history.map((record) => record.before),
        true,
      );
  const after =
    op === "delete"
      ? undefined
      : mergeValues(
          sinceLastDelete(history).map((record) => record.after),
          false,
        );
  const links = op === "delete" ? mergeLinks(history) : undefined;
  return {
    model: first.model,
    id: first.id,
    op,
    fields: mergeFields(history),
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { after }),
    ...(links === undefined ? {} : { links }),
  };
}

/**
 * Merges a unit of work's writes into one record per row, in the order each
 * row was first written; a row the unit created and deleted again has none.
 * See the rules at the top of this file.
 */
export function mergeRecords(records: readonly WriteRecord[]): WriteRecord[] {
  const rows = new Map<string, [WriteRecord, ...WriteRecord[]]>();
  for (const record of records) {
    const key = rowKey(record);
    const history = rows.get(key);
    if (history === undefined) {
      rows.set(key, [record]);
    } else {
      history.push(record);
    }
  }
  return [...rows.values()].flatMap((history) => mergeRow(history) ?? []);
}

/**
 * The records merged for whoever asks what they have taken from somebody
 * (`lostWrites.ts`). A create says there whether its row was there before. When
 * the same unit has deleted it first, it has a `before`, though it's empty if
 * nobody has read a value. When an upsert may have found it, it goes on saying
 * `mayHaveExisted`. A flush has no use for either: its sinks send a created row
 * whole. Each has what all of its row's changes together have given it.
 */
export function mergeInDoubt(records: readonly WriteRecord[]): WriteRecord[] {
  const histories = new Map<string, WriteRecord[]>();
  for (const record of records) {
    const key = rowKey(record);
    const history = histories.get(key) ?? [];
    history.push(record);
    histories.set(key, history);
  }
  const marked = (record: WriteRecord, history: readonly WriteRecord[]): WriteRecord => {
    if (record.op !== "create" || created(history[0] ?? record)) {
      return record;
    }
    return history.some(({ op }) => op === "delete")
      ? { ...record, before: record.before ?? {} }
      : { ...record, mayHaveExisted: true };
  };
  return mergeRecords(records).map((record) => {
    const history = histories.get(rowKey(record)) ?? [record];
    const merged = marked(record, history);
    return merged === history[0] ? merged : remember(merged, lastGiven(sinceLastDelete(history)));
  });
}
