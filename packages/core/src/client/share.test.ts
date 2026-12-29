// Structural sharing (RFC 0003 section 11.5): what equals the last answer is
// the last answer's, as TanStack Query's own `replaceEqualDeep` has it.

import { replaceEqualDeep } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { shareAnswer, shareEqual } from "./share";
import { readAtOf, rememberReadAt, rememberVersion, versionOf } from "./versions";

/** Which of `next`'s parts, by path, are `last`'s own. */
function kept(last: unknown, next: unknown, path = "$"): string[] {
  const own = typeof next === "object" && next !== null;
  const same = own && Object.is(last, next) ? [path] : [];
  return [
    ...same,
    ...(own && typeof last === "object" && last !== null
      ? Object.entries(next).flatMap(([field, value]) =>
          kept((last as Record<string, unknown>)[field], value, `${path}.${field}`),
        )
      : []),
  ];
}

describe("shareEqual", () => {
  const rows = [
    { id: "a", tags: ["x"], by: { name: "Ada" } },
    { id: "b", tags: [], by: null },
  ];

  it.each<[string, unknown, unknown]>([
    ["equal lists of rows", rows, structuredClone(rows)],
    ["a changed row", rows, [structuredClone(rows[0]), { ...structuredClone(rows[1]), id: "c" }]],
    ["a new row", rows, [...structuredClone(rows), { id: "c" }]],
    ["a row less", rows, [structuredClone(rows[0])]],
    ["rows in another order", rows, structuredClone(rows).reverse()],
    ["a field less", { a: 1, b: { c: 2 } }, { b: { c: 2 } }],
    ["a field more", { b: { c: 2 } }, { a: undefined, b: { c: 2 } }],
    ["a field for another", { a: undefined }, { b: undefined }],
    ["a list for an object", { 0: "a" }, ["a"]],
    ["dates, which are nobody's rows", { at: new Date(0) }, { at: new Date(0) }],
    ["values", 1, 1],
    ["nothing before", undefined, { a: [1] }],
    ["null for an object", { a: { b: 1 } }, { a: null }],
  ])("keeps of %s what TanStack does", (_name, last, next) => {
    const theirs: unknown = replaceEqualDeep(last, next);
    const ours = shareEqual(last, next);
    expect(ours).toEqual(next);
    expect(kept(last, ours)).toEqual(kept(last, theirs));
    expect(Object.is(ours, last)).toBe(Object.is(theirs, last));
  });
});

describe("shareAnswer", () => {
  it("gives the answer it keeps the version and the time of the new one", () => {
    const held = { count: 1 };
    rememberVersion(held, "v1");
    rememberReadAt(held, 1);
    const received = { count: 1 };
    rememberVersion(received, "v2");
    rememberReadAt(received, 2);
    expect(shareAnswer(held, received)).toBe(held);
    expect([versionOf(held), readAtOf(held)]).toEqual(["v2", 2]);
  });
});
