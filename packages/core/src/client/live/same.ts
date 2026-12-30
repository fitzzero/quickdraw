// Whether two things shown are the same (RFC 0003 section 11.5), so a
// holding (`holding.ts`) that finds nothing new keeps its snapshot, and calls
// no listener for it. An overlay makes a new row each time it is laid over
// one, and a list comes anew with each change beside it, so rows and lists
// are compared by what they hold.
//
// React-free, and TanStack-free.

import { isRecord } from "../../protocol/guards";

/** The same row: that very object, or one with the same values, as an overlay makes it anew. */
export function sameRow(one: unknown, other: unknown): boolean {
  if (Object.is(one, other)) {
    return true;
  }
  // An error is itself only: what tells it from another is no field of it.
  if (!isRecord(one) || !isRecord(other) || one instanceof Error || other instanceof Error) {
    return false;
  }
  const fields = Object.keys(one);
  return (
    fields.length === Object.keys(other).length &&
    fields.every((field) => Object.hasOwn(other, field) && Object.is(one[field], other[field]))
  );
}

/** The same field of a snapshot: a list of the same rows in order, a set of the same ids, a map of the same rows by id, or the same row or value. */
function sameField(one: unknown, other: unknown): boolean {
  if (Array.isArray(one) && Array.isArray(other)) {
    return one.length === other.length && one.every((row, at) => sameRow(row, other[at]));
  }
  if (one instanceof Set && other instanceof Set) {
    return one.size === other.size && [...one].every((id) => other.has(id));
  }
  // A Map has no fields: `sameRow` would take any two for the same.
  if (one instanceof Map && other instanceof Map) {
    return (
      one.size === other.size &&
      [...one].every(([id, row]) => other.has(id) && sameRow(row, other.get(id)))
    );
  }
  return sameRow(one, other);
}

/** `next`, frozen, or `last` when `next` shows the same. */
export function unlessSame<Snapshot extends object>(
  last: Snapshot | undefined,
  next: Snapshot,
): Snapshot {
  const before = last as Readonly<Record<string, unknown>> | undefined;
  const same =
    before !== undefined &&
    Object.entries(next).every(
      // `byId` is the items again, by id.
      ([field, value]) => field === "byId" || sameField(value, before[field]),
    );
  return same ? (last as Snapshot) : Object.freeze(next);
}
