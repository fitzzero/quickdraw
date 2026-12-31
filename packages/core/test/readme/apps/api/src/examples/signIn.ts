// The README's example of a sign-in that is the app's own in part.

import type * as database from "@project/db";
import type { AppTypes } from "../quickdraw";

/** The app's own: whom the company's directory knows by an address, and what they may do. */
declare const directory: {
  idOf(email: string): Promise<string | null>;
  grantsOf(userId: string): Promise<Record<string, "Read" | "Moderate" | "Admin">>;
};

// #region own
import { defaultServiceAccess, type SignIn } from "@fitzzero/quickdraw-core/server/app";

/** The company's directory knows who somebody is, and what they may do. The sessions are quickdraw's. */
export const signIn: SignIn<AppTypes, typeof database> = {
  with: ["google"],
  // their id, or null to refuse them; an address that isn't verified may be somebody else's
  onLogin: async ({ email, emailVerified }) =>
    email !== null && emailVerified ? await directory.idOf(email) : null,
  // what everybody may (SERVICE_DEFAULT_ACCESS), and over it their own
  grants: async (userId) => ({ ...defaultServiceAccess(), ...(await directory.grantsOf(userId)) }),
};
// #endregion
