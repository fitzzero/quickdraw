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
