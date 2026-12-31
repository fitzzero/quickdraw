// An object that the app writes out as what `holdQuery` returns, a test's stand-in most
// often, without `setData`.

import { withoutFields } from "../code/typedObjects";
import type { UpgradeNote } from "../notes";

export const queryHoldingSetData: UpgradeNote = {
  id: "query-holding-set-data",
  title: "What `holdQuery` returns, a `QueryHolding`, has `setData`",
  todo: "Add `setData: () => undefined` to the object, or it doesn't compile. A stand-in whose answers a test changes can show what it's given instead. An object that doesn't name the type, such as a mock's `mockReturnValue({ current, ... })`, isn't listed here.",
  detect: (app) =>
    withoutFields(app, {
      types: { QueryHolding: ["setData"] },
      isFrom: (module) => /^@fitzzero\/quickdraw-core\/client(?:\/core)?$/u.test(module),
      givenBy: ["holdQuery"],
    }),
};
