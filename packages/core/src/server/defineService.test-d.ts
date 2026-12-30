// Type tests for `defineService`, the handler argument and the in-process
// caller (RFC 0003 sections 3, 4.1 and 10). `bun run typecheck` checks this
// file, and vitest's typecheck mode reports each block as a test. Each
// `@ts-expect-error` sits on the line the compiler reports, so a rule that
// stops failing breaks the typecheck. The run-time checks for the same rules
// are in defineService.test.ts.

import { describe, expectTypeOf, test } from "vitest";
import { z } from "zod";
import { defineContract, listOf, mutation, nullable, query, type Version } from "../index";
import {
  createDispatcher,
  custom,
  inherit,
  initQuickdraw,
  owner,
  type AccessFilter,
  type AnyService,
  type BaseContext,
  type Caller,
  type ContextAccess,
  type HandlerContext,
  type MethodImplementation,
  type Principal,
  type PrincipalKindOf,
  type QuickdrawTypes,
  type RowLevels,
  type RunContext,
  type Service,
  type UserDisconnect,
} from "./index";

const taskSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  done: z.boolean(),
});
const cardSchema = taskSchema.pick({ id: true, title: true });

const task = defineContract("taskService", {
  entity: taskSchema,
  projections: { card: cardSchema },
  methods: {
    get: query({ input: z.object({ id: z.string() }), output: "entity" }),
    find: query({ input: z.object({ id: z.string() }), output: nullable("entity") }),
    list: query({
      input: z.object({ projectId: z.string(), limit: z.number().int().default(20) }),
      output: listOf("card"),
    }),
    count: query({ input: z.object({ projectId: z.string() }), output: z.number() }),
    rename: mutation({ input: z.object({ id: z.string(), title: z.string() }), output: "entity" }),
    ping: query({ input: z.undefined(), output: z.literal("pong") }),
  },
});

const project = defineContract("projectService", {
  entity: z.object({ id: z.string(), name: z.string() }),
  methods: { get: query({ input: z.object({ id: z.string() }), output: "entity" }) },
});

type TaskRow = z.output<typeof taskSchema>;
type CardRow = z.output<typeof cardSchema>;

interface AppPrincipal extends Principal {
  readonly kind: "user" | "agent";
  readonly email: string;
}

interface Db {
  readonly task: { find(id: string): Promise<TaskRow> };
}

declare const database: Db;
declare const row: TaskRow;
declare const user: AppPrincipal;

const qd = initQuickdraw<{ db: Db; principal: AppPrincipal; contracts: { task: typeof task } }>();

// ---------------------------------------------------------------------------
// The example service: a query, a mutation, an entry-access method and a
// custom-access method. Entry access needs the service's model and policy.
// ---------------------------------------------------------------------------

const rows = { model: "task", access: inherit({ from: project, via: "projectId" }) } as const;

const taskService = qd.defineService(task, {
  ...rows,
  methods: {
    get: {
      access: "public",
      handler: ({ input, db }) => db.task.find(input.id),
    },
    find: {
      access: "authenticated",
      share: "caller",
      handler: async ({ input, ctx, db }) =>
        ctx.principal.kind === "agent" ? null : await db.task.find(input.id),
    },
    list: {
      access: { entry: "Read", id: "projectId" },
      share: "all",
      ttlMs: 500,
      handler: ({ input }) =>
        Array.from({ length: input.limit }, (_, i) => ({ id: `${i}`, title: "t" })),
    },
    count: {
      access: custom(
        (ctx, input) => ctx.principal.email.endsWith("@example.com") && input.projectId !== "",
      ),
      version: (input) => `${input.projectId}:1`,
      handler: () => 3,
    },
    rename: {
      access: { service: "Moderate", entry: "Moderate" },
      timeoutMs: 5_000,
      handler: async ({ input, db }) => ({ ...(await db.task.find(input.id)), title: input.title }),
    },
    ping: { access: "public", handler: () => "pong" as const },
  },
});

describe("defineService", () => {
  test("returns a service typed by the app and its contract", () => {
    expectTypeOf(taskService.name).toEqualTypeOf<"taskService">();
    expectTypeOf(taskService.contract).toEqualTypeOf<typeof task>();
    expectTypeOf(taskService).toExtend<AnyService>();
  });

  test("a handler receives the parsed input, the app's db and a typed ctx", () => {
    qd.defineService(task, {
      ...rows,
      methods: {
        get: { access: "public", handler: ({ db }) => db.task.find("t1") },
        find: { access: "public", handler: () => null },
        list: {
          access: "authenticated",
          handler: ({ input, ctx, db }) => {
            expectTypeOf(input).toEqualTypeOf<{ projectId: string; limit: number }>();
            expectTypeOf(db).toEqualTypeOf<Db>();
            expectTypeOf(ctx.principal).toEqualTypeOf<AppPrincipal>();
            expectTypeOf(ctx.signal).toEqualTypeOf<AbortSignal>();
            expectTypeOf(ctx.requestId).toBeString();
            expectTypeOf(ctx.transport).toEqualTypeOf<
              "socket" | "http" | "mcp" | "internal" | "legacy"
            >();
            expectTypeOf(ctx.touch).parameter(1).toEqualTypeOf<string | readonly string[]>();
            return [];
          },
        },
        count: { access: "public", handler: () => 0 },
        rename: { access: { entry: "Moderate" }, handler: () => row },
        ping: { access: "public", handler: () => "pong" },
      },
    });
  });

  test('ctx.principal is nullable under "public" access only', () => {
    qd.defineService(task, {
      ...rows,
      methods: {
        get: {
          access: "public",
          handler: ({ ctx }) => {
            expectTypeOf(ctx.principal).toEqualTypeOf<AppPrincipal | null>();
            return row;
          },
        },
        find: {
          access: { service: "Read" },
          handler: ({ ctx }) => {
            expectTypeOf(ctx.principal).toEqualTypeOf<AppPrincipal>();
            return null;
          },
        },
        list: {
          access: { scope: "Read", of: project, id: "projectId" },
          handler: ({ ctx }) => {
            expectTypeOf(ctx.principal).toEqualTypeOf<AppPrincipal>();
            return [];
          },
        },
        count: {
          access: custom((ctx) => ctx.principal.kind === "user"),
          handler: ({ ctx }) => {
            expectTypeOf(ctx.principal).toEqualTypeOf<AppPrincipal>();
            return 1;
          },
        },
        rename: {
          access: { entry: "Moderate" },
          handler: ({ ctx }) => {
            expectTypeOf(ctx.principal).toEqualTypeOf<AppPrincipal>();
            return row;
          },
        },
        ping: {
          access: "public",
          // @ts-expect-error -- a "public" handler cannot assume a principal
          handler: ({ ctx }) => (ctx.principal.userId === "" ? "pong" : "pong"),
        },
      },
    });
  });

  test("an unannotated id function leaves every other method's principal as its own form says", () => {
    qd.defineService(task, {
      ...rows,
      methods: {
        get: {
          access: "public",
          handler: ({ ctx }) => {
            expectTypeOf(ctx.principal).toEqualTypeOf<AppPrincipal | null>();
            return row;
          },
        },
        find: {
          access: "authenticated",
          handler: ({ ctx }) => {
            expectTypeOf(ctx.principal).toEqualTypeOf<AppPrincipal>();
            return null;
          },
        },
        list: {
          access: {
            entry: "Read",
            id: (input) => {
              expectTypeOf(input).toEqualTypeOf<{ projectId: string; limit: number }>();
              return input.projectId;
            },
          },
          handler: ({ ctx }) => {
            expectTypeOf(ctx.principal).toEqualTypeOf<AppPrincipal>();
            return [];
          },
        },
        count: {
          access: custom((ctx) => ctx.principal.kind === "user"),
          handler: ({ ctx }) => ctx.principal.email.length,
        },
        rename: {
          access: { service: "Moderate", entry: "Moderate" },
          handler: ({ ctx }) => {
            expectTypeOf(ctx.principal).toEqualTypeOf<AppPrincipal>();
            return row;
          },
        },
        ping: { access: "public", handler: () => "pong" },
      },
    });
  });

  test("custom checks and versions are typed by the method's input and the app's ctx", () => {
    custom<{ projectId: string }, HandlerContext<{ principal: AppPrincipal }>>((ctx, input) => {
      expectTypeOf(ctx.principal).toEqualTypeOf<AppPrincipal>();
      expectTypeOf(input).toEqualTypeOf<{ projectId: string }>();
      return true;
    });
    qd.defineService(task, {
      methods: {
        get: { access: "public", handler: () => row },
        find: { access: "public", handler: () => null },
        list: { access: "public", handler: () => [] },
        count: {
          access: custom((ctx, input) => {
            expectTypeOf(input).toEqualTypeOf<{ projectId: string }>();
            expectTypeOf(ctx.principal).toEqualTypeOf<AppPrincipal>();
            return Promise.resolve(true);
          }),
          version: (input, ctx) => {
            expectTypeOf(input).toEqualTypeOf<{ projectId: string }>();
            expectTypeOf(ctx.principal).toEqualTypeOf<AppPrincipal>();
            return 1;
          },
          handler: () => 0,
        },
        rename: { access: "authenticated", handler: () => row },
        ping: { access: "public", handler: () => "pong" },
      },
    });
  });

  test("a projection output accepts a row; nullable and listOf wrap it", () => {
    // A database row may carry more columns than the projection names.
    const wideRow = { ...row, createdBy: "u1" };
    qd.defineService(task, {
      methods: {
        get: { access: "public", handler: () => wideRow },
        find: { access: "public", handler: () => Promise.resolve(null) },
        list: { access: "public", handler: (): CardRow[] => [{ id: "t1", title: "a card" }] },
        count: { access: "public", handler: () => 42 },
        rename: { access: "authenticated", handler: () => Promise.resolve(row) },
        ping: { access: "public", handler: () => "pong" },
      },
    });
  });
});

// ---------------------------------------------------------------------------
// Definitions that fail to compile.
// ---------------------------------------------------------------------------

const ok = {
  get: { access: "public", handler: () => row },
  find: { access: "public", handler: () => null },
  list: { access: "public", handler: () => [] },
  count: { access: "public", handler: () => 0 },
  rename: { access: "authenticated", handler: () => row },
  ping: { access: "public", handler: () => "pong" as const },
} as const;

describe("definitions that fail to compile", () => {
  test("a missing method", () => {
    qd.defineService(task, {
      // @ts-expect-error -- "ping" has no implementation
      methods: {
        get: ok.get,
        find: ok.find,
        list: ok.list,
        count: ok.count,
        rename: ok.rename,
      },
    });
  });

  test("a method the contract does not declare", () => {
    qd.defineService(task, {
      methods: {
        ...ok,
        // @ts-expect-error -- "archive" is not a method of taskService
        archive: { access: "authenticated", handler: () => row },
      },
    });
  });

  test("a method without access", () => {
    qd.defineService(task, {
      methods: {
        ...ok,
        // @ts-expect-error -- access is required
        count: { handler: () => 0 },
      },
    });
  });

  test("a handler that returns the wrong type", () => {
    qd.defineService(task, {
      methods: {
        ...ok,
        // @ts-expect-error -- count returns a number, not a string
        count: { access: "public", handler: () => "three" },
      },
    });
    qd.defineService(task, {
      methods: {
        ...ok,
        // @ts-expect-error -- get returns a whole task, not a card
        get: { access: "public", handler: () => ({ id: "t1", title: "a card" }) },
      },
    });
    qd.defineService(task, {
      methods: {
        ...ok,
        // @ts-expect-error -- get is not nullable
        get: { access: "public", handler: () => null },
      },
    });
  });

  test("entry access without an id, on an input without one", () => {
    qd.defineService(task, {
      ...rows,
      methods: {
        ...ok,
        // @ts-expect-error -- list's input has no id, so entry access must name one
        list: { access: { entry: "Read" }, handler: () => [] },
      },
    });
    qd.defineService(task, {
      ...rows,
      methods: {
        ...ok,
        // @ts-expect-error -- limit is a number, so it cannot hold a row id
        list: { access: { entry: "Read", id: "limit" }, handler: () => [] },
      },
    });
    qd.defineService(task, {
      ...rows,
      methods: {
        ...ok,
        list: { access: { entry: "Read", id: (input) => input.projectId }, handler: () => [] },
        rename: { access: { entry: "Moderate" }, handler: () => row },
      },
    });
  });

  test("row-level access needs what the service declares", () => {
    qd.defineService(task, {
      methods: {
        ...ok,
        // @ts-expect-error -- entry access asks the service's policy, and there is none
        rename: { access: { entry: "Moderate" }, handler: () => row },
      },
    });
    qd.defineService(task, {
      model: "task",
      methods: {
        ...ok,
        // @ts-expect-error -- a model without a policy still has no policy for entry access
        rename: { access: { entry: "Moderate" }, handler: () => row },
      },
    });
    qd.defineService(task, {
      methods: {
        ...ok,
        // @ts-expect-error -- a service without a model may not use scope access
        list: { access: { scope: "Read", of: project, id: "projectId" }, handler: () => [] },
      },
    });
    qd.defineService(task, {
      model: "task",
      methods: {
        ...ok,
        list: { access: { scope: "Read", of: project, id: "projectId" }, handler: () => [] },
      },
    });
    qd.defineService(task, {
      // @ts-expect-error -- an access policy reads the rows of the service's model, so it needs one
      access: owner("ownerId"),
      methods: ok,
    });
  });

  test("forms that do not exist", () => {
    qd.defineService(task, {
      methods: {
        ...ok,
        // @ts-expect-error -- "Owner" is not an access level
        count: { access: { service: "Owner" }, handler: () => 0 },
      },
    });
    qd.defineService(task, {
      ...rows,
      methods: {
        ...ok,
        // @ts-expect-error -- a scope form needs the other service's contract
        list: { access: { scope: "Read", id: "projectId" }, handler: () => [] },
      },
    });
    qd.defineService(task, {
      methods: {
        ...ok,
        // @ts-expect-error -- "anyone" is not an access form
        count: { access: "anyone", handler: () => 0 },
      },
    });
    qd.defineService(task, {
      ...rows,
      methods: {
        ...ok,
        list: { access: { entry: "Read", id: (input) => input.projectId }, handler: () => [] },
        // @ts-expect-error -- still checked beside a form whose id function TypeScript cannot infer
        count: { access: { service: "Owner" }, handler: () => 0 },
      },
    });
  });

  test("share, ttlMs and version belong to queries, and custom access cannot share with all", () => {
    qd.defineService(task, {
      methods: {
        ...ok,
        // @ts-expect-error -- a mutation cannot share
        rename: { access: "authenticated", share: "caller", handler: () => row },
      },
    });
    qd.defineService(task, {
      methods: {
        ...ok,
        // @ts-expect-error -- a mutation has no version
        rename: { access: "authenticated", version: () => 1, handler: () => row },
      },
    });
    qd.defineService(task, {
      methods: {
        ...ok,
        count: {
          access: custom(() => true),
          // @ts-expect-error -- a custom check may depend on who asks, so its result is not shared with all
          share: "all",
          handler: () => 0,
        },
      },
    });
    qd.defineService(task, {
      methods: {
        ...ok,
        // @ts-expect-error -- a result that is not shared is never kept, so ttlMs needs share
        count: { access: "public", ttlMs: 500, handler: () => 0 },
      },
    });
    qd.defineService(task, {
      methods: {
        ...ok,
        count: { access: "public", share: "caller", ttlMs: 500, handler: () => 0 },
      },
    });
  });

  test("an unknown option", () => {
    qd.defineService(task, {
      methods: {
        ...ok,
        // @ts-expect-error -- "cache" is not a method option
        count: { access: "public", cache: true, handler: () => 0 },
      },
    });
  });
});

// ---------------------------------------------------------------------------
// A method written in a module of its own (MIGRATION.md, "Splitting large
// services"), typed with `satisfies MethodImplementation<...>` and listed in
// `methods`.
// ---------------------------------------------------------------------------

type Types = { db: Db; principal: AppPrincipal; contracts: { task: typeof task } };

describe("a method written on its own", () => {
  test('typed for "authenticated", it takes every form but "public", with a principal', () => {
    const rename = {
      access: { service: "Moderate", entry: "Moderate" },
      handler: ({ input, ctx, db }) => {
        expectTypeOf(ctx.principal).toEqualTypeOf<AppPrincipal>();
        return db.task.find(input.id);
      },
    } satisfies MethodImplementation<Types, typeof task, "rename", "authenticated">;
    const list = {
      access: { entry: "Read", id: (input) => input.projectId },
      handler: () => [],
    } satisfies MethodImplementation<Types, typeof task, "list", "authenticated">;
    const count = {
      access: custom((ctx, input) => ctx.principal.kind === "user" && input.projectId !== ""),
      handler: () => 0,
    } satisfies MethodImplementation<Types, typeof task, "count", "authenticated">;
    const find = {
      access: "authenticated",
      handler: () => null,
    } satisfies MethodImplementation<Types, typeof task, "find", "authenticated">;
    qd.defineService(task, { ...rows, methods: { ...ok, rename, list, count, find } });
    const open = {
      // @ts-expect-error -- a handler typed for a principal cannot serve anonymous callers
      access: "public",
      handler: () => 0,
    } satisfies MethodImplementation<Types, typeof task, "count", "authenticated">;
    expectTypeOf(open).toBeObject();
  });

  test('typed for "public", it takes every form, and its principal may be null', () => {
    const get = {
      access: "public",
      handler: ({ ctx }) => {
        expectTypeOf(ctx.principal).toEqualTypeOf<AppPrincipal | null>();
        return row;
      },
    } satisfies MethodImplementation<Types, typeof task, "get", "public">;
    const count = {
      access: { service: "Read" },
      handler: () => 0,
    } satisfies MethodImplementation<Types, typeof task, "count", "public">;
    qd.defineService(task, { ...rows, methods: { ...ok, get, count } });
  });
});

// ---------------------------------------------------------------------------
// Collections: each one says how its scopes are authorized (RFC 0003 section 7.1).
// ---------------------------------------------------------------------------

const listed = defineContract("listedService", {
  entity: taskSchema,
  collections: { byProject: { scope: "projectId", item: "entity", order: [["id", "asc"]] } },
});

describe("collections", () => {
  test("take an anchor contract or a self scope, and a bulk threshold", () => {
    qd.defineService(listed, {
      model: "task",
      collections: { byProject: { anchor: project, bulkThreshold: 50 } },
      methods: {},
    });
    qd.defineService(listed, {
      model: "task",
      collections: { byProject: { scopeAccess: "self" } },
      methods: {},
    });
    qd.defineService(task, { methods: ok });
  });

  test("are required when the contract declares collections", () => {
    // @ts-expect-error -- collections is missing
    qd.defineService(listed, { model: "task", methods: {} });
  });

  test("need an anchor or a self scope, never both", () => {
    qd.defineService(listed, {
      model: "task",
      // @ts-expect-error -- neither anchor nor scopeAccess
      collections: { byProject: { bulkThreshold: 5 } },
      methods: {},
    });
    qd.defineService(listed, {
      model: "task",
      // @ts-expect-error -- both anchor and scopeAccess
      collections: { byProject: { anchor: project, scopeAccess: "self" } },
      methods: {},
    });
  });

  test("may require a service-wide grant, beside an anchor or a self scope", () => {
    qd.defineService(listed, {
      model: "task",
      collections: { byProject: { anchor: project, requires: { service: "Moderate" } } },
      methods: {},
    });
    qd.defineService(listed, {
      model: "task",
      collections: { byProject: { scopeAccess: "self", requires: { service: "Read" } } },
      methods: {},
    });
    qd.defineService(listed, {
      model: "task",
      // @ts-expect-error -- a grant is an access level
      collections: { byProject: { anchor: project, requires: { service: "Owner" } } },
      methods: {},
    });
  });
});

// ---------------------------------------------------------------------------
// The app's context extension, and the init options it requires.
// ---------------------------------------------------------------------------

describe("initQuickdraw", () => {
  test("context adds the app's fields to every handler's ctx", () => {
    const withTenant = initQuickdraw<{
      db: Db;
      principal: AppPrincipal;
      context: { tenant: string };
    }>({
      context: (base) => {
        expectTypeOf(base).toEqualTypeOf<BaseContext<AppPrincipal | null>>();
        return { tenant: base.principal?.email ?? "anonymous" };
      },
    });
    withTenant.defineService(project, {
      methods: {
        get: {
          access: "authenticated",
          handler: ({ ctx, input }) => {
            expectTypeOf(ctx.tenant).toBeString();
            return { id: input.id, name: ctx.tenant };
          },
        },
      },
    });
  });

  test("context is required when the app's types declare it, and must return those fields", () => {
    // @ts-expect-error -- the types declare a context, so the option is required
    initQuickdraw<{ context: { tenant: string } }>();
    // @ts-expect-error -- the context must return a tenant
    initQuickdraw<{ context: { tenant: string } }>({ context: () => ({}) });
    initQuickdraw();
    initQuickdraw<{ db: Db }>({});
  });
});

// ---------------------------------------------------------------------------
// The dispatcher and the in-process caller.
// ---------------------------------------------------------------------------

describe("the in-process caller", () => {
  const projectService = qd.defineService(project, {
    methods: {
      get: { access: "authenticated", handler: ({ input }) => ({ id: input.id, name: "p" }) },
    },
  });
  const dispatcher = qd.createDispatcher({ services: [taskService, projectService], db: database });

  test("is typed by the contracts the services were defined from", () => {
    const caller = dispatcher.caller(user);
    expectTypeOf(caller.taskService.rename)
      .parameter(0)
      .toEqualTypeOf<{ id: string; title: string }>();
    expectTypeOf(caller.taskService.rename).returns.resolves.toEqualTypeOf<TaskRow>();
    expectTypeOf(caller.taskService.list)
      .parameter(0)
      .toEqualTypeOf<{ projectId: string; limit?: number }>();
    expectTypeOf(caller.taskService.list).returns.resolves.toEqualTypeOf<CardRow[]>();
    expectTypeOf(caller.taskService.find).returns.resolves.toEqualTypeOf<TaskRow | null>();
    expectTypeOf(caller.projectService.get).returns.resolves.toEqualTypeOf<{
      id: string;
      name: string;
    }>();
    expectTypeOf(caller).toEqualTypeOf<Caller<typeof task | typeof project>>();
  });

  test("leaves out an input the method does not need, and rejects a wrong one", () => {
    const caller = dispatcher.caller(null);
    expectTypeOf(caller.taskService.ping).toBeCallableWith();
    expectTypeOf(caller.taskService.ping).returns.resolves.toEqualTypeOf<"pong">();
    // @ts-expect-error -- rename needs an id and a title
    void caller.taskService.rename({ id: "t1" });
    // @ts-expect-error -- the dispatcher serves no chatService
    void caller.chatService;
  });

  test("ctx.services is typed by the app's contracts, as qd.caller is, or untyped without them", () => {
    qd.defineService(project, {
      methods: {
        get: {
          access: "authenticated",
          handler: async ({ input, ctx }) => {
            expectTypeOf(ctx.services.taskService.get).returns.resolves.toEqualTypeOf<TaskRow>();
            const renamed = await ctx.services.taskService.rename({ id: input.id, title: "x" });
            // @ts-expect-error -- rename takes a title
            void ctx.services.taskService.rename({ id: input.id });
            // @ts-expect-error -- the app's contracts declare no chatService
            void ctx.services.chatService;
            return { id: renamed.id, name: renamed.title };
          },
        },
      },
    });
    initQuickdraw().defineService(project, {
      methods: {
        get: {
          access: "public",
          handler: async ({ input, ctx }) => {
            expectTypeOf(await ctx.services.anything?.method?.({})).toEqualTypeOf<unknown>();
            return { id: input.id, name: "" };
          },
        },
      },
    });
  });

  test("ctx.access asks the caller's levels on a handler's ctx and a custom form's, by contract or name", () => {
    qd.defineService(task, {
      ...rows,
      methods: {
        ...ok,
        count: {
          access: custom(async (ctx, input) => {
            expectTypeOf(ctx.access).toEqualTypeOf<ContextAccess>();
            const parent = await ctx.access.can(project, input.projectId, "Read");
            const named = await ctx.access.can("projectService", input.projectId, "Moderate");
            // @ts-expect-error -- a level is an access level
            void ctx.access.can(project, input.projectId, "Owner");
            return parent && named;
          }),
          handler: async ({ input, ctx }) => {
            expectTypeOf(
              await ctx.access.levelsFor(project, [input.projectId]),
            ).toEqualTypeOf<RowLevels>();
            expectTypeOf(await ctx.access.where(task, "Read")).toEqualTypeOf<AccessFilter>();
            // @ts-expect-error -- levelsFor takes a list of ids
            void ctx.access.levelsFor(project, input.projectId);
            return 0;
          },
        },
      },
    });
  });

  test("qd.caller is typed by the app's contracts, or untyped without them", () => {
    expectTypeOf(qd.caller(user).taskService.get).returns.resolves.toEqualTypeOf<TaskRow>();
    // @ts-expect-error -- the app's contracts declare no projectService
    void qd.caller(user).projectService;
    const untyped = initQuickdraw().caller(null);
    expectTypeOf(untyped.anything?.method).toEqualTypeOf<
      | ((input?: unknown, options?: { readonly signal?: AbortSignal }) => Promise<unknown>)
      | undefined
    >();
  });

  test("the db must match the services' types, and may be left out when they declare none", () => {
    // @ts-expect-error -- db is not the app's database client
    qd.createDispatcher({ services: [taskService], db: { task: null } });
    // @ts-expect-error -- the services declare a db, so it is required
    createDispatcher({ services: [taskService] });
    const bare = initQuickdraw();
    const service: Service = bare.defineService(project, {
      methods: { get: { access: "public", handler: ({ input }) => ({ id: input.id, name: "" }) } },
    });
    createDispatcher({ services: [service] });
  });

  test("a version is a number or a string", () => {
    expectTypeOf<Version>().toEqualTypeOf<number | string>();
  });
});

describe("principal kinds", () => {
  test("are kinds of the app's principal, on initQuickdraw, the service and its methods", () => {
    expectTypeOf<PrincipalKindOf<{ principal: AppPrincipal }>>().toEqualTypeOf<"user" | "agent">();
    initQuickdraw<{ principal: AppPrincipal }>({ kinds: ["user", "agent"] });
    // @ts-expect-error -- "runner" is no kind of the app's principal
    initQuickdraw<{ principal: AppPrincipal }>({ kinds: ["user", "runner"] });
    qd.defineService(project, {
      kinds: ["user", "agent"],
      methods: {
        get: {
          access: "authenticated",
          kinds: ["user"],
          handler: ({ input }) => ({ id: input.id, name: "" }),
        },
      },
    });
    qd.defineService(project, {
      // @ts-expect-error -- a misspelled kind
      kinds: ["usr"],
      methods: {
        get: { access: "authenticated", handler: ({ input }) => ({ id: input.id, name: "" }) },
      },
    });
    qd.defineService(project, {
      methods: {
        get: {
          access: "authenticated",
          // @ts-expect-error -- a misspelled kind
          kinds: ["agnet"],
          handler: ({ input }) => ({ id: input.id, name: "" }),
        },
      },
    });
  });

  test("are any string with the base Principal", () => {
    expectTypeOf<PrincipalKindOf<QuickdrawTypes>>().toEqualTypeOf<string>();
    initQuickdraw({ kinds: ["user", "runner"] }).defineService(project, {
      kinds: ["runner"],
      methods: {
        get: {
          access: "authenticated",
          kinds: ["runner"],
          handler: ({ input }) => ({ id: input.id, name: "" }),
        },
      },
    });
  });
});

describe("a method's claims", () => {
  test("are a check of the app principal's claims and the parsed input that returns a boolean", () => {
    qd.defineService(task, {
      ...rows,
      methods: {
        ...ok,
        rename: {
          access: { entry: "Moderate" },
          claims: (claims, input) => {
            expectTypeOf(claims).toEqualTypeOf<AppPrincipal["claims"]>();
            expectTypeOf(input).toEqualTypeOf<{ id: string; title: string }>();
            return claims?.scope === "triage";
          },
          handler: () => row,
        },
      },
    });
    qd.defineService(project, {
      methods: {
        get: {
          access: "authenticated",
          // @ts-expect-error -- a check is synchronous: a promise is not a boolean
          claims: async () => true,
          handler: ({ input }) => ({ id: input.id, name: "" }),
        },
      },
    });
    qd.defineService(project, {
      methods: {
        get: {
          access: "authenticated",
          // @ts-expect-error -- a check returns a boolean, not a claim
          claims: (claims) => claims?.scope,
          handler: ({ input }) => ({ id: input.id, name: "" }),
        },
      },
    });
  });
});

describe("onStart and onDisconnectUser", () => {
  const methods = {
    get: {
      access: "authenticated",
      handler: ({ input }: { input: { id: string } }) => ({ id: input.id, name: "" }),
    },
  } as const;

  test("a start gets the app's database and a run context, and may give back its end", () => {
    qd.defineService(project, {
      methods,
      onStart: ({ db, ctx }) => {
        expectTypeOf(db).toEqualTypeOf<Db>();
        expectTypeOf(ctx).toEqualTypeOf<RunContext>();
        return () => undefined;
      },
    });
    qd.defineService(project, { methods, onStart: () => undefined });
    qd.defineService(project, {
      methods,
      onStart: async () => {
        await Promise.resolve();
        return async () => {
          await Promise.resolve();
        };
      },
    });
    qd.defineService(project, {
      methods,
      // @ts-expect-error -- it gives back a function, or nothing
      onStart: () => ({ close: () => undefined }),
    });
  });

  test("a disconnect says whose pages ended, and which", () => {
    qd.defineService(project, {
      methods,
      onDisconnectUser: (gone, ctx) => {
        expectTypeOf(gone).toEqualTypeOf<UserDisconnect>();
        expectTypeOf(gone.sessionId).toEqualTypeOf<string | undefined>();
        expectTypeOf(ctx).toEqualTypeOf<RunContext>();
      },
    });
    expectTypeOf(qd.disconnectUser("u1", { sessionId: "s1", reason: "left" })).toBeNumber();
  });

  test("a server says when its services have started", () => {
    const service = qd.defineService(project, { methods });
    expectTypeOf<ReturnType<typeof qd.createServer<[typeof service]>>["ready"]>().toEqualTypeOf<
      Promise<void>
    >();
  });
});
