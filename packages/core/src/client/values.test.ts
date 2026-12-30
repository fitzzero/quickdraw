// Whether two values of a field are the same, and copies of them (`values.ts`). Where it isn't sure, two are not the same:
// `editsOf` sends nothing for the same value once more.

import { describe, expect, it } from "vitest";
import { copyOfValue, isSameValue } from "./values";

const bytes = (...all: number[]): ArrayBuffer => new Uint8Array(all).buffer;
/** Something that keeps to itself what it is, as `Temporal`'s days do. */
class Day {
  readonly #day: number;
  constructor(day: number) {
    this.#day = day;
  }
  toJSON(): number {
    return this.#day;
  }
}

describe("two values", () => {
  it.each<[string, unknown, unknown]>([
    ["texts", "a", "a"],
    ["numbers that are none", Number.NaN, Number.NaN],
    ["dates", new Date(1000), new Date(1000)],
    ["dates that are none", new Date("x"), new Date("y")],
    ["lists", ["a", ["b"]], ["a", ["b"]]],
    ["empty ones", [{}], [{}]],
    ["objects, in whatever order", { a: 1, b: { c: null } }, { b: { c: null }, a: 1 }],
    [
      "spans of days",
      { from: new Date(1), to: new Date(2) },
      { from: new Date(1), to: new Date(2) },
    ],
  ])("are the same: %s", (_, one, other) => {
    expect(isSameValue(one, other)).toBe(true);
  });

  it.each<[string, unknown, unknown]>([
    ["a text and a number", "1", 1],
    ["nothing and an empty text", null, ""],
    ["nothing and no value", null, undefined],
    ["dates", new Date(1000), new Date(2000)],
    ["a date and an empty object", new Date(1000), {}],
    ["lists of another length", ["a"], ["a", "b"]],
    ["a list and an object", [], {}],
    ["objects with another field", { a: undefined }, { b: undefined }],
    ["objects with one field more", { a: 1 }, { a: 1, b: 1 }],
    ["objects with another value deep inside", { a: { b: [1] } }, { a: { b: [2] } }],
    ["spans of days", { from: new Date(1) }, { from: new Date(2) }],
    ["bytes", bytes(1), bytes(2)],
    ["bytes that nobody has looked at", bytes(1), bytes(1)],
    ["files", new Blob(["a"]), new Blob(["b"])],
    ["addresses", new URL("https://a.example"), new URL("https://b.example")],
    ["maps", new Map([["a", 1]]), new Map([["b", 2]])],
    ["days that keep it to themselves", new Day(1), new Day(2)],
  ])("are not the same: %s", (_, one, other) => {
    expect([isSameValue(one, other), isSameValue(other, one)]).toEqual([false, false]);
  });

  it("are the same when it's the very same one", () => {
    for (const value of [bytes(1), new Blob(["a"]), new URL("https://a.example"), new Day(1)]) {
      expect(isSameValue(value, value)).toBe(true);
    }
  });
});

describe("a copy", () => {
  it("is another one, all the way down, and says the same", () => {
    const span = { from: new Date(1), days: [new Date(2)], says: { text: "a" } };
    const copy = copyOfValue(span) as typeof span;
    expect(copy).toEqual(span);
    span.from.setTime(9);
    span.days[0]?.setTime(9);
    span.says.text = "b";
    expect(copy).toEqual({ from: new Date(1), days: [new Date(2)], says: { text: "a" } });
  });

  it("is the very same one where nobody can copy it for sure", () => {
    for (const value of ["a", 1, null, undefined, bytes(1), new Blob(["a"]), new Day(1)]) {
      expect(copyOfValue(value)).toBe(value);
    }
  });
});
