// An object that the app writes out as what the client gives for a live row or scope, a
// test's stand-in for `useEntity` most often, without the fields that the type has since.

import { withoutFields } from "../code/typedObjects";
import type { UpgradeNote } from "../notes";

export const liveResultFields: UpgradeNote = {
  id: "live-result-fields",
  title:
    "`UseEntityResult` and `EntityStore` have `refresh`, and `CollectionSnapshot` has `pending`, `checking` and `refused`",
  todo: "Add what is missing: `refresh: () => Promise.resolve()` to a result or a store, and `pending: new Set(), checking: new Set(), refused: []` to a snapshot. Without it the object doesn't compile. Two kinds of places don't name the type, so they aren't listed here: a mock's `mockReturnValue({ data, ... })` doesn't compile either, and a test that compares the hook's whole result or a whole snapshot fails. Let such a test compare the fields that it's about, with `toMatchObject` for example.",
  detect: (app) =>
    withoutFields(app, {
      types: {
        UseEntityResult: ["refresh"],
        EntityStore: ["refresh"],
        CollectionSnapshot: ["pending", "checking", "refused"],
      },
      // The root entry has another `CollectionSnapshot`, the one that goes over the wire.
      isFrom: (module) => /^@fitzzero\/quickdraw-core\/client(?:\/core)?$/u.test(module),
      givenBy: ["useEntity", "entities", "current", "useCollection"],
    }),
};
