// `resolver({ levelsFor })` without `reads`: no write tells the server to check what
// it decided again.

import { callsOf, withoutOption } from "../code/quickdraw";
import type { UpgradeNote } from "../notes";

export const resolverReads: UpgradeNote = {
  id: "resolver-reads",
  title: "A `resolver` policy says what its levels depend on",
  todo: 'Give each one `reads`: the columns and the membership tables that its `levelsFor` reads, or `"none"` when no write changes a level. Without it, a user who loses access keeps the live rows they have open. The server warns about it, and a test app with `strictWarnings` doesn\'t start.',
  detect: (app) =>
    withoutOption(app, callsOf(app, "resolver"), 0, "reads", () => "`resolver` without `reads`"),
};
