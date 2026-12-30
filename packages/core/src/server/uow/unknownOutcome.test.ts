import { describe, expect, it } from "vitest";
import { isUnknownOutcome as inPage } from "../../client/call";
import { QuickdrawError } from "../../protocol/errors";
import { isUnknownOutcome, markLost, unknownOutcome } from "./unknownOutcome";

/** The error of a write that got no answer, as the tracked client marks it. */
const lost = <E>(error: E): E => {
  markLost(error);
  return error;
};

describe("isUnknownOutcome", () => {
  it.each([
    ["a write's own error", lost(new Error("Connection terminated"))],
    ["what the database's line says of a write", lost(unknownOutcome(new Error("timeout")))],
    ["an app's error around it", new Error("Not sent", { cause: lost(new Error("gone")) })],
    [
      "one around that one",
      new Error("Sorry", { cause: new Error("Not sent", { cause: lost(new Error("gone")) }) }),
    ],
  ])("is true for %s", (_what, error) => {
    expect(isUnknownOutcome(error)).toBe(true);
  });

  const round = new Error("round");
  round.cause = new Error("and round", { cause: round });

  it.each([
    ["a read without an answer", unknownOutcome(new Error("Query read timeout"))],
    ["a call that ran too long", new QuickdrawError("TIMEOUT", "Too late")],
    ["CONFLICT", new QuickdrawError("CONFLICT", "Taken")],
    ["a plain error", new Error("TIMEOUT")],
    ["one that is its own cause", round],
    ["nothing", undefined],
    ["a word", lost("gone")],
  ])("is false for %s", (_what, error) => {
    expect(isUnknownOutcome(error)).toBe(false);
  });

  it("isn't the page's word, which has to look after each TIMEOUT", () => {
    expect(inPage(new QuickdrawError("TIMEOUT", "Too late"))).toBe(true);
  });

  it("keeps what the driver said", () => {
    const cause = new Error("Query read timeout");
    expect(unknownOutcome(cause)).toMatchObject({ code: "TIMEOUT", cause });
  });
});
