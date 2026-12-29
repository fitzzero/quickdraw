// An object that the app writes out as a `CallRecord` or a `SharedData`, in a test
// most often, without the field that the type has since.

import { withoutFields } from "../code/typedObjects";
import type { UpgradeNote } from "../notes";

export const callRecordStages: UpgradeNote = {
  id: "call-record-stages",
  title: "`CallRecord` has `stages`, and `SharedData` has `bytes()`",
  todo: "Add the field: `stages: { input: 0, access: 0, version: 0, handler: 0, output: 0 }` to a record, and `bytes: () => 0` to shared data. Without it the object doesn't compile, or code that reads the field finds nothing.",
  detect: (app) => withoutFields(app, { types: { CallRecord: ["stages"], SharedData: ["bytes"] } }),
};
