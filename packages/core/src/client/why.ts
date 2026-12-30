// `whyOf(error)` (RFC 0003 section 11.2): why something went wrong, as a
// sentence for a person. The code of a call's error picks it, and an app may
// have words of its own for each. Where nobody knows whether a write was
// made (`isUnknownOutcome`, `call.ts`), it says to look first: "Try again"
// would make two of it.
//
// React-free, and TanStack-free.

import { isErrorCode, QuickdrawError, type ErrorCode } from "../protocol/errors";
import { isRecord } from "../protocol/guards";
import { isUnknownOutcome } from "./call";

/** Why something went wrong: a call's code, or `"LOST"` when the line broke before the answer. */
export type Reason = ErrorCode | "LOST";

const GENERIC = "Something went wrong. Try again.";

const SENTENCES: Readonly<Record<Reason, string>> = Object.freeze({
  UNAUTHENTICATED: "Sign in to do that.",
  FORBIDDEN: "You don't have permission to do that.",
  NOT_FOUND: "That no longer exists.",
  CONFLICT: "Someone changed this at the same time. Try again.",
  VALIDATION: "Check what you entered and try again.",
  RATE_LIMITED: "Too many requests. Wait a moment and try again.",
  TIMEOUT: "The server took too long. It may be done all the same, so look before you try again.",
  LOST: "The connection dropped before the server answered. Look whether it's done before you try again.",
  INTERNAL: GENERIC,
  CANCELLED: GENERIC,
});

function reasonOf(error: unknown): Reason {
  // A cast can build an error with a code that is none.
  if (!(error instanceof QuickdrawError) || !isErrorCode(error.code)) {
    return "INTERNAL";
  }
  return error.code === "INTERNAL" && isUnknownOutcome(error) ? "LOST" : error.code;
}

/** The first message of a `VALIDATION` error's issues. They come over the network: checked, not trusted. */
function firstIssueOf(error: unknown): string | undefined {
  const data = error instanceof QuickdrawError ? error.data : undefined;
  const issues: readonly unknown[] =
    isRecord(data) && Array.isArray(data.issues) ? data.issues : [];
  for (const issue of issues) {
    if (isRecord(issue) && typeof issue.message === "string" && issue.message !== "") {
      return issue.message;
    }
  }
  return undefined;
}

/**
 * Why something went wrong, as a sentence for a person: for a toast, or as
 * the `why` of `editsOf`. `words` has an app's own sentences, by reason. A
 * `VALIDATION` says the first message of its issues, which the app has written
 * into its schema; its sentence, the app's too, is for an error without one.
 * Anything that is not a `QuickdrawError` reads as `INTERNAL`.
 *
 * @example
 * const why = (error: unknown) => whyOf(error, { CONFLICT: "Somebody else was quicker." });
 */
export function whyOf(error: unknown, words?: Partial<Record<Reason, string>>): string {
  const reason = reasonOf(error);
  const issue = reason === "VALIDATION" ? firstIssueOf(error) : undefined;
  return issue ?? words?.[reason] ?? SENTENCES[reason];
}
