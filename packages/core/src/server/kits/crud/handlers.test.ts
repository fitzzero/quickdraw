// `crud.handlers` (RFC 0003 section 12.1): implementations for exactly the
// kit's methods of a contract, each with its access form, refused when the
// options or the service cannot work, and served as MCP tools like any
// method.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { crud as contractCrud, defineContract, mutation, QuickdrawError } from "../../../index";
import * as page from "../../../page";
import { projectContract, qd } from "../../emit/__tests__/live";
import { describeTools } from "../../mcp/index";
import { custom, inherit, crud } from "../../index";
import { defineTaskService, taskContract, taskEntity } from "./__tests__/fixture";

const notes = defineContract("noteService", {
  entity: taskEntity,
  methods: {
    ...crud.contract({
      entity: taskEntity,
      get: true,
      create: { input: z.object({ title: z.string() }) },
    }),
    rename: mutation({ input: z.object({ id: z.string(), title: z.string() }), output: "entity" }),
  },
});

describe("crud.handlers", () => {
  it("implements exactly the kit's methods, with the forms given", () => {
    const handlers = crud.handlers(notes, {
      access: { get: { entry: "Read" }, create: "authenticated" },
    });
    expect(Object.keys(handlers)).toEqual(["get", "create"]);
    expect(handlers.get.access).toEqual({ entry: "Read" });
    expect(handlers.create.access).toBe("authenticated");
    expect(typeof handlers.get.handler).toBe("function");
    expect(Object.isFrozen(handlers)).toBe(true);
    // The server's crud carries the contract half too.
    expect(crud.contract).toBe(contractCrud.contract);
  });

  it("follows a kit method the contract renamed", () => {
    const kit = crud.contract({ entity: taskEntity, get: true });
    const renamed = defineContract("renamedService", {
      entity: taskEntity,
      methods: { fetch: kit.get },
    });
    expect(Object.keys(crud.handlers(renamed, { access: { fetch: "authenticated" } }))).toEqual([
      "fetch",
    ]);
  });

  it("refuses a page's contract", () => {
    const contract = page.defineContract("pageService", {
      methods: page.crud.contract({ entity: taskEntity, get: true }),
    });
    expect(() => crud.handlers(contract as never, { access: { get: "public" } })).toThrow(
      /this process got the package's file for a browser \(the `browser` condition\).*: bundle a server for Node/,
    );
  });

  it("refuses access that misses a kit method or names another, and a malformed form", () => {
    const refuse = (options: unknown) => () =>
      crud.handlers(notes, options as Parameters<typeof crud.handlers<typeof notes, never>>[1]);
    expect(refuse({ access: { get: "authenticated" } })).toThrow(
      'crud.handlers: access has no form for "create"',
    );
    expect(
      refuse({ access: { get: "authenticated", create: "authenticated", rename: "public" } }),
    ).toThrow('access names "rename", which is not a method crud.contract made');
    expect(refuse({ access: { get: "everyone", create: "authenticated" } })).toThrow(
      'access for "get" must be "public"',
    );
    expect(refuse({ access: { get: "public", create: "public" }, extra: 1 })).toThrow(
      'options has an unknown key "extra"',
    );
    expect(refuse({ access: { get: "public", create: "public" }, prepare: "owner" })).toThrow(
      "prepare must be a function",
    );
    expect(() => crud.handlers({ name: "x", methods: {} } as never, { access: {} })).toThrow(
      "the first argument must be a contract from defineContract",
    );
  });

  it("refuses prepare for a contract without the kit's create, and a list item no projection has", () => {
    const reads = defineContract("readService", {
      entity: taskEntity,
      methods: { ...crud.contract({ entity: taskEntity, get: true }) },
    });
    expect(() =>
      crud.handlers(reads, {
        access: { get: "public" },
        prepare: (() => ({})) as never,
      }),
    ).toThrow("prepare must be a function, for a contract with the kit's create");
    const stray = z.object({ id: z.string(), title: z.string() });
    const listed = defineContract("listService", {
      entity: taskEntity,
      methods: { ...crud.contract({ entity: taskEntity, list: { item: stray } }) },
    });
    expect(() => crud.handlers(listed, { access: { list: "authenticated" } })).toThrow(
      "list.item of listService must be its entity schema or one of its projections' schemas",
    );
  });
});

describe("defineService with kit handlers", () => {
  it("refuses a service without a model, and handlers made for another contract", () => {
    expect(() =>
      qd.defineService(notes, {
        methods: {
          ...crud.handlers(notes, { access: { get: "authenticated", create: "authenticated" } }),
          rename: { access: "authenticated", handler: () => ({ id: "x" }) as never },
        },
      }),
    ).toThrow(
      'defineService("noteService"): method "get": the read/write kit reads and writes the service\'s rows: declare its model',
    );
    const twin = defineContract("noteService", { entity: taskEntity, methods: notes.methods });
    const madeForNotes = crud.handlers(notes, {
      access: { get: "authenticated", create: "authenticated" },
    });
    const definition = {
      model: "task",
      methods: { ...madeForNotes, rename: { access: "authenticated", handler: () => null } },
    };
    expect(() => qd.defineService(twin, definition as never)).toThrow(
      "its read/write kit handlers were made for another contract",
    );
  });

  it("serves the kit's methods, with no others, alongside hand-written ones", () => {
    const service = qd.defineService(notes, {
      model: "task",
      access: inherit({ from: projectContract, via: "projectId" }),
      methods: {
        ...crud.handlers(notes, { access: { get: { entry: "Read" }, create: "authenticated" } }),
        rename: {
          access: { entry: "Moderate" },
          handler: ({ input, db }) =>
            db.task.update({ where: { id: input.id }, data: { title: input.title } }),
        },
      },
    });
    expect(Object.keys(service.methods)).toEqual(["get", "create", "rename"]);
  });

  it("fails a kit handler called outside a dispatcher with INTERNAL", async () => {
    const { get } = crud.handlers(notes, { access: { get: "public", create: "public" } });
    await expect(
      get.handler({ input: { id: "t1" }, ctx: { principal: null }, db: {} }),
    ).rejects.toEqual(expect.any(QuickdrawError));
    await expect(
      get.handler({ input: { id: "t1" }, ctx: { principal: null }, db: {} }),
    ).rejects.toMatchObject({ code: "INTERNAL" });
  });
});

describe('share: "all" on the kit\'s methods', () => {
  it("is refused on list and getMany, whose result depends on who asks (ACCESS-2)", () => {
    const handlers = crud.handlers(taskContract, {
      access: {
        get: { entry: "Read" },
        getMany: "authenticated",
        list: "authenticated",
        create: { scope: "Moderate", of: projectContract, id: "projectId" },
        update: { entry: "Moderate" },
        delete: { entry: "Moderate" },
        reorder: { entry: "Moderate" },
        bulkUpdate: "authenticated",
        bulkDelete: "authenticated",
      },
    });
    const define = (methods: object) => () =>
      qd.defineService(taskContract, {
        model: "task",
        access: inherit({ from: projectContract, via: "projectId" }),
        collections: { board: { anchor: projectContract } },
        methods: { ...handlers, ...methods } as never,
      });
    const refusal = 'is a kit method whose result depends on who asks, so it cannot share: "all"';
    expect(define({ list: { ...handlers.list, share: "all" } })).toThrow(
      `method "list" ${refusal}`,
    );
    expect(define({ getMany: { ...handlers.getMany, share: "all" } })).toThrow(
      `method "getMany" ${refusal}`,
    );
    expect(define({ list: { ...handlers.list, share: "caller", ttlMs: 5_000 } })).not.toThrow();
    expect(define({ get: { ...handlers.get, share: "all" } })).not.toThrow();
  });
});

describe("the rowless check on the kit's methods", () => {
  const writes = {
    getMany: "authenticated",
    list: "authenticated",
    create: "authenticated",
    update: "authenticated",
    delete: "authenticated",
    reorder: "authenticated",
    bulkUpdate: "authenticated",
    bulkDelete: "authenticated",
  } as const;
  /** The kit's task service with `get` under `get`, the other methods under `"authenticated"`. */
  const define =
    (get: unknown, extra: object = {}) =>
    () =>
      qd.defineService(taskContract, {
        model: "task",
        access: inherit({ from: projectContract, via: "projectId" }),
        collections: { board: { anchor: projectContract } },
        methods: {
          ...crud.handlers(taskContract, { access: { ...writes, get }, ...extra } as never),
        },
      });

  it("refuses get under a form that checks no row, naming the kit's rowless option", () => {
    expect(define("authenticated")).toThrow(
      'defineService("taskService"): method "get" takes a row id (its input has id), but its access "authenticated" checks no row: ' +
        "on a service with an access policy, that lets every signed-in user reach any row by its id. " +
        'Give it { entry: "Read" } so the policy decides, or, if every caller its access admits may reach any row, name it in the kit\'s rowless option (rowless: ["get"])',
    );
    expect(define("public")).toThrow('method "get" takes a row id');
    expect(define({ service: "Read" })).toThrow('method "get" takes a row id');
    expect(define(custom(() => true))).toThrow('rowless: ["get"]');
  });

  it("defines get under such a form when rowless names it, and the methods that check their row whatever the form", () => {
    // update, delete and reorder check the row's level themselves; create's optional id names a new row,
    // and it checks the anchors it writes
    expect(define({ entry: "Read" })).not.toThrow();
    const service = define("public", { rowless: ["get"] })();
    expect(service.methods.get?.rowless).toBe(true);
    expect(service.methods.update?.rowless).toBe(false);
  });

  it("takes rowless as a list of the kit's own methods", () => {
    const access = { get: "public", create: "public" } as const;
    expect(() => crud.handlers(notes, { access, rowless: ["rename"] } as never)).toThrow(
      'crud.handlers: rowless names "rename", which is not one of the kit\'s methods',
    );
    expect(() => crud.handlers(notes, { access, rowless: "get" } as never)).toThrow(
      "crud.handlers: rowless must list the kit's methods whose access is their whole check",
    );
    const handlers = crud.handlers(notes, { access, rowless: ["get"] });
    expect(handlers.get).toMatchObject({ access: "public", rowless: true });
    expect(handlers.create).not.toHaveProperty("rowless");
  });
});

describe("the kit's MCP tools", () => {
  it("are made from the generated schemas, read-only for queries", () => {
    const tools = describeTools([defineTaskService()]);
    expect(tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint])).toEqual([
      ["taskService_get", true],
      ["taskService_getMany", true],
      ["taskService_list", true],
      ["taskService_create", undefined],
      ["taskService_update", undefined],
      ["taskService_delete", undefined],
      ["taskService_reorder", undefined],
      ["taskService_bulkUpdate", undefined],
      ["taskService_bulkDelete", undefined],
    ]);
    const list = tools.find((tool) => tool.name === "taskService_list");
    expect(list?.inputSchema).toMatchObject({
      type: "object",
      properties: {
        filter: { properties: { status: { type: "string" }, assigneeId: {} } },
        sort: { properties: { field: { enum: ["ordinal", "title", "updatedAt"] } } },
      },
    });
    const update = tools.find((tool) => tool.name === "taskService_update");
    expect(update?.inputSchema).toMatchObject({ required: ["id"] });
    expect(Object.keys(taskContract.methods)).toHaveLength(9);
  });
});
