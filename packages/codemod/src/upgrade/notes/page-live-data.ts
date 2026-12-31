// An object that the app writes out as what `useQuickdraw` returns, or as live data, a
// test's stand-in most often, without the fields that the type has since.

import { withoutFields } from "../code/typedObjects";
import type { UpgradeNote } from "../notes";

export const pageLiveData: UpgradeNote = {
  id: "page-live-data",
  title:
    "`useQuickdraw()` returns `live`, `LiveData` has its `connection`, and `StreamStore` has `refresh`",
  todo: "Add what is missing, or it doesn't compile. A test does best without such an object: render inside `mock.$Provider`, where the real `useQuickdraw()` has all of it. Else add `live: liveDataOf(connection, queryClient)` to a status, `connection` to live data, and `refresh: () => Promise.resolve()` to a stream store. A mock's `mockReturnValue({ status, ... })` doesn't name the type, so it isn't listed here.",
  detect: (app) =>
    withoutFields(app, {
      types: {
        QuickdrawStatus: ["live"],
        LiveData: ["connection"],
        StreamStore: ["refresh"],
      },
      isFrom: (module) => /^@fitzzero\/quickdraw-core\/client(?:\/core)?$/u.test(module),
      givenBy: ["useQuickdraw", "liveDataOf", "liveStoreOf", "live", "streams"],
    }),
};
