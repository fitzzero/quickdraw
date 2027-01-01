// `admin.handlers` (RFC 0003 section 12.4): implementations for exactly the
// admin kit's methods of a contract, each under `{ service: "Admin" }` unless
// `access` says otherwise; the options and the services it refuses; and its
// methods served as MCP tools like any method.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { admin as contractAdmin, defineContract, QuickdrawError } from "../../../index";
import * as page from "../../../page";
import { qd } from "../../emit/__tests__/live";
import { describeTools } from "../../mcp/index";
import { admin, createDispatcher, owner } from "../../index";
import { defineTaskService, taskContract, taskEntity } from "./__tests__/fixture";

const notes = defineContract("noteService", {
  entity: taskEntity,
  methods: {
    ...contractAdmin.contract({
      entity: taskEntity,
      filter: ["status"],
      expose: ["adminList", "adminGet", "adminUpdate", "adminMeta"],
    }),
  },
});

type Options = Parameters<typeof admin.handlers<typeof notes>>[1];

function refuse(options: unknown, contract: object = notes) {
  return () => admin.handlers(contract as typeof notes, options as Options);
}

describe("admin.handlers", () => {
  it("implements exactly the kit's methods, each under a service-wide Admin grant", () => {
    const handlers = admin.handlers(notes);
    expect(Object.keys(handlers)).toEqual(["adminList", "adminGet", "adminUpdate", "adminMeta"]);
    for (const method of Object.values(handlers)) {
      expect(method.access).toEqual({ service: "Admin" });
      expect(method.handler).toBeTypeOf("function");
    }
    expect(Object.isFrozen(handlers)).toBe(true);
    // The server's admin carries the contract half too.
    expect(admin.contract).toBe(contractAdmin.contract);
  });

  it("refuses a page's contract", () => {
    const contract = page.defineContract("pageService", { methods: page.admin.contract({}) });
    expect(() => admin.handlers(contract as never)).toThrow(
      /this process got the package's file for a browser \(the `browser` condition\).*: bundle a server for Node/,
    );
  });

  it("gives a method the form access names, and the rest the default", () => {
    const handlers = admin.handlers(notes, {
      access: { adminGet: { entry: "Admin" }, adminMeta: "authenticated" },
    });
    expect(handlers.adminGet.access).toEqual({ entry: "Admin" });
    expect(handlers.adminMeta.access).toBe("authenticated");
    expect(handlers.adminList.access).toEqual({ service: "Admin" });
  });

  it("follows an admin method the contract renamed", () => {
    const kit = contractAdmin.contract({ entity: taskEntity, expose: ["adminGet"] });
    const renamed = defineContract("renamedService", {
      entity: taskEntity,
      methods: { inspect: kit.adminGet },
    });
    expect(Object.keys(admin.handlers(renamed))).toEqual(["inspect"]);
  });

  it("refuses malformed options, a contract without the kit, and an entity that is not the contract's", () => {
    expect(refuse({ access: { rename: "public" } })).toThrow(
      'admin.handlers: access names "rename", which is not a method admin.contract made',
    );
    expect(refuse({ access: { adminGet: "everyone" } })).toThrow(
      'access for "adminGet" must be "public"',
    );
    expect(refuse({ hidden: ["notes"] })).toThrow('options has an unknown key "hidden"');
    expect(refuse({ displayName: "" })).toThrow("displayName must be a non-empty string");
    const plain = defineContract("plainService", { entity: taskEntity });
    expect(refuse(undefined, plain)).toThrow(
      "admin.handlers: plainService has no method admin.contract made",
    );
    const other = defineContract("otherService", {
      entity: taskEntity.extend({ extra: z.string() }),
      methods: { ...contractAdmin.contract({ entity: taskEntity, expose: ["adminGet"] }) },
    });
    expect(refuse(undefined, other)).toThrow(
      "admin.contract was given another schema than otherService's entity",
    );
    expect(refuse(undefined, { name: "x", methods: {} })).toThrow(
      "the first argument must be a contract from defineContract",
    );
  });

  it("refuses hidden fields and overrides that name no field, hide id or a listed field, or unlock a timestamp", () => {
    expect(refuse({ hiddenFields: ["nope"] })).toThrow(
      'hiddenFields: "nope" is not a field of the entity that can be hidden',
    );
    expect(refuse({ hiddenFields: ["id"] })).toThrow(
      '"id" is not a field of the entity that can be hidden',
    );
    expect(refuse({ hiddenFields: ["status"] })).toThrow(
      '"status" is hidden, so adminList may not filter or sort on it',
    );
    expect(refuse({ fieldOverrides: { nope: { label: "No" } } })).toThrow(
      'fieldOverrides: "nope" is not a field of the entity the kit shows',
    );
    expect(refuse({ hiddenFields: ["notes"], fieldOverrides: { notes: { label: "N" } } })).toThrow(
      '"notes" is not a field of the entity the kit shows',
    );
    expect(refuse({ fieldOverrides: { createdAt: { editable: true } } })).toThrow(
      'fieldOverrides: "createdAt" is never editable; the database sets it',
    );
    expect(refuse({ fieldOverrides: { title: { sortable: true } } })).toThrow(
      'fieldOverrides for "title" has an unknown key "sortable"',
    );
    expect(refuse({ fieldOverrides: { title: { type: "text" } } })).toThrow(
      'fieldOverrides for "title" has a type, label, enumValues or relationService of the wrong kind',
    );
    expect(refuse({ fieldOverrides: { title: { showInForm: "no" } } })).toThrow(
      'fieldOverrides for "title" showInForm must be true or false',
    );
    expect(refuse({ fieldOverrides: { title: { nullable: "no" } } })).toThrow(
      'fieldOverrides for "title" nullable must be true or false',
    );
    // What a field holds is the kit's to say.
    expect(refuse({ fieldOverrides: { title: { kind: "grants" } } })).toThrow(
      'fieldOverrides for "title" has an unknown key "kind"',
    );
  });

  it("refuses an editable list that names no writable field, or that an override or the contract contradicts", () => {
    expect(refuse({ editable: ["nope"] })).toThrow(
      'admin.handlers: editable: "nope" is not a field of the entity the kit shows',
    );
    expect(refuse({ editable: ["notes"], hiddenFields: ["notes"] })).toThrow(
      'editable: "notes" is not a field of the entity the kit shows',
    );
    expect(refuse({ editable: ["createdAt"] })).toThrow(
      'editable: "createdAt" is never editable; the database sets it',
    );
    expect(refuse({ editable: ["title", "title"] })).toThrow(
      "editable must be a list of distinct field names",
    );
    expect(refuse({ editable: ["title"], fieldOverrides: { status: { editable: true } } })).toThrow(
      'fieldOverrides: "status" is editable: true, which editable leaves out; name it in editable instead',
    );
    expect(refuse({ editable: ["title"], fieldOverrides: { title: { editable: false } } })).toThrow(
      'fieldOverrides: "title" is editable: false, which editable names; leave it out of editable instead',
    );
    // Overrides that agree with the list are fine.
    expect(
      Object.keys(
        admin.handlers(notes, {
          editable: ["title"],
          fieldOverrides: { title: { editable: true }, status: { editable: false } },
        }),
      ),
    ).toHaveLength(4);
    const listed = defineContract("listedService", {
      entity: taskEntity,
      methods: {
        ...contractAdmin.contract({ entity: taskEntity, editable: ["title", "status"] }),
      },
    });
    expect(refuse({ editable: ["title"] }, listed)).toThrow(
      'admin.handlers: editable names "title", but admin.contract was given "title", "status": give both halves the same fields',
    );
    expect(() => admin.handlers(listed, { editable: ["status", "title"] })).not.toThrow();
    expect(() => admin.handlers(listed)).not.toThrow();
    const twice = defineContract("twiceService", {
      entity: taskEntity,
      methods: {
        ...contractAdmin.contract({
          entity: taskEntity,
          editable: ["title"],
          expose: ["adminCreate"],
        }),
        ...contractAdmin.contract({
          entity: taskEntity,
          editable: ["status"],
          expose: ["adminUpdate"],
        }),
      },
    });
    expect(refuse(undefined, twice)).toThrow(
      "admin.handlers: admin.contract was given two editable lists for twiceService",
    );
  });
});

describe("admin.contract({ grants: true })", () => {
  const entity = z.object({ id: z.string(), serviceAccess: z.json(), service_access: z.json() });
  const users = defineContract("userService", {
    entity,
    methods: { ...contractAdmin.contract({ entity, grants: true }) },
  });

  it("needs grants: true on admin.handlers too, whichever methods it exposes", () => {
    const needs = "admin.handlers: admin.contract({ grants: true }) needs grants: true here too";
    expect(() => admin.handlers(users)).toThrow(needs);
    expect(() => admin.handlers(users, { grants: false })).toThrow(needs);
    const reads = defineContract("userService", {
      entity,
      methods: { ...contractAdmin.contract({ entity, grants: true, expose: ["adminGet"] }) },
    });
    expect(() => admin.handlers(reads)).toThrow(needs);
    expect(Object.keys(admin.handlers(users, { grants: true }))).toContain("adminSetGrants");
  });

  it("takes transaction without a hook: adminSetGrants always writes in one", () => {
    const transaction = { timeoutMs: 30_000 };
    expect(() => admin.handlers(users, { grants: true, transaction })).not.toThrow();
  });

  it("is refused by a server that can't tell which of two grants fields counts", () => {
    const service = qd.defineService(users, {
      model: "user",
      methods: { ...admin.handlers(users, { grants: true }) },
    });
    const serve =
      (serviceAccessSource?: { readonly model: string; readonly column: string }) => () =>
        createDispatcher({
          services: [service],
          db: {} as never,
          ...(serviceAccessSource === undefined ? {} : { serviceAccessSource }),
        });
    expect(serve()).toThrow("the entity has serviceAccess and service_access");
    expect(serve({ model: "user", column: "service_access" })).not.toThrow();
  });
});

describe('share: "all" on the admin kit\'s reads', () => {
  it("is refused on adminList and adminGet, and allowed on adminMeta (ACCESS-2)", () => {
    const handlers = admin.handlers(notes);
    const define = (methods: object) => () =>
      qd.defineService(notes, {
        model: "task",
        access: owner("assigneeId"),
        methods: { ...handlers, ...methods } as never,
      });
    const refusal = 'is a kit method whose result depends on who asks, so it cannot share: "all"';
    expect(define({ adminList: { ...handlers.adminList, share: "all" } })).toThrow(
      `method "adminList" ${refusal}`,
    );
    expect(define({ adminGet: { ...handlers.adminGet, share: "all" } })).toThrow(
      `method "adminGet" ${refusal}`,
    );
    expect(define({ adminMeta: { ...handlers.adminMeta, share: "all" } })).not.toThrow();
  });
});

describe("defineService with the admin kit", () => {
  it("refuses a service without a model, and handlers made for another contract", () => {
    expect(() => qd.defineService(notes, { methods: { ...admin.handlers(notes) } })).toThrow(
      'defineService("noteService"): method "adminList": the admin kit reads and writes the service\'s rows: declare its model',
    );
    const twin = defineContract("noteService", { entity: taskEntity, methods: notes.methods });
    const definition = { model: "task", methods: { ...admin.handlers(notes) } };
    expect(() => qd.defineService(twin, definition as never)).toThrow(
      "its admin kit handlers were made for another contract",
    );
  });

  it("refuses a method on one row under a form below Admin that checks no row, unless rowless names it", () => {
    const define = (options: Options) => () =>
      qd.defineService(notes, {
        model: "task",
        access: owner("assigneeId"),
        methods: { ...admin.handlers(notes, options) },
      });
    expect(define({})).not.toThrow();
    expect(define({ access: { adminGet: { service: "Moderate" } } })).toThrow(
      'method "adminGet" takes a row id (its input has id), but its access { service: "Moderate" } checks no row',
    );
    expect(define({ access: { adminUpdate: "authenticated" } })).toThrow(
      'name it in the kit\'s rowless option (rowless: ["adminUpdate"])',
    );
    // a list is the kit's own every-row read; a form on it names who may page through every row
    expect(define({ access: { adminList: { service: "Moderate" } } })).not.toThrow();
    const service = define({
      access: { adminGet: { service: "Moderate" } },
      rowless: ["adminGet"],
    })();
    expect(service.methods.adminGet?.rowless).toBe(true);
    expect(refuse({ rowless: ["adminReemit"] })).toThrow(
      'admin.handlers: rowless names "adminReemit", which is not one of the kit\'s methods',
    );
  });

  it("fails a kit handler called outside a dispatcher with INTERNAL", async () => {
    const { adminGet } = admin.handlers(notes);
    await expect(
      adminGet.handler({ input: { id: "t1" }, ctx: { principal: null }, db: {} }),
    ).rejects.toEqual(expect.any(QuickdrawError));
    await expect(
      adminGet.handler({ input: { id: "t1" }, ctx: { principal: null }, db: {} }),
    ).rejects.toMatchObject({ code: "INTERNAL" });
  });
});

describe("the kit's MCP tools", () => {
  it("are made from the generated schemas, read-only for queries", () => {
    const tools = describeTools([defineTaskService()]).filter((tool) =>
      tool.name.startsWith("taskService_admin"),
    );
    expect(tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint])).toEqual([
      ["taskService_adminList", true],
      ["taskService_adminGet", true],
      ["taskService_adminCreate", undefined],
      ["taskService_adminUpdate", undefined],
      ["taskService_adminDelete", undefined],
      ["taskService_adminMeta", true],
      ["taskService_adminSubscribers", true],
      ["taskService_adminReemit", undefined],
    ]);
    const schemaOf = (name: string) => tools.find((tool) => tool.name === name)?.inputSchema;
    expect(schemaOf("taskService_adminList")).toMatchObject({
      type: "object",
      properties: {
        filter: { properties: { status: { enum: ["open", "doing", "done"] }, pinned: {} } },
        sort: { properties: { field: { enum: ["createdAt", "title", "ordinal"] } } },
        page: { minimum: 1 },
        pageSize: { maximum: 100 },
      },
      additionalProperties: false,
    });
    const update = schemaOf("taskService_adminUpdate") as unknown as {
      readonly required: readonly string[];
      readonly properties: { readonly data: { readonly properties: object } };
      readonly definitions?: object;
    };
    expect(update.required).toEqual(["id", "data"]);
    expect(Object.keys(update.properties.data.properties)).toEqual([
      "projectId",
      "title",
      "status",
      "ordinal",
      "pinned",
      "details",
      "assigneeId",
      "notes",
    ]);
    // details is z.json(): its $ref points into definitions the tool's schema carries.
    expect(update.definitions).toBeDefined();
    expect(schemaOf("taskService_adminMeta")).toMatchObject({ type: "object", properties: {} });
    expect(Object.keys(taskContract.methods)).toHaveLength(10);
  });

  it("name only the editable fields when the contract lists them", () => {
    const listed = defineContract("listedService", {
      entity: taskEntity,
      methods: {
        ...contractAdmin.contract({
          entity: taskEntity,
          editable: ["title"],
          expose: ["adminUpdate"],
        }),
      },
    });
    const service = qd.defineService(listed, {
      model: "task",
      methods: { ...admin.handlers(listed) },
    });
    const tools = describeTools([service]);
    expect(tools.map((tool) => tool.name)).toEqual(["listedService_adminUpdate"]);
    const schema = tools[0]?.inputSchema as unknown as
      | { readonly properties: { readonly data: { readonly properties: object } } }
      | undefined;
    expect(Object.keys(schema?.properties.data.properties ?? {})).toEqual(["title"]);
  });
});
