// A row that nobody knows the id of. A delete may name its row by another
// unique key: `delete({ where: { chatId_userId: { chatId, userId } } })`. The
// answer says which row that was. When it gets lost, the key is all there is.
//
// So such a write's record has a name in place of the row's id: `?`, and the
// key as JSON. No row has that id. Two of them in one transaction stay two,
// and whoever looks for the row finds the key in it (`lostRows.ts`).

import { modelKey } from "../storage";
import type { WriteRecord } from "./types";

type Values = Readonly<Record<string, unknown>>;

const MARK = "?";

/** One row of one table, for a set or a map: its model, however it's spelled, and its id. */
export function rowKey({ model, id }: Pick<WriteRecord, "model" | "id">): string {
  return `${modelKey(model)}\u0000${id}`;
}

/** The name of the row `key` finds: its columns with their values. `undefined` for a value that JSON can't hold. */
export function nameOfKey(key: Values): string | undefined {
  const values = Object.values(key);
  // A bigint has no JSON, and a number too big for one would find another row
  return values.length === 0 || values.some((value) => typeof value === "bigint")
    ? undefined
    : `${MARK}${JSON.stringify(key)}`;
}

/** The key in a name that {@link nameOfKey} made, or `undefined` for a row's own id. */
export function keyInName(id: string): Values | undefined {
  if (!id.startsWith(`${MARK}{`)) {
    return undefined;
  }
  try {
    return JSON.parse(id.slice(MARK.length)) as Values;
  } catch {
    return undefined;
  }
}
