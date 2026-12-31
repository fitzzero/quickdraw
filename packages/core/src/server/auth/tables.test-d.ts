// The tables of a sign-in (`tables.ts`) as an app's client is held against
// them. What Prisma generates passes, whatever else a table has. One that
// lacks something, or wants something that no sign-in knows, doesn't: such an
// app is told so as it compiles, and not when somebody signs in.

import { describe, expectTypeOf, it } from "vitest";
import type { PrismaClient } from "../../../test/prisma/generated/client";
import type { Tracked } from "../../prisma";
import type { AddressRows } from "./addresses";
import { listDemoUsers, prismaDevCredentials, type DevRows } from "./devUsers";
import { withFreeName, type NamedRows } from "./freeName";
import { createGrantsLoader, type GrantRows } from "./grants";
import { prismaSessions, type SessionRows } from "./prismaSessions";
import type {
  AccountTable,
  NewAccount,
  NewSession,
  NewUser,
  SessionTable,
  SignInDatabase,
  UserTable,
} from "./tables";
import { upsertOAuthUser, type AccountRows, type UserRows } from "./users";

declare const prisma: PrismaClient;
declare const db: Tracked<PrismaClient>;

/** A client as an app may extend it. */
const extended = prisma.$extends({
  client: { greeting: () => "hello" },
  model: { user: { everybody: () => Promise.resolve([]) } },
  result: { user: { shown: { needs: { name: true }, compute: ({ name }) => name ?? "" } } },
});
type Extended = typeof extended;

const profile = {
  providerAccountId: "1",
  email: null,
  emailVerified: false,
  name: null,
  image: null,
  tokens: { access_token: "a", token_type: "Bearer" },
};

/** A table without the column `Name`. */
type Without<Of extends { readonly fields: object }, Name extends keyof Of["fields"]> = Omit<
  Of,
  "fields"
> & { readonly fields: Omit<Of["fields"], Name> };

/** `Of`, in which a new row needs a `Row`, as Prisma writes it down. */
type Wanting<Of extends { readonly fields: object }, Row> = Pick<Of, "fields"> & {
  create<Args extends { data: Row }>(args: Args): Promise<{ id: string }>;
};

describe("the tables of a sign-in", () => {
  it("are what Prisma generates, in a tracked and in an extended client too", () => {
    expectTypeOf<PrismaClient>().toExtend<SignInDatabase & { session: SessionTable }>();
    expectTypeOf<Tracked<PrismaClient>>().toExtend<SignInDatabase & { session: SessionTable }>();
    expectTypeOf<Extended>().toExtend<SignInDatabase & { session: SessionTable }>();
    expectTypeOf<Tracked<Extended>>().toExtend<SignInDatabase & { session: SessionTable }>();
    expectTypeOf<PrismaClient["user"]>().toExtend<UserTable<"serviceAccess">>();
  });

  it("take the calls that are made to them", () => {
    // The functions name their calls themselves, and a cast stands between them and a client
    expectTypeOf<PrismaClient["session"]>().toExtend<SessionRows>();
    expectTypeOf<Tracked<PrismaClient>["user"]>().toExtend<UserRows & AddressRows>();
    expectTypeOf<Tracked<PrismaClient>["account"]>().toExtend<AccountRows>();
    expectTypeOf<PrismaClient["user"]>().toExtend<NamedRows>();
    expectTypeOf<PrismaClient["user"]>().toExtend<GrantRows>();
    expectTypeOf<PrismaClient["user"]>().toExtend<DevRows>();
  });

  it("have every column that a sign-in reads or writes, of its type", () => {
    type Session = PrismaClient["session"];
    expectTypeOf<Without<Session, "id">>().toExtend<Without<Session, "id">>();
    expectTypeOf<Without<Session, "ip">>().not.toExtend<SessionTable>();
    expectTypeOf<Without<PrismaClient["account"], "scope">>().not.toExtend<AccountTable>();
    expectTypeOf<Without<PrismaClient["user"], "emailVerified">>().not.toExtend<
      SignInDatabase["user"]
    >();
    // Another table altogether, and none
    expectTypeOf<PrismaClient["account"]>().not.toExtend<SessionTable>();
    expectTypeOf<Omit<PrismaClient, "account">>().not.toExtend<SignInDatabase>();
    // Prisma's own name for a column's type
    type Verified = UserTable<"emailVerified">["fields"]["emailVerified"]["typeName"];
    expectTypeOf<Verified>().toEqualTypeOf<"Boolean">();
    expectTypeOf<{ fields: { emailVerified: { typeName: "DateTime" } } }>().not.toExtend<
      UserTable<"emailVerified">
    >();
  });

  it("hold null where nobody may know the value", () => {
    expectTypeOf<Wanting<PrismaClient["session"], NewSession>>().toExtend<SessionTable>();
    expectTypeOf<
      Wanting<PrismaClient["session"], NewSession & { userAgent: string }>
    >().not.toExtend<SessionTable>();
    expectTypeOf<
      Wanting<PrismaClient["account"], NewAccount & { refreshToken: string }>
    >().not.toExtend<AccountTable>();
    // Not every provider has a name or a picture of everybody
    expectTypeOf<NewUser["name"]>().toEqualTypeOf<string | null>();
    expectTypeOf<Wanting<PrismaClient["user"], NewUser & { name: string }>>().not.toExtend<
      SignInDatabase["user"]
    >();
    expectTypeOf<Wanting<PrismaClient["user"], NewUser & { image: string }>>().not.toExtend<
      SignInDatabase["user"]
    >();
  });

  it("want nothing of a new row that a sign-in doesn't know", () => {
    type User = PrismaClient["user"];
    expectTypeOf<Wanting<User, NewUser>>().toExtend<SignInDatabase["user"]>();
    expectTypeOf<Wanting<User, NewUser & { nickname?: string }>>().toExtend<
      SignInDatabase["user"]
    >();
    expectTypeOf<Wanting<User, NewUser & { handle: string }>>().not.toExtend<
      SignInDatabase["user"]
    >();
  });
});

describe("the functions over them", () => {
  it("take an app's client as it is", () => {
    prismaSessions(prisma);
    prismaSessions(extended);
    void listDemoUsers(prisma);
    createGrantsLoader({ prisma, serviceNames: () => ["taskService"] });
    expectTypeOf(withFreeName(prisma, "Alex", (name) => name.length)).toEqualTypeOf<
      Promise<number>
    >();
    // @ts-expect-error -- no table `Session`
    prismaSessions({ user: prisma.user });
    // @ts-expect-error -- another table
    prismaSessions({ session: prisma.user });
    // @ts-expect-error -- `serviceAccess` is missing
    createGrantsLoader({ prisma: { user: prisma.project }, serviceNames: () => [] });
  });

  it("give `onNewUser` the client that they were given", () => {
    void upsertOAuthUser(db, profile, "google", {
      onNewUser: ({ id }, tx) => {
        expectTypeOf(id).toEqualTypeOf<string>();
        expectTypeOf(tx).toEqualTypeOf<Tracked<PrismaClient>>();
        return tx.project.create({ data: { name: "First", ownerId: id } });
      },
    });
    // @ts-expect-error -- no table `Account`
    void upsertOAuthUser({ user: db.user, $transaction: db.$transaction }, profile, "google");
  });

  it("know who a socket is with development credentials", () => {
    expectTypeOf(prismaDevCredentials(prisma)("ada")).toExtend<unknown>();
    const team = prismaDevCredentials(prisma, (userId) => ({ userId, kind: "user", team: "red" }));
    expectTypeOf<NonNullable<Awaited<ReturnType<typeof team>>>>().toEqualTypeOf<{
      userId: string;
      kind: string;
      team: string;
    }>();
  });
});
