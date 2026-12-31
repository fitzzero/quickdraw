// What `defineApp` takes and refuses by its types, and what it gives back: an
// app of its own services, over the database a test has to hand in.

import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";
import * as generated from "../../../test/prisma/generated/client";
import { testDatabase } from "../../testing/prisma";
import { openDatabase } from "../../prisma/postgres";
import type { Tracked } from "../../prisma";
import { db, qd, task, taskDefaults, type AppPrincipal, type FakeDb } from "../__tests__/fixtures";
import { createMemorySessionStore } from "../auth";
import { initQuickdraw, type Principal } from "../index";
import { defineApp, startMcp, type App, type SignIn } from "./index";

const services = [qd.defineService(task, { methods: taskDefaults })] as const;
const database = { db, close: () => Promise.resolve() };

/** What every sign-in has. */
const parts = {
  with: ["google", "demo"] as const,
  sessions: createMemorySessionStore(),
  onLogin: () => "ada",
  grants: () => ({}),
};
const app = { name: "acme", database, services, signIn: parts };

describe("defineApp", () => {
  it("gives an app of these services, over such a database", () => {
    const made = defineApp(qd, app);
    expectTypeOf(made).toEqualTypeOf<App<typeof services, typeof database>>();
    type Built = Awaited<ReturnType<typeof made.build>>;
    expectTypeOf<Built["database"]>().toEqualTypeOf<typeof database>();
    expectTypeOf<Parameters<Built["server"]["dispatcher"]["caller"]>>().toEqualTypeOf<
      [AppPrincipal | null]
    >();
  });

  it("knows the types in what is written inside it", () => {
    defineApp(qd, {
      ...app,
      signIn: (given) => {
        expectTypeOf(given).toEqualTypeOf<typeof database>();
        return {
          ...parts,
          onLogin: (profile) => {
            expectTypeOf(profile.email).toEqualTypeOf<string | null>();
            return profile.providerAccountId;
          },
          loadPrincipal: (userId) => {
            expectTypeOf(userId).toEqualTypeOf<string>();
            return { userId, kind: "user" };
          },
        };
      },
      routes: (express, { server, keys }) => {
        expectTypeOf(server.dispatcher.caller(null).taskService.count).toBeFunction();
        expectTypeOf(keys.jwtSecret).toEqualTypeOf<string>();
        return express.get("/", () => undefined);
      },
      server: {
        peers: true,
        rateLimit: { exemptKinds: ["agent"] },
        onRoomLeave: ({ principal }) => {
          expectTypeOf(principal).toEqualTypeOf<AppPrincipal | null>();
        },
      },
    });
  });

  it("knows an agent's tools by the services and by their schemas", () => {
    defineApp(qd, {
      ...app,
      mcp: {
        without: ["taskService"],
        exclude: ["taskService.rename"],
        tools: ({ tool, database: given, dispatcher }) => [
          tool({
            name: "find_task",
            description: "Finds a task.",
            inputSchema: z.object({ title: z.string() }),
            handler: ({ arguments: { title }, principal }) => {
              expectTypeOf(title).toEqualTypeOf<string>();
              expectTypeOf(principal).toEqualTypeOf<AppPrincipal | null>();
              expectTypeOf(given).toEqualTypeOf<typeof database>();
              return dispatcher.caller(principal).taskService.get({ id: title });
            },
          }),
        ],
        loadPrincipal: async (userId) => (userId === "" ? null : { userId, kind: "agent" }),
      },
    });
    // @ts-expect-error -- none of this app's kinds
    defineApp(qd, { ...app, mcp: { loadPrincipal: (userId) => ({ userId, kind: "robot" }) } });
    // @ts-expect-error -- no such service
    defineApp(qd, { ...app, mcp: { without: ["taksService"] } });
    // @ts-expect-error -- no such method
    defineApp(qd, { ...app, mcp: { exclude: ["taskService.purge"] } });
  });

  it("refuses a service of another app", () => {
    const other = initQuickdraw<{ db: { readonly other: true } }>();
    const foreign = other.defineService(task, { methods: taskDefaults });
    // @ts-expect-error -- its handlers want another database
    defineApp(qd, { ...app, services: [foreign] });
  });

  it("refuses a way to sign in that it doesn't know", () => {
    // @ts-expect-error -- "gogle"
    defineApp(qd, { ...app, signIn: { ...parts, with: ["gogle"] } });
  });

  it("refuses a database that it couldn't close, and another app's", () => {
    // @ts-expect-error -- no `close`
    defineApp(qd, { ...app, database: { db } });
    // @ts-expect-error -- not the client that the services are written for
    defineApp(qd, { ...app, database: { ...database, db: { label: "other" } } });
  });

  it("refuses what it fills in by itself", () => {
    // @ts-expect-error -- `signIn` and `allowedOrigins` say who may ask
    defineApp(qd, { ...app, server: { cors: { origin: "*" } } });
    // @ts-expect-error -- `start` hears the signals
    defineApp(qd, { ...app, server: { handleSignals: true } });
  });

  it("asks for loadPrincipal when the app's principal has more fields", () => {
    interface Member extends Principal {
      readonly kind: "user" | "agent";
      readonly tenantId: string;
    }
    const tenants = initQuickdraw<{ db: FakeDb; principal: Member }>();
    const own = { ...app, services: [tenants.defineService(task, { methods: taskDefaults })] };
    defineApp(tenants, {
      ...own,
      signIn: { ...parts, loadPrincipal: (userId) => ({ userId, kind: "user", tenantId: "t1" }) },
    });
    // @ts-expect-error -- nobody says which tenant somebody is of
    defineApp(tenants, { ...own, signIn: parts });
    expectTypeOf<SignIn<{ principal: Member }>["loadPrincipal"]>().not.toEqualTypeOf<
      SignIn["loadPrincipal"]
    >();
  });
});

describe("a sign-in that the app leaves to quickdraw", () => {
  type Client = generated.PrismaClient;
  type AppTypes = { db: Tracked<Client> };
  const make = (options: ConstructorParameters<typeof generated.PrismaClient>[0]) =>
    new generated.PrismaClient(options);
  /** As `import * as database from "@project/db"` has it. */
  const tables = { ...generated, ...openDatabase(make) };
  const over = initQuickdraw<AppTypes>();
  const base = { name: "acme", database: tables, services: [] };
  const { sessions, onLogin, grants } = parts;

  it("takes the ways to sign in, and no more", () => {
    const made = defineApp(over, { ...base, signIn: { with: ["google", "demo"] } });
    expectTypeOf(made).toEqualTypeOf<
      App<readonly [], Pick<typeof tables, "db" | "prisma" | "close">>
    >();
    defineApp(over, {
      ...base,
      signIn: ({ prisma }) => {
        expectTypeOf(prisma).toEqualTypeOf<Client>();
        return { with: ["google"], devCredentials: false };
      },
    });
  });

  it("knows the types in what is written inside it", () => {
    defineApp(over, {
      ...base,
      signIn: {
        with: ["google"],
        allow: ({ email, raw }, provider) => {
          expectTypeOf(email).toEqualTypeOf<string | null>();
          expectTypeOf(raw).toEqualTypeOf<unknown>();
          expectTypeOf(provider).toEqualTypeOf<string>();
          return email !== null;
        },
        onNewUser: ({ id }, tx) => {
          expectTypeOf(id).toEqualTypeOf<string>();
          expectTypeOf(tx).toEqualTypeOf<Tracked<Client>>();
          return tx.project.create({ data: { name: "First", ownerId: id } });
        },
        onRevoke: (userId, sessionId) => {
          expectTypeOf(userId).toEqualTypeOf<string>();
          expectTypeOf(sessionId).toEqualTypeOf<string | null>();
        },
      },
    });
    // @ts-expect-error -- it has to say yes or no
    defineApp(over, { ...base, signIn: { with: ["google"], allow: () => "yes" } });
    // @ts-expect-error -- a typing mistake lets everybody in
    defineApp(over, { ...base, signIn: { with: ["google"], alow: () => false } });
  });

  it("can have any of its parts from the app", () => {
    defineApp(over, { ...base, signIn: { with: ["google"], sessions } });
    defineApp(over, { ...base, signIn: { with: ["google"], onLogin, allow: () => true } });
    const grantsIn = { model: "member", column: "rights" };
    defineApp(over, { ...base, signIn: { with: ["google"], grants, grantsIn } });
    // @ts-expect-error -- no grants of the app's own are there
    defineApp(over, { ...base, signIn: { with: ["google"], grantsIn } });
    // @ts-expect-error -- nobody is one by an id alone there, unless the app says so
    defineApp(over, { ...base, signIn: { with: ["google"], onLogin, devCredentials: false } });
    // @ts-expect-error -- the app's own `onLogin` knows who is new
    defineApp(over, { ...base, signIn: { with: ["google"], onLogin, onNewUser: () => null } });
  });

  it("can stand in a file of its own", () => {
    const own: SignIn<AppTypes, typeof tables> = { with: ["google"] };
    defineApp(over, { ...base, signIn: own });
    const later = ({ prisma }: typeof tables): SignIn<AppTypes, typeof tables> => ({
      with: ["google"],
      devCredentials: (userId) =>
        prisma.user
          .findUnique({ where: { id: userId } })
          .then((user) => user && { userId, kind: "user" }),
    });
    defineApp(over, { ...base, signIn: later });
    // One that doesn't say whose database it's for says all of it, as ever
    const all: SignIn<AppTypes> = { with: ["google"], sessions, onLogin, grants };
    defineApp(over, { ...base, signIn: all });
    // @ts-expect-error -- `sessions`, `onLogin` and `grants`
    const some: SignIn<AppTypes> = { with: ["google"] };
    void some;
  });

  it("is refused to a database that lacks a table or a column for a part of it", () => {
    /** `tables`, with another client. */
    type Over<C> = { readonly db: Tracked<Client>; readonly prisma: C; close(): Promise<void> };
    type Lacking<Name extends string> = Omit<Client["user"], "fields"> & {
      readonly fields: Omit<Client["user"]["fields"], Name>;
    };
    const withoutSession = tables as unknown as Over<Omit<Client, "session">>;
    const lacksSessions = { ...base, database: withoutSession };
    // @ts-expect-error -- `sessions`
    defineApp(over, { ...lacksSessions, signIn: { with: ["google"] } });
    defineApp(over, { ...lacksSessions, signIn: { with: ["google"], sessions } });

    const unverified = tables as unknown as Over<
      Omit<Client, "user"> & { readonly user: Lacking<"emailVerified"> }
    >;
    const lacksVerified = { ...base, database: unverified };
    // @ts-expect-error -- `grants`: nobody could tell an administrator from who typed in their address
    defineApp(over, { ...lacksVerified, signIn: { with: ["google"] } });
    defineApp(over, { ...lacksVerified, signIn: { with: ["google"], grants } });

    // `name String`: Prisma's `create` takes no null for it
    type Named = Omit<Client["user"], "create"> & {
      create<Args extends { data: { email: string; name: string } }>(
        args: Args,
      ): Promise<{ id: string }>;
    };
    const named = tables as unknown as Omit<Over<Client>, "db"> & {
      readonly db: Omit<Tracked<Client>, "user"> & { readonly user: Named };
    };
    const nameful = initQuickdraw<{ db: typeof named.db }>();
    const lacksNull = { name: "acme", database: named, services: [] };
    // @ts-expect-error -- `onLogin`: whom nobody knows a name of couldn't be stored
    defineApp(nameful, { ...lacksNull, signIn: { with: ["google"] } });
    defineApp(nameful, { ...lacksNull, signIn: { with: ["google"], onLogin } });

    const plain = { db: tables.db, close: tables.close };
    // @ts-expect-error -- `sessions` and `grants`: they are written past the tracked client
    defineApp(over, { ...base, database: plain, signIn: { with: ["google"] } });
    defineApp(over, { ...base, database: plain, signIn: { with: ["google"], sessions, grants } });
  });

  it("is refused to an app whose tracked client has no tables for it", () => {
    type Accountless = Omit<Tracked<Client>, "account">;
    const less = initQuickdraw<{ db: Accountless }>();
    const accountless = tables as unknown as {
      readonly db: Accountless;
      readonly prisma: Client;
      close(): Promise<void>;
    };
    const lacksAccounts = { ...base, database: accountless };
    // @ts-expect-error -- `onLogin`
    defineApp(less, { ...lacksAccounts, signIn: { with: ["google"] } });
    defineApp(less, { ...lacksAccounts, signIn: { with: ["google"], onLogin } });
  });
});

describe("startMcp", () => {
  it("takes the module that has the app", () => {
    void startMcp(() => Promise.resolve({ app: defineApp(qd, app) }));
    // @ts-expect-error -- the app itself was loaded already, and may have written something
    void startMcp(defineApp(qd, app));
    // @ts-expect-error -- a module without one
    void startMcp(() => Promise.resolve({ server: defineApp(qd, app) }));
  });
});

describe("the module of an app's database", () => {
  const make = (options: ConstructorParameters<typeof generated.PrismaClient>[0]) =>
    new generated.PrismaClient(options);
  /** As `import * as database from "@project/db"` has it: every name of the client, too. */
  const whole = { ...generated, ...openDatabase(make) };
  const over = initQuickdraw<{ db: Tracked<generated.PrismaClient> }>();
  const made = defineApp(over, {
    name: "acme",
    database: whole,
    services: [],
    signIn: ({ db: tracked, prisma }: typeof whole) => {
      expectTypeOf(tracked).toEqualTypeOf<Tracked<generated.PrismaClient>>();
      expectTypeOf(prisma).toEqualTypeOf<generated.PrismaClient>();
      return parts;
    },
  });

  it("has all that is wanted, and a test hands in no more than its own", () => {
    const tests = testDatabase(make, { migrations: "/migrations", name: "acme" });
    type Wanted = Parameters<typeof made.build>[0]["database"];
    expectTypeOf(tests).toExtend<Wanted>();
    expectTypeOf(database).not.toExtend<Wanted>();
    expectTypeOf<keyof Wanted>().toEqualTypeOf<"db" | "prisma" | "close">();
  });

  it("offers a sign-in that is written inside only what a test has too", () => {
    defineApp(over, {
      name: "acme",
      database: whole,
      services: [],
      signIn: (given) => {
        expectTypeOf<keyof typeof given>().toEqualTypeOf<"db" | "prisma" | "close">();
        return parts;
      },
    });
  });
});
