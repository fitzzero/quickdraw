// A number as somebody types it, and back (`edits.ts`). The sign for the decimals is the reader's own, "1,5" in German, a
// point always works, and nothing groups the thousands: "1.234,5" is no number, and never a wrong one.
//
// React-free, and TanStack-free.

/** What a person can mean by a number: digits with one sign for the decimals, and the exponent of a very large one. */
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu;

/** Numbers as one reader writes them. */
export interface NumberText {
  /** The number that `text` is, or `NaN`. */
  read(text: string): number;
  /** `value` as a text that `read` takes back, and `""` for what is no number. */
  write(value: unknown): string;
}

/** Numbers as a reader of `locale` writes them. Default: the reader's own, as the browser has it. */
export function numberText(locale?: string): NumberText {
  // The sign that goes with the digits that `String` writes
  const parts = new Intl.NumberFormat(locale, { numberingSystem: "latn" }).formatToParts(1.5);
  const sign = parts.find(({ type }) => type === "decimal")?.value ?? ".";
  return {
    read(text: string): number {
      // Some languages write a real minus, so a number that somebody copies has one
      const plain = text.trim().replace(sign, ".").replace("\u2212", "-");
      const value = NUMBER.test(plain) ? Number(plain) : Number.NaN;
      // 1e999 is no number either, and "-0" is 0
      return Number.isFinite(value) ? value + 0 : Number.NaN;
    },
    write: (value: unknown): string =>
      Number.isFinite(value) ? String(value).replace(".", sign) : "",
  };
}
