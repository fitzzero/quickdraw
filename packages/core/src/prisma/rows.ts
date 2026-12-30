// What the tracking hook knows of a row, and the record it makes of a write
// to it: for writes the database answered (`operations.ts`), and for those
// whose answer got lost (`tried.ts`).

import { remember, type Given } from "../server/uow/records";
import type { WriteRecord } from "../server/uow/types";

/** A row a Prisma operation returned. */
export type Row = Readonly<Record<string, unknown>>;

/** Some columns of a row, with their values. */
export type Values = Readonly<Record<string, unknown>>;

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The columns that the `data` of a write names, of one row or of several. */
export function keysOf(data: unknown): string[] {
  if (Array.isArray(data)) {
    return [...new Set(data.flatMap((item) => keysOf(item)))];
  }
  return isRecord(data) ? Object.keys(data) : [];
}

/** The rows in what an operation returned, or in the `data` it was given: one, or several. */
export function rowsOf(result: unknown): Row[] {
  if (Array.isArray(result)) {
    return result.filter(isRecord);
  }
  return isRecord(result) ? [result] : [];
}

/** A row's id as the tracker keys it: a string, or a number or bigint as a string. */
export function idOf(row: Row): string | undefined {
  const { id } = row;
  if (typeof id === "string") {
    return id;
  }
  return typeof id === "number" || typeof id === "bigint" ? String(id) : undefined;
}

/** Those of `columns` that `row` has, or `undefined` when it has none. */
export function pick(row: Row, columns: readonly string[]): Values | undefined {
  const present = columns.filter((column) => Object.hasOwn(row, column));
  return present.length === 0
    ? undefined
    : Object.fromEntries(present.map((column) => [column, row[column]]));
}

/** What the records of one write have in common. `interest` are the model's interested columns. */
export interface Written {
  readonly model: string;
  readonly op: WriteRecord["op"];
  readonly fields: readonly string[];
  readonly interest: readonly string[];
  /** What an update gives each of its rows, kept beside the record: its COMMIT may still get lost. */
  readonly given?: Given | undefined;
}

/** The record of a write to the row `id`: `row` as it is now, or as it was for a delete, and its `old` values. */
export function recordOf(
  { model, op, fields, interest, given }: Written,
  id: string,
  row: Row,
  old?: Values,
): WriteRecord {
  const values = pick(row, interest);
  const before = op === "delete" ? values : old;
  const after = op === "delete" ? undefined : values;
  const record: WriteRecord = {
    model,
    id,
    op,
    fields,
    ...(before === undefined || Object.keys(before).length === 0 ? {} : { before }),
    ...(after === undefined ? {} : { after }),
  };
  return given === undefined ? record : remember(record, given);
}
