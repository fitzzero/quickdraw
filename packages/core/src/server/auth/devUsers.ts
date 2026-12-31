// The two sign-ins for development, over an app's table `User`: whom the demo
// offers, and a socket that names its user by an id alone. Both let everybody
// in as anybody, so `mock` and `socketAuth` serve them in development and in
// tests only. The quickdraw template had them in `apps/api/src/auth/users.ts`
// and `dev-credentials.ts`.

import { prismaSchemaOf } from "../../prisma/schemaText";
import type { MaybePromise, Principal } from "../types";
import type { MockOAuthUser } from "./mock";
import type { DevCredentials } from "./routes/socketAuth";
import type { USER_COLUMNS, UserTable } from "./tables";

/** How many users the demo offers. */
const DEMO_USERS = 20;

/** The calls to `User`. `UserTable` is what an app's client is held against. */
export interface DevRows {
  findUnique(args: {
    where: { id: string };
    select: { id: true };
  }): Promise<{ readonly id: string } | null>;
  findMany(args: {
    take: number;
    orderBy: { createdAt: "asc" } | { id: "asc" };
    select: { id: true; email: true; name: true; image: true };
  }): Promise<
    {
      readonly id: string;
      readonly email: string | null;
      readonly name: string | null;
      readonly image: string | null;
    }[]
  >;
}

/**
 * Whom the sign-in for development offers: the first twenty users, which are
 * those of an app's seed. It's what `defineApp`'s `"demo"` shows without
 * `demoUsers` of the app's own.
 *
 * @example
 * mock({ listUsers: () => listDemoUsers(prisma) });
 */
export async function listDemoUsers(prisma: {
  readonly user: UserTable<(typeof USER_COLUMNS)["demoUsers"][number]>;
}): Promise<MockOAuthUser[]> {
  const isDated = prismaSchemaOf(prisma)?.field("user", "createdAt") !== undefined;
  const users = await (prisma.user as unknown as DevRows).findMany({
    take: DEMO_USERS,
    orderBy: isDated ? { createdAt: "asc" } : { id: "asc" },
    select: { id: true, email: true, name: true, image: true },
  });
  // The demo signs in by address, so nobody without one is offered
  return users.flatMap(({ id, email, name, image }) =>
    email === null ? [] : [{ id, email, name: name ?? email, picture: image }],
  );
}

/** Who a user is for the app, or `null` to refuse them. */
type LoadPrincipal<P extends Principal> = (userId: string) => MaybePromise<P | null | undefined>;

/**
 * `socketAuth`'s `devCredentials` over the table `User`: a socket is whom it
 * says by an id alone, when there is such a user. `loadPrincipal` says who
 * that is, as after any other sign-in. Default: `{ userId, kind: "user" }`.
 *
 * `socketAuth` takes it in development and in tests only. Hand it in behind a
 * setting of the app's own beside that, as `defineApp` does with
 * `ENABLE_DEV_CREDENTIALS`.
 */
export function prismaDevCredentials<P extends Principal>(
  prisma: { readonly user: UserTable<"id"> },
  loadPrincipal: LoadPrincipal<P>,
): DevCredentials<P>;
export function prismaDevCredentials(
  prisma: { readonly user: UserTable<"id"> },
  loadPrincipal?: LoadPrincipal<Principal>,
): DevCredentials<Principal>;
export function prismaDevCredentials(
  prisma: { readonly user: UserTable<"id"> },
  loadPrincipal: LoadPrincipal<Principal> = (userId) => ({ userId, kind: "user" }),
): DevCredentials<Principal> {
  return async (userId) => {
    const rows = prisma.user as unknown as DevRows;
    const user = await rows.findUnique({ where: { id: userId }, select: { id: true } });
    return user === null ? null : await loadPrincipal(userId);
  };
}
