// Structural sharing (RFC 0003 section 11.5), as TanStack Query does it for
// the query hooks (`replaceEqualDeep`): an answer that equals the last one is
// the last one's object, and a part of it that does is that part's. So
// whoever holds a query (`live/queries.ts`) hears of nothing when an answer
// brings nothing new, and draws only the rows that changed when it does.
// `share.test.ts` holds the two together.
//
// React-free, and TanStack-free.

import { isPlainObject } from "./keys";
import { carryVersion } from "./versions";

/**
 * `next`, with every part of it that equals `last`'s at the same place being
 * `last`'s own; `last` itself when they are equal. Lists and plain objects are
 * compared by what they hold, and anything else by itself.
 */
export function shareEqual(last: unknown, next: unknown): unknown {
  if (Object.is(last, next)) {
    return last;
  }
  const areLists = Array.isArray(last) && Array.isArray(next);
  if (!areLists && !(isPlainObject(last) && isPlainObject(next))) {
    return next;
  }
  const before = last as Readonly<Record<string, unknown>>;
  let kept = 0;
  const parts = Object.entries(next).map(([field, value]): [string, unknown] => {
    const had = Object.hasOwn(before, field);
    const shared = had ? shareEqual(before[field], value) : value;
    kept += had && Object.is(shared, before[field]) ? 1 : 0;
    return [field, shared];
  });
  if (kept === parts.length && kept === Object.keys(before).length) {
    return last;
  }
  return areLists ? parts.map(([, value]) => value) : Object.fromEntries(parts);
}

/** The answer `received` after `held`: what equals `held`'s is kept, under the version `received` came with. */
export function shareAnswer(held: unknown, received: unknown): unknown {
  const data = shareEqual(held, received);
  carryVersion(received, data);
  return data;
}
