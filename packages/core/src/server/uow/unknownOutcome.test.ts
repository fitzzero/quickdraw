import { describe, expect, it } from "vitest";
import { isUnknownOutcome as inPage } from "../../client/call";
import { QuickdrawError } from "../../protocol/errors";
import { isUnknownOutcome, unknownOutcome } from "./unknownOutcome";

describe("isUnknownOutcome", () => {
  it.each([
    ["TIMEOUT", new QuickdrawError("TIMEOUT", "Too late"), true],
    ["what the database's line says", unknownOutcome(new Error("Query read timeout")), true],
    ["CONFLICT", new QuickdrawError("CONFLICT", "Taken"), false],
    ["a plain error", new Error("TIMEOUT"), false],
    [
      "Prisma's own error with that code",
      Object.assign(new Error("P2028"), { code: "TIMEOUT" }),
      false,
    ],
    ["nothing", undefined, false],
  ])("%s", (_what, error, expected) => {
    expect(isUnknownOutcome(error)).toBe(expected);
    // The same word in a page
    expect(inPage(error)).toBe(expected);
  });

  it("keeps what the driver said", () => {
    const cause = new Error("Query read timeout");
    expect(unknownOutcome(cause)).toMatchObject({ code: "TIMEOUT", cause });
  });
});
