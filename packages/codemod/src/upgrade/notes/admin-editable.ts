// `admin.contract({ ... })` without `editable`: the admin kit writes every field it
// shows, and lint reports it (`quickdraw/require-admin-editable`).

import { callsOf, withoutOption } from "../code/quickdraw";
import { isTestFile } from "../../project";
import type { UpgradeNote } from "../notes";

export const adminEditable: UpgradeNote = {
  id: "admin-editable",
  title: "Lint asks which fields an admin may change",
  todo: "Name them in `editable`, or write `editable: []` when there are none. Without the list, `adminCreate` and `adminUpdate` write every field that the kit shows but `id` and the timestamps, an owner or a foreign key too.",
  detect: (app) =>
    withoutOption(
      app,
      // Lint leaves tests out too.
      callsOf(app, "admin.contract").filter((call) => !isTestFile(app.at(call).file)),
      0,
      "editable",
      () => "`admin.contract` without `editable`",
    ),
};
