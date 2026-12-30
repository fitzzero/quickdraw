import type { SignIn } from "@fitzzero/quickdraw-core/server/app";
import { createMemorySessionStore } from "@fitzzero/quickdraw-core/server/auth";
import type * as database from "@project/db";
import { qd, type AppTypes } from "../quickdraw";
import { listSeededUsers, loadGrants, upsertUser } from "./users";

/** How one signs in, over whatever database it's handed: a test's own, too. */
export const signIn = ({ db }: typeof database): SignIn<AppTypes> => ({
  // in the order in which a page lists them, each once its keys are set; the demo is for development
  with: ["google", "github", "demo"],
  // in production, a store over the database (see the auth routes kit)
  sessions: createMemorySessionStore(),
  // the user's id, or null to refuse
  onLogin: (profile) => qd.run(() => upsertUser(db, profile)),
  // what a user may do in each service
  grants: (userId) => loadGrants(db, userId),
  // whom the demo shows
  demoUsers: () => listSeededUsers(db),
});
