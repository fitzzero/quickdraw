import { QuickdrawError, type AccessLevel } from "@fitzzero/quickdraw-core";
import { defaultServiceAccess } from "@fitzzero/quickdraw-core/server/app";
import type { AuthProfile, MockOAuthUser } from "@fitzzero/quickdraw-core/server/auth";
import type { AppTypes } from "../quickdraw";

type Db = AppTypes["db"];

/** Finds or creates the user a provider's profile signs in; `null` refuses the sign-in. */
export async function upsertUser(db: Db, profile: AuthProfile): Promise<string | null> {
  if (profile.email === null || !profile.emailVerified) {
    return null;
  }
  const user = await db.user.upsert({
    where: { email: profile.email },
    create: { email: profile.email, name: profile.name ?? profile.email },
    update: {},
  });
  return user.id;
}

/** What a user may do in each service: what everybody may, and over it their own `User.serviceAccess`. */
export async function loadGrants(db: Db, userId: string): Promise<Record<string, AccessLevel>> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { serviceAccess: true } });
  const stored: unknown = user?.serviceAccess;
  const own = typeof stored === "object" && stored !== null ? stored : {};
  // SERVICE_DEFAULT_ACCESS: "taskService:Read"
  return { ...defaultServiceAccess(), ...(own as Record<string, AccessLevel>) };
}

/** The demo accounts that the sign-in for development offers. */
export async function listSeededUsers(db: Db): Promise<MockOAuthUser[]> {
  const users = await db.user.findMany({ where: { email: { endsWith: "@demo.test" } }, take: 20 });
  return users.map((user) => ({ id: user.id, email: user.email, name: user.name }));
}

/** Creates a guest from the request body `{ name }`. */
export async function createGuestUser(db: Db, input: unknown): Promise<string> {
  const name =
    typeof input === "object" && input !== null ? (input as { name?: unknown }).name : undefined;
  if (typeof name !== "string" || name.length === 0) {
    throw new QuickdrawError("VALIDATION", "A guest needs a name");
  }
  const user = await db.user.create({
    data: { name, email: `${crypto.randomUUID()}@guest.invalid` },
  });
  return user.id;
}
