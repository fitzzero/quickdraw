// Everything that keeps an app from starting: what is wrong with quickdraw's
// own settings, with the sign-in's, the database's and the app's. All of it is
// asked before anything is said, so nobody mends one only to hear of the next.

import { errorText } from "../../contract/logger";
import type { AnyDefined } from "./app";
import { pushProblems } from "./push";
import { settingsProblems } from "./settings";
import { signInProblems, type GivenSignIn } from "./signIn";

export { Refusal } from "./refusal";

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
  { database, services, problems = [] }: AnyDefined["definition"],
  signIn: () => GivenSignIn,
  more: readonly string[],
): string[] {
  return [
    settingsProblems,
    () => signInProblems(signIn()),
    () => pushProblems(services),
    () => more,
    () => [database.problem?.() ?? null],
    ...problems.map((problem) => () => [problem(process.env)]),
  ]
    .flatMap(ask)
    .filter((problem) => problem !== null);
}
