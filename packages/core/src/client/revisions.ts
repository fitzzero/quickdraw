// The last revisions of the rows that a page has seen: an optimistic layer ends by them (`optimistic.ts`), and a live
// store remembers them before it has any (`live/overlaySlot.ts`).

import type { Revision } from "../protocol/envelope";

/** The last revision of a row, by `rowKey`, the least recently seen first. */
export type Revisions = Map<string, Revision>;

/** The most rows without a layer whose last revision is remembered. */
const MAX_REVISIONS = 1000;

export function rowKey(service: string, id: string): string {
  return `${service}\u0000${id}`;
}

/** Remembers `rev` as the last one of `key`, and forgets the row that was seen least recently past 1,000. */
export function rememberRevision(revisions: Revisions, key: string, rev: Revision): void {
  const known = revisions.get(key);
  revisions.delete(key);
  revisions.set(key, known === undefined ? rev : Math.max(known, rev));
  for (const old of revisions.keys()) {
    if (revisions.size <= MAX_REVISIONS) {
      break;
    }
    revisions.delete(old);
  }
}
