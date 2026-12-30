// What `openDatabase` gives an app, by its types: its own `PrismaClient`,
// tracked and not. It takes a function and not the class: `PrismaClient` is
// generic, and TypeScript would fill in its parameters by itself.

import { describe, expectTypeOf, it } from "vitest";
import { PrismaClient } from "../../../test/prisma/generated/client";
import type { Tracked } from "../tracked";
import { openDatabase } from "./index";

describe("openDatabase", () => {
  it("gives the app's own client, tracked and not", () => {
    const { db, prisma } = openDatabase((options) => new PrismaClient(options));
    expectTypeOf(db).toEqualTypeOf<Tracked<PrismaClient>>();
    expectTypeOf(prisma).toEqualTypeOf<PrismaClient>();
  });

  it("leaves room for options of the app's own", () => {
    const { prisma } = openDatabase(
      (options) => new PrismaClient({ ...options, omit: { user: { email: true } } }),
    );
    type Found = NonNullable<Awaited<ReturnType<typeof prisma.user.findFirst>>>;
    expectTypeOf<Found>().toHaveProperty("name");
    expectTypeOf<Found>().not.toHaveProperty("email");
  });

  it("refuses what is no Prisma client", () => {
    // @ts-expect-error -- a string has no `$extends`
    openDatabase(() => "a client");
  });
});
