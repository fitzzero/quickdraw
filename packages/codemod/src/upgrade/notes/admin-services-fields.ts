// An object that the app writes out as what `useAdminServices` or `holdAdminServices`
// shows, a test's stand-in most often, without `error` or `refresh`.

import { withoutFields } from "../code/typedObjects";
import type { UpgradeNote } from "../notes";

export const adminServicesFields: UpgradeNote = {
  id: "admin-services-fields",
  title:
    "What `useAdminServices` and `holdAdminServices` show has `error`, and the hook's result has `refresh`",
  todo: "Add `error: null` to the object, and `refresh: () => Promise.resolve()` to a `UseAdminServicesResult`, or it doesn't compile. Two kinds of places don't name the type, so they aren't listed here: a mock's `mockReturnValue({ services, isLoading })` doesn't compile either, and a test that compares a whole result or snapshot fails. Let such a test compare the fields that it's about, with `toMatchObject` for example.",
  detect: (app) =>
    withoutFields(app, {
      types: {
        AdminServicesSnapshot: ["error"],
        UseAdminServicesResult: ["error", "refresh"],
      },
      isFrom: (module) => /^@fitzzero\/quickdraw-core\/client(?:\/core)?$/u.test(module),
      givenBy: ["useAdminServices", "current"],
    }),
};
