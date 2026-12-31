// The parts of a sign-in that an app leaves to quickdraw, over the tables of
// its own Prisma schema: where sessions are, who somebody is, what they may
// do, and the two sign-ins for development. The quickdraw template had each of
// them in a file (`apps/api/src/auth`), and every app copied them.
//
// `start`, `build`, `startMcp` and `testServer` all ask here, so an agent and
// a test have the very sign-in that the server has.

import type { Logger } from "../../contract/logger";
import { listDemoUsers, prismaDevCredentials } from "../auth/devUsers";
import { createGrantsLoader } from "../auth/grants";
import { prismaSessions } from "../auth/prismaSessions";
import type { SessionTable, SignInDatabase, USER, UserTable } from "../auth/tables";
import { upsertOAuthUser } from "../auth/users";
import { signInOver, type AnyDefined, type AppDatabase } from "./app";
import { Refusal } from "./refusal";
import type { GivenSignIn, SignIn } from "./signIn";
import { tableProblems, type ManagedPart } from "./signInTables";

/** A database with the tables of a sign-in, once `tableProblems` has nothing to say about it. */
interface SignInTables {
  readonly db: SignInDatabase;
  readonly prisma: { readonly user: UserTable<keyof typeof USER>; readonly session: SessionTable };
}

/** What an app said of its sign-in that can't be meant. Its types refuse it too. */
function contradictions({ grants, grantsIn, onLogin, onNewUser }: GivenSignIn): string[] {
  return [
    grantsIn !== undefined && grants === undefined
      ? "signIn.grantsIn says where the app's own grants are stored, and signIn has no grants"
      : null,
    onNewUser !== undefined && onLogin !== undefined
      ? "signIn.onNewUser is asked by quickdraw's own onLogin, and signIn has another one"
      : null,
  ].filter((problem) => problem !== null);
}

function partsLeftOut(given: GivenSignIn): ManagedPart[] {
  const left: ManagedPart[] = (["sessions", "onLogin", "grants"] as const).filter(
    (part) => given[part] === undefined,
  );
  if (given.demoUsers === undefined && given.with.includes("demo")) {
    left.push("demoUsers");
  }
  return left;
}

/** `onLogin`, for those whom `allow` lets in. */
function onlyAllowed(
  allow: NonNullable<GivenSignIn["allow"]>,
  onLogin: SignIn["onLogin"],
): SignIn["onLogin"] {
  return async (profile, provider) => {
    // Whoever is let in by an address must have it, and not only have typed it in
    const known = profile.emailVerified === true ? profile : { ...profile, email: null };
    const isAllowed: unknown = await allow(known, provider);
    return isAllowed === true ? await onLogin(profile, provider) : null;
  };
}

/**
 * What an app says of its sign-in, with every part that it leaves out. Those
 * work on `User`, `Account` and `Session` in `database`: throws a
 * {@link Refusal} with all that is missing there. An app that says them all
 * itself is asked for no table.
 */
export function resolveSignIn(
  { qd, definition }: AnyDefined,
  database: AppDatabase,
  logger: Logger,
  given: GivenSignIn = signInOver(definition, database),
): SignIn {
  const left = partsLeftOut(given);
  const problems = [...contradictions(given), ...tableProblems(left, database)];
  if (problems.length > 0) {
    throw new Refusal(problems);
  }
  const { allow, onNewUser, devCredentials, ...own } = given;
  const { db, prisma } = database as unknown as SignInTables;
  const {
    sessions = prismaSessions(prisma),
    onLogin = (profile, provider) =>
      qd.run(() => upsertOAuthUser(db, profile, provider, { onNewUser, logger })),
    grants = createGrantsLoader({
      prisma,
      serviceNames: () => definition.services.map(({ name }) => name),
      logger,
    }),
    demoUsers = left.includes("demoUsers") ? () => listDemoUsers(prisma) : undefined,
    loadPrincipal,
  } = own;
  // An app that knows its people itself says itself whom an id alone may be
  const byId =
    left.includes("onLogin") && prisma !== undefined
      ? prismaDevCredentials(prisma, loadPrincipal)
      : undefined;
  return {
    ...own,
    sessions,
    onLogin: allow === undefined ? onLogin : onlyAllowed(allow, onLogin),
    grants,
    demoUsers,
    devCredentials: devCredentials ?? byId,
  };
}
