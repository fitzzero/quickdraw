// Somebody signed in, without a way to sign in: their session and who they
// are, as the app's own sign-in would have them.

import { definedBy, signInOver, type AppDatabase } from "../../server/app/app";
import { issueSession, type SessionKeys } from "../../server/auth/routes/tokens";
import type { Principal } from "../../server/types";

/** The session cookie's value for `userId`, as a finished sign-in sets it. */
export async function sessionToken(keys: SessionKeys, userId: string): Promise<string> {
  const { token } = await issueSession(keys, userId, { provider: "test" });
  return token;
}

/** Who `userId` is in `app`, once signed in. */
export async function principalOf(
  app: unknown,
  database: unknown,
  userId: string,
): Promise<Principal> {
  const { definition } = definedBy(app, "BrowserServer");
  const { loadPrincipal } = signInOver(definition, database as AppDatabase);
  if (loadPrincipal === undefined) {
    return { userId, kind: "user" } as Principal;
  }
  const principal = await loadPrincipal(userId);
  if (principal === null) {
    throw new Error(`The app lets nobody in as "${userId}": its loadPrincipal gives null`);
  }
  return principal;
}
