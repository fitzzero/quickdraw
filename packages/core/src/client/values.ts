// The values that somebody sets in a field (`editsOf`; RFC 0003 section 11.4): whether two are the same, and a copy of one. A
// field may hold more than JSON does: a date, and bytes or a file in an app with `binary: true`.
//
// - Two are the same only when that's sure: an input that takes two for the same drops the second one. A holding asks it the
//   other way round (`live/same.ts`), because it tells nobody when it has nothing new.
// - An app may go on changing what it hands over, a date too.
//
// React-free, and TanStack-free.

import { isPlainObject } from "./keys";

/** Whether two values are surely the same: dates of the same time, and lists or plain objects of the same values. */
export function isSameValue(one: unknown, other: unknown): boolean {
  if (Object.is(one, other)) {
    return true;
  }
  if (one instanceof Date && other instanceof Date) {
    return Object.is(one.getTime(), other.getTime());
  }
  if (Array.isArray(one) && Array.isArray(other)) {
    return one.length === other.length && one.every((value, at) => isSameValue(value, other[at]));
  }
  // Nothing about bytes or a file says what is in them, so each is itself only
  if (!isPlainObject(one) || !isPlainObject(other)) {
    return false;
  }
  const fields = Object.keys(one);
  return (
    fields.length === Object.keys(other).length &&
    fields.every((field) => Object.hasOwn(other, field) && isSameValue(one[field], other[field]))
  );
}

/** A copy of a list, a plain object or a date, with all that is in it. Anything else is taken as it is. */
export function copyOfValue(value: unknown): unknown {
  if (value instanceof Date) {
    return new Date(value);
  }
  if (Array.isArray(value)) {
    return value.map(copyOfValue);
  }
  return isPlainObject(value)
    ? Object.fromEntries(Object.entries(value).map(([field, its]) => [field, copyOfValue(its)]))
    : value;
}
