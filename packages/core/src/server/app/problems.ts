// Everything that keeps an app from starting: what is wrong with quickdraw's
// own settings, with the sign-in's, the database's and the app's. All of it is
// asked before anything is said, so nobody mends one only to hear of the next.

import { errorText } from "../../contract/logger";
import type { AnyDefined } from "./app";
import { settingsProblems } from "./settings";
import { signInProblems, type SignIn } from "./signIn";

/**
 * Why an app can't start, a sentence for each reason, when that is all there
 * is to say: the log needs no stack beside it.
 */
export class Refusal extends Error {
  public readonly reasons: readonly string[];

  public constructor(reasons: readonly string[], options?: ErrorOptions) {
    super(reasons.join("\n"), options);
    this.reasons = reasons;
  }
}

/** What `check` says is wrong. One that throws has said it by that, and hides none of the others. */
function ask(check: () => readonly (string | null)[]): readonly (string | null)[] {
  try {
    return check();
  } catch (error) {
    return [errorText(error)];
  }
}

/**
 * A sentence for each setting of this process that `definition` can't start
 * with. `signIn` is asked for here first, since an app may read settings of
 * its own there; `more` is what else is known to be wrong.
 */
export function appProblems(
  { database, problems = [] }: AnyDefined["definition"],
  signIn: () => SignIn,
  more: readonly string[],
): string[] {
  return [
    settingsProblems,
    () => signInProblems(signIn()),
    () => more,
    () => [database.problem?.() ?? null],
    ...problems.map((problem) => () => [problem(process.env)]),
  ]
    .flatMap(ask)
    .filter((problem) => problem !== null);
}
