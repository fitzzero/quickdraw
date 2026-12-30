// `whyOf`: a sentence for each reason, an app's own words, and an error's
// `data`, which comes over the network and may be anything.

import { describe, expect, it } from "vitest";
import { ERROR_CODES, QuickdrawError, type ErrorCode } from "../protocol/errors";
import { fakeConnection } from "./live/__tests__/fakeSocket";
import { call } from "./call";
import { whyOf } from "./why";

const of = (code: ErrorCode, data?: unknown): QuickdrawError =>
  new QuickdrawError(code, "For the log", data);

/** The error of a call whose line broke once it was sent. */
async function lost(): Promise<unknown> {
  const fake = fakeConnection();
  const answer = call(fake.connection, { service: "taskService", method: "get" });
  const failed = answer.then(
    () => undefined,
    (error: unknown) => error,
  );
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  fake.disconnect();
  return await failed;
}

describe("whyOf", () => {
  it("has a sentence for every code", () => {
    expect(Object.fromEntries(ERROR_CODES.map((code) => [code, whyOf(of(code))]))).toEqual({
      UNAUTHENTICATED: "Sign in to do that.",
      FORBIDDEN: "You don't have permission to do that.",
      NOT_FOUND: "That no longer exists.",
      CONFLICT: "Someone changed this at the same time. Try again.",
      VALIDATION: "Check what you entered and try again.",
      RATE_LIMITED: "Too many requests. Wait a moment and try again.",
      CANCELLED: "Something went wrong. Try again.",
      TIMEOUT:
        "The server took too long. It may be done all the same, so look before you try again.",
      INTERNAL: "Something went wrong. Try again.",
    });
  });

  it("says to look first when the line broke before the answer", async () => {
    const error = await lost();
    expect(whyOf(error)).toBe(
      "The connection dropped before the server answered. Look whether it's done before you try again.",
    );
    expect(whyOf(error, { LOST: "Gone.", INTERNAL: "Broken." })).toBe("Gone.");
  });

  it.each([
    ["an error that isn't quickdraw's", new Error("secret")],
    ["a text", "secret"],
    ["nothing", undefined],
    ["a code that is none", new QuickdrawError("toString" as ErrorCode, "secret")],
  ])("takes %s for INTERNAL", (_name, error) => {
    expect(whyOf(error)).toBe("Something went wrong. Try again.");
    expect(whyOf(error, { INTERNAL: "Broken." })).toBe("Broken.");
  });

  it("takes an app's own words, and its sentence for the rest", () => {
    const words = { CONFLICT: "Somebody else was quicker.", FORBIDDEN: undefined };
    expect(whyOf(of("CONFLICT"), words)).toBe("Somebody else was quicker.");
    expect(whyOf(of("FORBIDDEN"), words)).toBe("You don't have permission to do that.");
  });

  it("says the first message of a VALIDATION's issues, before an app's words", () => {
    const issues = [
      { path: ["name"], message: "Give it a name" },
      { path: [], message: "Too long" },
    ];
    expect(whyOf(of("VALIDATION", { issues }))).toBe("Give it a name");
    expect(whyOf(of("VALIDATION", { issues }), { VALIDATION: "Look again." })).toBe(
      "Give it a name",
    );
    // Only a VALIDATION's: another code's data is the app's own.
    expect(whyOf(of("CONFLICT", { issues }))).toBe(
      "Someone changed this at the same time. Try again.",
    );
  });

  it.each([
    null,
    "issues",
    [],
    {},
    { issues: "Give it a name" },
    { issues: {} },
    { issues: [] },
    { issues: [null, "text", { message: 4 }, { message: "" }] },
  ])("takes no nonsense from data: %j", (data) => {
    expect(whyOf(of("VALIDATION", data))).toBe("Check what you entered and try again.");
    expect(whyOf(of("VALIDATION", data), { VALIDATION: "Look again." })).toBe("Look again.");
  });
});
