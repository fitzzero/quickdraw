import { run } from "./tester.mjs";

const CONTRACT = "packages/shared/src/contracts/task.ts";
const MESSAGE =
  "`admin.contract` without `editable` lets `adminCreate` and `adminUpdate` write every scalar field of the entity (owner and foreign-key columns included) and marks them editable in `adminMeta`. Pass `editable: [...]` naming the fields an admin may change, or `editable: []` when none are editable.";

run("require-admin-editable", {
  valid: [
    {
      name: "an editable list, and an empty one for a read-only screen",
      filename: CONTRACT,
      code: `
        import { admin, defineContract } from "@fitzzero/quickdraw-core";
        export const task = defineContract("taskService", {
          methods: { ...admin.contract({ entity: taskSchema, editable: ["title", "status"] }) },
        });
        export const push = defineContract("pushService", {
          methods: {
            ...admin.contract({ entity: pushSchema, expose: ["adminList", "adminMeta"], editable: [] }),
          },
        });
      `,
    },
    {
      name: "options that spread or are built elsewhere, which may hold the list",
      filename: CONTRACT,
      code: `
        import { admin } from "@fitzzero/quickdraw-core";
        export const a = admin.contract({ ...base, filter: ["status"] });
        export const b = admin.contract(opts);
        export const c = admin.contract();
      `,
    },
    {
      name: "an admin object of the app's own, not quickdraw's",
      filename: CONTRACT,
      code: `
        import { admin as kit } from "./kits";
        const admin = { contract: () => ({}) };
        export const a = admin.contract({ entity: taskSchema });
        export const b = kit.contract({ entity: taskSchema });
      `,
    },
    {
      name: "admin.handlers, which this rule leaves alone",
      filename: "apps/api/src/services/task.ts",
      code: `
        import { admin } from "@fitzzero/quickdraw-core/server";
        export const methods = { ...admin.handlers(task, { displayName: "Tasks" }) };
      `,
    },
    {
      name: "a test file",
      filename: "apps/api/src/services/task.test.ts",
      code: `
        import { admin } from "@fitzzero/quickdraw-core";
        export const m = admin.contract({ entity: taskSchema });
      `,
    },
  ],
  invalid: [
    {
      name: "no editable list",
      filename: CONTRACT,
      code: `
        import { admin, defineContract } from "@fitzzero/quickdraw-core";
        export const task = defineContract("taskService", {
          methods: { ...admin.contract({ entity: taskSchema, filter: ["status"] }) },
        });
      `,
      errors: [{ message: MESSAGE, line: 4 }],
    },
    {
      name: "an expose list without the writes: adminMeta still marks every field editable",
      filename: CONTRACT,
      code: `
        import { admin } from "@fitzzero/quickdraw-core";
        export const m = admin.contract({ entity: taskSchema, expose: ["adminList", "adminMeta"] });
      `,
      errors: [{ messageId: "missingEditable" }],
    },
    {
      name: "under a local name, from the server export, and through a namespace import",
      filename: "apps/api/src/services/task.ts",
      code: `
        import { admin as adminKit } from "@fitzzero/quickdraw-core";
        import { admin } from "@fitzzero/quickdraw-core/server";
        import * as core from "@fitzzero/quickdraw-core";
        export const a = adminKit.contract({ entity: taskSchema });
        export const b = admin.contract({ entity: taskSchema });
        export const c = core.admin.contract(({ entity: taskSchema }) as const);
      `,
      errors: [
        { messageId: "missingEditable", line: 5 },
        { messageId: "missingEditable", line: 6 },
        { messageId: "missingEditable", line: 7 },
      ],
    },
    {
      name: "a test file, when the app checks tests too",
      filename: "apps/api/src/services/task.test.ts",
      code: `
        import { admin } from "@fitzzero/quickdraw-core";
        export const m = admin.contract({ entity: taskSchema });
      `,
      options: [{ ignore: [] }],
      errors: [{ messageId: "missingEditable" }],
    },
  ],
});
