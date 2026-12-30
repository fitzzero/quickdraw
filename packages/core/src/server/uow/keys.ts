// A row that nobody knows the id of. A delete may name its row by another
// unique key: `delete({ where: { chatId_userId: { chatId, userId } } })`. The
// answer says which row that was. When it gets lost, the key is all there is.
//
// The same goes for an update or an upsert that has read nothing first.
//
// So such a write's record has a name in place of the row's id: `?`, and the
// key as JSON. No row has that id. Two of them in one transaction stay two,
// and whoever looks for the row finds the key in it (`lostRows.ts`).
//
// A row that is there says its id once it's found, and is told by that. Once the
// row is known to be gone, the key has done its work. What is in there
// is nobody's business: an email, or the token of an invitation. So everybody
// else gets the name without the values (`withoutKeys`). Even then it's no id:
// no row is read by it, and no page ever sees it (`hasId`).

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

/** False for a row that nobody knows the id of: `write.id` is a name then, made of another key. */
export function hasId({ id }: Pick<WriteRecord, "id">): boolean {
  return keyInName(id) === undefined;
}

/**
 * `writes` as everybody else gets them. In a name that is made of a key each
 * value makes way for a number, which only tells such rows apart: `?{"email":1}`.
 */
export function withoutKeys(writes: readonly WriteRecord[]): WriteRecord[] {
  const numbers = new Map<string, number>();
  return writes.map((write) => {
    const key = keyInName(write.id);
    if (key === undefined) {
      return write;
    }
    const row = rowKey(write);
    const number = numbers.get(row) ?? numbers.size + 1;
    numbers.set(row, number);
    const columns = Object.fromEntries(Object.keys(key).map((column) => [column, number]));
    return { ...write, id: `${MARK}${JSON.stringify(columns)}` };
  });
}
