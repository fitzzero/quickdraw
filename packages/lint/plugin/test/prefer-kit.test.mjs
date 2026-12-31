import { SERVICE, SERVICE_TEST, run } from "./tester.mjs";

/** A service of model `model` whose `methods` hold `methods` (source text). */
function service(methods, model = "task") {
  return `
    export const s = qd.defineService(contract, {
      model: "${model}",
      access: inherit({ from: projectContract, via: "projectId" }),
      methods: {
        ${methods}
      },
    });
  `;
}

const GET = `{ access: { entry: "Read" }, handler: ({ input, db }) => db.task.findUniqueOrThrow({ where: { id: input.id } }) }`;
const LIST = `{ access: "authenticated", handler: ({ input, db }) => db.task.findMany({ where: { projectId: input.projectId }, take: 50 }) }`;
const CREATE = `{ access: { scope: "Moderate", of: projectContract, id: "projectId" }, handler: ({ input, db }) => db.task.create({ data: input }) }`;

run("prefer-kit", {
  valid: [
    // the read/write kit's names
    {
      name: "a service that spreads a kit's handlers chose what it hand-writes",
      filename: SERVICE,
      code: service(
        `...crud.handlers(contract, { access: { list: "authenticated" } }), get: ${GET}, create: ${CREATE}`,
      ),
    },
    {
      name: "a kit under another name counts: the e2e fixture app's crudKit",
      filename: SERVICE,
      code: service(
        `get: ${GET}, ...crudKit.handlers(contract, { access: { list: "authenticated" } })`,
      ),
    },
    {
      name: "a method that says why it is hand-written",
      filename: SERVICE,
      code: service(`
        // quickdraw: hand-written because it answers null for a missing task, as 4.x did
        get: ${GET},
      `),
    },
    {
      name: "the kit's own entry, changed: a spread of it, or the member itself",
      filename: SERVICE,
      code: service(
        `get: { ...taskKit.get, rowless: true }, list: taskKit.list, create: makeCreate()`,
      ),
    },
    // names formed from the model
    {
      name: "names of another model, and names that are not a kit's shape",
      filename: SERVICE,
      code: service(
        `getProject: ${GET}, listMyTasks: ${LIST}, getTasksByStatus: ${LIST}, rename: ${GET}`,
      ),
    },
    {
      name: "a service without a literal model cannot use a kit",
      filename: SERVICE,
      code: `
        export const health = qd.defineService(healthContract, { methods: { get: ${GET} } });
        export const dynamic = qd.defineService(contract, { model: modelName, methods: { getTask: ${GET} } });
      `,
    },
    {
      name: "a reason above every hand-written model method",
      filename: SERVICE,
      code: service(`
        // quickdraw: hand-written because it keeps the 4.x name its clients call
        getTask: ${GET},
        /* quickdraw: hand-written because the board pages by status */
        listTasks: ${LIST},
      `),
    },
    {
      name: "a model the rule cannot read: a let, a const of a call, a parameter",
      filename: SERVICE,
      code: `
        let mutable = "task";
        const computed = modelFor("task");
        const { named } = { named: "task" };
        export const a = qd.defineService(c, { model: mutable, methods: { get: ${GET} } });
        export const b = qd.defineService(c, { model: computed, methods: { get: ${GET} } });
        export const d = qd.defineService(c, { model: named, methods: { get: ${GET} } });
        export function make(model) {
          return qd.defineService(c, { model, methods: { get: ${GET} } });
        }
      `,
    },
    // kits spread through a variable or a call
    {
      name: "a kit bound to a const and spread by name",
      filename: SERVICE,
      code: `
        const taskCrud = crud.handlers(contract, { access: { list: "authenticated" } });
        export const s = qd.defineService(contract, {
          model: "task",
          methods: { ...taskCrud, search: ${LIST}, getTask: ${GET} },
        });
      `,
    },
    {
      name: "a spread the rule cannot see into: an import, a parameter, another call",
      filename: SERVICE,
      code: `
        import { handlers } from "./kit";
        export const a = qd.defineService(c, { model: "task", methods: { ...handlers, get: ${GET} } });
        export function make(crudHandlers) {
          return qd.defineService(c, { model: "task", methods: { ...crudHandlers, list: ${LIST} } });
        }
        export const b = qd.defineService(c, { model: "task", methods: { ...taskKit(c), get: ${GET} } });
        const { crudKit } = { crudKit: {} };
        export const d = qd.defineService(c, { model: "task", methods: { ...crudKit, get: ${GET} } });
      `,
    },
    {
      name: "a const object that spreads a kit",
      filename: SERVICE,
      code: `
        const kits = { ...crud.handlers(contract, { access: {} }), ...search.handlers(contract) };
        export const s = qd.defineService(contract, { model: "task", methods: { ...kits, get: ${GET} } });
      `,
    },
    // wrapped methods
    {
      name: "a call wrapping a kit's member, or building a method from a name",
      filename: SERVICE,
      code: service(`get: withAudit(taskKit.get), list: makeList(contract), create: makeCreate()`),
    },
    // remove
    {
      name: "remove on a service of its own rows deletes one of them",
      filename: SERVICE,
      code: service(`remove: ${GET}, rename: ${GET}, leave: ${GET}`),
    },
    // the search kit
    {
      name: "a kit's spread enables only what its access literal names: other methods stay the app's",
      filename: SERVICE,
      code: service(
        `...crud.handlers(contract, { access: { get: { entry: "Read" } } }), listTasks: ${LIST}, createTask: ${CREATE}`,
      ),
    },
    {
      name: "a search method named for what it finds",
      filename: SERVICE,
      code: service(`searchByTitle: ${LIST}, find: ${GET}`),
    },
    {
      name: "a search in a test file",
      filename: SERVICE_TEST,
      code: service(`search: ${LIST}`),
    },
    // the sharing kit
    {
      name: "sharing methods beside the sharing kit's handlers",
      filename: SERVICE,
      code: service(`...sharing.handlers(contract), share: ${CREATE}`, "project"),
    },
    {
      name: "sharing in a reason, and names that only look like sharing",
      filename: SERVICE,
      code: service(
        `
        // quickdraw: hand-written because invites go out by email first
        invite: ${CREATE},
        shareLink: ${CREATE},
        listMemberships: ${LIST},
      `,
        "project",
      ),
    },
    {
      name: "a defineService call without methods written out",
      filename: SERVICE,
      code: `export const s = qd.defineService(contract, { model: "project", methods: projectMethods });`,
    },
    // the admin kit
    {
      name: "a hand-written method beside a duplicate's kit, with a reason",
      filename: SERVICE,
      code: service(`
        ...admin.handlers(contract),
        // quickdraw: hand-written because it lists archived tasks too
        adminList: ${LIST},
      `),
    },
    {
      name: "an admin method with a reason",
      filename: SERVICE,
      code: service(`
        // quickdraw: hand-written because support staff list tasks across tenants
        adminList: ${LIST},
      `),
    },
    {
      name: "names that only start like the admin kit's",
      filename: SERVICE,
      code: service(`adminReport: ${LIST}, administer: ${GET}`),
    },
  ],
  invalid: [
    // a duplicate of what a spread kit enables (finding F7.7)
    {
      name: "a hand-written getNote beside a crud kit whose access serves get",
      filename: SERVICE,
      code: service(
        `...crud.handlers(noteContract, { access: { get: { entry: "Read" }, create: "authenticated", delete: { entry: "Admin" } } }), getNote: ${GET}, clone: ${GET}`,
        "note",
      ),
      errors: [
        {
          message:
            "`getNote` is written by hand beside `...crud.handlers(contract, { access })`, which already serves the read/write kit's `get` here: the kit's checks access on every row it touches, pages and stays live. Call `get` and remove this one, or, if it must be hand-written, say why in a `// quickdraw: hand-written because ...` comment above it.",
        },
      ],
    },
    {
      name: "a method overriding the one a spread kit serves, under the kit's import alias",
      filename: SERVICE,
      code: `
        import { crud as crudKit, search, admin } from "@fitzzero/quickdraw-core/server";
        export const s = qd.defineService(contract, {
          model: "task",
          methods: {
            ...crudKit.handlers(contract, { access: { get: { entry: "Read" } } }),
            get: ${GET},
            ...search.handlers(contract, { access: "authenticated" }),
            search: ${LIST},
            ...admin.handlers(contract),
            adminList: ${LIST},
          },
        });
      `,
      errors: [
        { messageId: "duplicatesKit", line: 7 },
        { messageId: "duplicatesKit", line: 9 },
        { messageId: "duplicatesKit", line: 11 },
      ],
    },
    // the read/write kit's names
    {
      name: "a hand-written get, in a service that uses no kit",
      filename: SERVICE,
      code: service(`get: ${GET}`),
      errors: [
        {
          message:
            "`get` is written by hand, and the read/write kit's `get` implements it: `...crud.handlers(contract, { access })` (with `crud.contract` in the contract) checks access on every row it touches, pages and stays live. " +
            "Use the kit, or, if this method must be hand-written, say why in a `// quickdraw: hand-written because ...` comment above it.",
        },
      ],
    },
    {
      name: "list and create too, each reported at its name",
      filename: SERVICE,
      code: service(`list: ${LIST},\n create: ${CREATE},\n rename: ${GET}`),
      errors: [
        { messageId: "preferKit", line: 6 },
        { messageId: "preferKit", line: 7 },
      ],
    },
    {
      name: "a comment that gives no reason does not count",
      filename: SERVICE,
      code: service(`
        // quickdraw: hand-written
        update: ${CREATE},
        // hand-written because reasons
        delete: ${GET},
      `),
      errors: [{ messageId: "preferKit" }, { messageId: "preferKit" }],
    },
    // names formed from the model
    {
      name: "getTask, listTasks and createTask for model task",
      filename: SERVICE,
      code: service(`getTask: ${GET}, listTasks: ${LIST}, createTask: ${CREATE}`),
      errors: [{ messageId: "preferKit" }, { messageId: "preferKit" }, { messageId: "preferKit" }],
    },
    {
      name: "plurals: listCategories, listAddresses",
      filename: SERVICE,
      code: `
        export const a = qd.defineService(c, { model: "category", methods: { listCategories: ${LIST} } });
        export const b = qd.defineService(c, { model: "address", methods: { listAddresses: ${LIST} } });
      `,
      errors: [{ messageId: "preferKit" }, { messageId: "preferKit" }],
    },
    {
      name: "a method module's export, listed by name",
      filename: SERVICE,
      code: `
        import { getTask, renameTask } from "./methods";
        export const s = defineService(contract, { model: "task", methods: { getTask, renameTask } });
      `,
      errors: [{ messageId: "preferKit", line: 3 }],
    },
    {
      name: "updateTask and deleteTask for model task",
      filename: SERVICE,
      code: service(`updateTask: ${CREATE}, deleteTask: ${GET}, removeTask: ${GET}`),
      errors: [
        {
          message:
            "`updateTask` is written by hand, and the read/write kit's `update` implements it: `...crud.handlers(contract, { access })` (with `crud.contract` in the contract) checks access on every row it touches, pages and stays live. " +
            "Use the kit, or, if this method must be hand-written, say why in a `// quickdraw: hand-written because ...` comment above it.",
        },
        {
          message:
            "`deleteTask` is written by hand, and the read/write kit's `delete` implements it: `...crud.handlers(contract, { access })` (with `crud.contract` in the contract) checks access on every row it touches, pages and stays live. " +
            "Use the kit, or, if this method must be hand-written, say why in a `// quickdraw: hand-written because ...` comment above it.",
        },
      ],
    },
    {
      name: "a model given as a const of a string in the file",
      filename: SERVICE,
      code: `
        const MODEL = "task";
        const CATEGORY = \`category\`;
        export const a = qd.defineService(c, { model: MODEL, methods: { get: ${GET}, getTask: ${GET} } });
        export const b = qd.defineService(c, { model: CATEGORY, methods: { listCategories: ${LIST} } });
      `,
      errors: [
        { messageId: "preferKit", line: 4 },
        { messageId: "preferKit", line: 4 },
        { messageId: "preferKit", line: 5 },
      ],
    },
    // spreads that are not a kit
    {
      name: "a const object of hand-written methods is no kit",
      filename: SERVICE,
      code: `
        const extra = { rename: ${GET} };
        const more = { ...extra };
        export const s = qd.defineService(contract, { model: "task", methods: { ...more, get: ${GET} } });
      `,
      errors: [{ messageId: "preferKit", line: 4 }],
    },
    // wrapped methods
    {
      name: "a method wrapped in a call, through nested calls",
      filename: SERVICE,
      code: service(`
        get: withAudit(${GET}),
        list: withLogging(async ({ input, db }) => db.task.findMany({ take: 50 })),
        create: audit("task", withLogging(${CREATE})),
      `),
      errors: [{ messageId: "preferKit" }, { messageId: "preferKit" }, { messageId: "preferKit" }],
    },
    // the search kit
    {
      name: "a hand-written search",
      filename: SERVICE,
      code: service(`search: ${LIST}`),
      errors: [
        {
          message:
            "`search` is written by hand, and the search kit's `search` implements it: `...search.handlers(contract, { access })` (with `search.contract` in the contract) checks access on every row it touches, pages and stays live. " +
            "Use the kit, or, if this method must be hand-written, say why in a `// quickdraw: hand-written because ...` comment above it.",
        },
      ],
    },
    {
      name: "a search on a project service",
      filename: SERVICE,
      code: service(`search: ${LIST}`, "project"),
      errors: [{ messageId: "preferKit" }],
    },
    {
      name: "a search listed by name",
      filename: SERVICE,
      code: `
        import { search } from "./search";
        export const s = qd.defineService(contract, { model: "task", methods: { search } });
      `,
      errors: [{ messageId: "preferKit" }],
    },
    // the sharing kit
    {
      name: "share, unshare and listMembers on a project",
      filename: SERVICE,
      code: service(`share: ${CREATE}, unshare: ${CREATE}, listMembers: ${LIST}`, "project"),
      errors: [
        {
          message:
            "`share` is written by hand, and the sharing kit's `share` implements it: `...sharing.handlers(contract)` (with `sharing.contract` in the contract) checks access on every row it touches, pages and stays live. " +
            "Use the kit, or, if this method must be hand-written, say why in a `// quickdraw: hand-written because ...` comment above it.",
        },
        { messageId: "preferKit" },
        { messageId: "preferKit" },
      ],
    },
    {
      name: "invite and remove",
      filename: SERVICE,
      code: service(`invite: ${CREATE}, remove: ${GET}`, "project"),
      errors: [{ messageId: "preferKit" }, { messageId: "preferKit" }],
    },
    {
      name: "remove beside another sharing method, or on a membership model",
      filename: SERVICE,
      code: `
        export const a = qd.defineService(c, { model: "project", methods: { listMembers: ${LIST}, remove: ${GET} } });
        export const b = qd.defineService(c, { model: "projectMember", methods: { remove: ${GET} } });
        export const d = qd.defineService(c, { model: "membership", methods: { remove: ${GET} } });
      `,
      errors: [
        { messageId: "preferKit", line: 2 },
        {
          line: 2,
          message:
            "`remove` is written by hand, and the sharing kit's `remove` implements it: `...sharing.handlers(contract)` (with `sharing.contract` in the contract) checks access on every row it touches, pages and stays live. " +
            "Use the kit, or, if this method must be hand-written, say why in a `// quickdraw: hand-written because ...` comment above it.",
        },
        { messageId: "preferKit", line: 3 },
        { messageId: "preferKit", line: 4 },
      ],
    },
    {
      name: "a by-name invite",
      filename: SERVICE,
      code: service(`inviteByName: ${CREATE}`, "project"),
      errors: [{ messageId: "preferKit" }],
    },
    // the admin kit
    {
      name: "a hand-written adminList",
      filename: SERVICE,
      code: service(`adminList: ${LIST}`),
      errors: [
        {
          message:
            "`adminList` is written by hand, and the admin kit's `adminList` implements it: `...admin.handlers(contract)` (with `admin.contract` in the contract) checks access on every row it touches, pages and stays live. " +
            "Use the kit, or, if this method must be hand-written, say why in a `// quickdraw: hand-written because ...` comment above it.",
        },
      ],
    },
    {
      name: "adminGet and adminDelete",
      filename: SERVICE,
      code: service(`adminGet: ${GET}, adminDelete: ${GET}`),
      errors: [{ messageId: "preferKit" }, { messageId: "preferKit" }],
    },
    {
      name: "adminUpdate in any file but a test",
      filename: "apps/api/src/admin/tasks.ts",
      code: service(`adminUpdate: ${CREATE}`),
      errors: [{ messageId: "preferKit" }],
    },
    {
      name: "adminSetGrants",
      filename: SERVICE,
      code: service(`adminSetGrants: ${CREATE}`),
      errors: [{ messageId: "preferKit" }],
    },
  ],
});
