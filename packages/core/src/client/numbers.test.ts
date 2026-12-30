// A number as somebody types it (`numbers.ts`): a text is the number that they mean, or none at all, and never another one.

import { describe, expect, it } from "vitest";
import { numberText } from "./numbers";

const english = numberText("en");
const german = numberText("de");

describe("a text that is a number", () => {
  it.each([
    ["2", 2],
    [" 2 ", 2],
    ["-3", -3],
    ["+3", 3],
    // A real minus, as Swedish writes it and as one copies it from a page
    ["\u22123", -3],
    ["1.5", 1.5],
    [".5", 0.5],
    ["5.", 5],
    ["007", 7],
    ["1e3", 1000],
    ["1E-3", 0.001],
  ])("%j is %d for everybody", (text, value) => {
    expect([english.read(text), german.read(text)]).toEqual([value, value]);
  });

  it("has the reader's own sign for the decimals", () => {
    expect(german.read("1,5")).toBe(1.5);
    expect(german.read("-0,25")).toBe(-0.25);
    expect(german.read("1,5e3")).toBe(1500);
    expect(english.read("1,5")).toBeNaN();
  });

  it.each([
    "",
    " ",
    "x",
    "5x",
    "1 000",
    "1.234,5",
    "1,234.5",
    "1.2.3",
    "1,2,3",
    ".",
    ",",
    "-",
    "--1",
    "e3",
    // What a computer takes for a number, and nobody means
    "0x10",
    "0b1",
    "Infinity",
    "-Infinity",
    "NaN",
    "1e999",
    "1_000",
    "null",
  ])("%j is none", (text) => {
    expect([english.read(text), german.read(text)]).toEqual([Number.NaN, Number.NaN]);
  });

  it("is never the zero below zero, which no field could show", () => {
    expect(Object.is(english.read("-0"), 0)).toBe(true);
  });
});

describe("a number that is a text", () => {
  it("has the reader's own sign, and nothing groups its thousands", () => {
    expect([1234.5, -1.5, 0, 0.25].map(german.write)).toEqual(["1234,5", "-1,5", "0", "0,25"]);
    expect([1234.5, -1.5, 0, 0.25].map(english.write)).toEqual(["1234.5", "-1.5", "0", "0.25"]);
  });

  it("is empty for what is none", () => {
    const none = [Number.NaN, Infinity, null, undefined, "5", {}, true];
    expect(none.map(english.write)).toEqual(none.map(() => ""));
  });

  it.each(["en", "de", "fr", "sv", "ar", "fa", "hi", "de-CH", "pt-BR", undefined])(
    "is the same number again for a reader of %s",
    (locale) => {
      const { read, write } = numberText(locale);
      for (const value of [0, 7, -7, 1.5, -0.001, 123_456_789.25, 1e21, 5e-7, 0.1 + 0.2]) {
        expect(read(write(value))).toBe(value);
      }
    },
  );
});
