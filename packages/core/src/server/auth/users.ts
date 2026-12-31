// Who somebody is that a provider signs in. `upsertOAuthUser` finds their row
// in `User`, or makes one, and keeps the provider's account beside it in
// `Account`. A mistake in here lets the wrong person in, so each rule has its
// reason beside it and a test (`users.test.ts`). The quickdraw template had
// all of it in `apps/api/src/auth/users.ts`.

import { safeImageUrl } from "../../utils/safeImageUrl";
import { guardLogger, type Logger } from "../observability/guardLogger";
import { isTaken } from "../pipeline/errors";
import type { MaybePromise } from "../types";
import { encrypt } from "../utils/encryption";
import { holderOf, KNOWN, plainAddress, verifiedAddress, type KnownUser } from "./addresses";
import { developmentSignInsAllowed } from "./devSignIns";
import { withFreeName } from "./freeName";
import type { AuthProfile } from "./routes/providers";
import type { NewAccount, NewUser, SignInDatabase } from "./tables";

const ID = { id: true } as const;

type Tokens = Pick<NewAccount, "accessToken" | "expiresAt"> &
  Partial<Pick<NewAccount, "refreshToken" | "tokenType" | "scope">>;

/** The calls to `User`. `SignInDatabase` is what an app's client is held against. */
export interface UserRows {
  findUnique(args: { where: { id: string }; select: typeof KNOWN }): Promise<KnownUser | null>;
  create(args: { data: NewUser; select: typeof ID }): Promise<{ readonly id: string }>;
  update(args: {
    where: { id: string };
    data: { email: string; emailVerified: true };
    select: typeof ID;
  }): Promise<unknown>;
}

/** The calls to `Account`. */
export interface AccountRows {
  findFirst(args: {
    where: { provider: string; providerAccountId: string } | { userId: string };
    select: { userId: true };
  }): Promise<{ readonly userId: string } | null>;
  create(args: {
    data: Tokens & Pick<NewAccount, "userId" | "provider" | "providerAccountId">;
    select: typeof ID;
  }): Promise<unknown>;
  updateMany(args: {
    where: { provider: string; providerAccountId: string };
    data: Tokens;
  }): Promise<unknown>;
}

interface Rows {
  readonly user: UserRows;
  readonly account: AccountRows;
  $transaction<R>(work: (tx: Rows) => Promise<R>): Promise<R>;
}

/** Options of {@link upsertOAuthUser}. */
export interface UpsertOAuthUserOptions<Db = unknown> {
  /**
   * What somebody new starts with. It runs right after their row was made, in
   * the same transaction: write through `tx`, and when it fails, nothing of
   * them is stored. A try that is undone runs again, so do nothing in here
   * that a transaction can't take back.
   */
  readonly onNewUser?: (user: { readonly id: string }, tx: Db) => MaybePromise<unknown>;
  /** Default: the console. */
  readonly logger?: Logger;
}

/** One sign-in, as the rules below look at it. */
interface Attempt {
  readonly db: SignInDatabase;
  /** The same, by the calls that are made to it. */
  readonly rows: Rows;
  readonly account: { readonly provider: string; readonly providerAccountId: string };
  readonly tokens: Tokens;
  readonly name: string | null;
  readonly image: string | null;
  /**
   * The address, when the provider has verified it, in its one spelling. Any
   * other is never stored, looked for or held against `ADMIN_EMAILS`: anybody
   * can type in somebody else's.
   */
  readonly verified: string | null;
  /** What stands in for an address that nobody has verified. No provider verifies one of `.local`. */
  readonly placeholder: string;
  readonly onNewUser: UpsertOAuthUserOptions["onNewUser"];
  readonly logger: Logger;
}

/**
 * A provider's token as it's stored: encrypted with `ENCRYPTION_KEY`. Without
 * a key it's stored as it is in development and in tests. Anywhere else
 * `encrypt` throws then, and nobody signs in.
 */
function storedToken(token: string | null | undefined): string | null {
  if (token === null || token === undefined || token === "") {
    return null;
  }
  const hasKey = (process.env.ENCRYPTION_KEY ?? "") !== "";
  return hasKey || !developmentSignInsAllowed() ? encrypt(token) : token;
}

/** The largest number that `Int` holds: the 19th of January 2038, as a time. */
const MAX_INT = 2 ** 31 - 1;

/** What a provider handed out, as `Account` stores it. What it left out stays as it was. */
function storedTokens(tokens: AuthProfile["tokens"]): Tokens {
  // Some providers write the number as a text
  const lasts = Number(tokens.expires_in ?? 0);
  return {
    accessToken: storedToken(tokens.access_token),
    refreshToken: storedToken(tokens.refresh_token) ?? undefined,
    expiresAt: lasts > 0 ? Math.min(Math.floor(Date.now() / 1000 + lasts), MAX_INT) : null,
    tokenType: tokens.token_type,
    scope: tokens.scope,
  };
}

/** `profile`, read by the rules above. Throws for one that names no account. */
function attemptOf(
  db: SignInDatabase,
  { providerAccountId, ...profile }: Omit<AuthProfile, "raw">,
  provider: string,
  { onNewUser, logger }: UpsertOAuthUserOptions,
): Attempt {
  for (const id of [provider, providerAccountId] as unknown[]) {
    if (typeof id !== "string" || id === "") {
      // Prisma takes `undefined` in a filter for no filter at all, and would find somebody else
      throw new TypeError(
        `upsertOAuthUser: a sign-in needs its provider's name and the id it has there, both a text, not ${JSON.stringify(id)}`,
      );
    }
  }
  const { name, image, tokens } = profile;
  return {
    db,
    rows: db as unknown as Rows,
    account: { provider, providerAccountId },
    tokens: storedTokens(tokens),
    name: (name ?? "").trim() === "" ? null : name,
    image: safeImageUrl(image),
    verified: verifiedAddress(profile),
    placeholder: `${providerAccountId}@${provider}.local`,
    onNewUser,
    logger: guardLogger(logger),
  };
}

/** The user whose account this is, or `null` for one that nobody has signed in with yet. */
async function ownerOf({ rows, account }: Attempt): Promise<KnownUser | null> {
  const found = await rows.account.findFirst({ where: account, select: { userId: true } });
  return found && (await rows.user.findUnique({ where: { id: found.userId }, select: KNOWN }));
}

/**
 * What a row says from now on whose address its provider has verified. Always
 * both in one write: since the row was read, somebody may have given it another
 * address, and that one nobody has verified.
 */
const verifiedAs = (email: string) => ({ email, emailVerified: true }) as const;

/**
 * Since somebody we know was here last, their provider may have verified an
 * address of theirs. When it's the one that we have, it counts as verified from
 * now on. A placeholder gives way to it, unless another user has it. Any other
 * address that we have of them stays, and none ever becomes unverified here.
 */
async function noteVerified(
  attempt: Attempt,
  { id, email, emailVerified }: KnownUser,
): Promise<void> {
  const { db, rows, verified, placeholder } = attempt;
  const isTheirs = email !== null && plainAddress(email) === verified;
  const isOpen = email === null || email === placeholder;
  if (verified === null || (isTheirs ? emailVerified === true : !isOpen)) {
    return;
  }
  const holder = await holderOf(db, verified);
  const isShared = holder !== null && holder.id !== id;
  if (isShared && !isTheirs) {
    return;
  }
  try {
    // Another user has their address too, in other letters: then each row keeps its own
    const data = verifiedAs(isShared && isTheirs ? email : verified);
    await rows.user.update({ where: { id }, data, select: ID });
  } catch (error) {
    // Somebody else was given the address since: the row stays as it is
    if (!isTaken(error)) {
      throw error;
    }
  }
}

/** Makes a user with the address that their provider has verified, or with the placeholder. */
async function createUser(attempt: Attempt): Promise<string> {
  const { db, rows, account, tokens, name, image, verified, onNewUser, logger } = attempt;
  const email = verified ?? attempt.placeholder;
  // Each row through its own table: a write inside another one's `data` isn't tracked
  const create = (own: string | null): Promise<string> =>
    rows.$transaction(async (tx) => {
      const { id } = await tx.user.create({
        data: { email, emailVerified: verified !== null, name: own, image },
        select: ID,
      });
      await tx.account.create({ data: { ...account, ...tokens, userId: id }, select: ID });
      await onNewUser?.({ id }, tx);
      return id;
    });
  const id = name === null ? await create(null) : await withFreeName(db, name, create);
  logger.info("Made a user at their first sign-in", {
    category: "quickdraw.auth",
    provider: account.provider,
    userId: id,
    emailVerified: verified !== null,
  });
  return id;
}

/**
 * Whether somebody signs in to `holder` whose address nobody has verified. They
 * may only have typed it in, to wait for its owner, who would then land in a
 * user that somebody else has a key to.
 */
async function isSquatted({ rows }: Attempt, holder: KnownUser, email: string): Promise<boolean> {
  if (holder.emailVerified === true) {
    return false;
  }
  const other = await rows.account.findFirst({
    where: { userId: holder.id },
    select: { userId: true },
  });
  if (other === null) {
    return false;
  }
  // It may be the owner's own, from another tab or another provider, stored since `holder` was
  // read. Such a one is stored together with the verification, so the row says it by now
  const now = await rows.user.findUnique({ where: { id: holder.id }, select: KNOWN });
  return now?.emailVerified !== true || plainAddress(now.email ?? "") !== email;
}

/**
 * Gives `holder` this account too: their address is the one that its provider
 * has verified. They are somebody who was there before (seeded, or invited),
 * or who signs in with a second provider. A squatter is refused the owner
 * ({@link isSquatted}).
 */
async function link(attempt: Attempt, holder: KnownUser, email: string): Promise<string | null> {
  const { rows, account, tokens, logger } = attempt;
  const about = {
    category: "quickdraw.auth",
    provider: account.provider,
    userId: holder.id,
  };
  if (await isSquatted(attempt, holder, email)) {
    logger.warn(
      "Refused a sign-in: another account signs in to the user with its address, which nobody had verified for them",
      about,
    );
    return null;
  }
  await rows.$transaction(async (tx) => {
    // The user first: whoever stores an account holds on to their row, and two who did, and then
    // both gave it another spelling, would wait for each other
    if (holder.emailVerified !== true) {
      await tx.user.update({ where: { id: holder.id }, data: verifiedAs(email), select: ID });
    }
    await tx.account.create({ data: { ...account, ...tokens, userId: holder.id }, select: ID });
  });
  logger.info("Linked a provider's account to a user", about);
  return holder.id;
}

/** One go at it. Another sign-in that is faster takes the address or the account, and this throws. */
async function findOrCreate(attempt: Attempt): Promise<string | null> {
  const { db, rows, account, tokens, verified } = attempt;
  const known = await ownerOf(attempt);
  if (known !== null) {
    // This account alone: they may have others with the provider
    await rows.account.updateMany({ where: account, data: tokens });
    await noteVerified(attempt, known);
    return known.id;
  }
  if (verified === null) {
    return await createUser(attempt);
  }
  const holder = await holderOf(db, verified);
  return holder === null ? await createUser(attempt) : await link(attempt, holder, verified);
}

/**
 * How often a sign-in begins. Somebody else's can take two things from it that
 * weren't taken when it looked, the address and the account, one after the
 * other. The next try finds what was taken, so the third one finds both.
 */
const TRIES = 3;

/**
 * Finds or makes the user whom `profile` signs in, stores the provider's
 * tokens in `Account`, and resolves with the user's id, or with `null` to
 * refuse them. It is the `onLogin` of `createAuthRoutes`, and what `defineApp`
 * does without one of the app's own.
 *
 * - An account that has signed in before is the same user, whatever its
 *   address or its name is by now.
 * - An address counts only when the provider has verified it. Without one, a
 *   new user gets `<id>@<provider>.local`, until their provider verifies one.
 * - It's stored in small letters, and finds a row that has it in others.
 * - A verified address leads to the user who has it: somebody seeded or
 *   invited, or one who signs in with a second provider. It's refused when
 *   nobody has verified that address and somebody signs in to that user
 *   already, who may have typed it in to wait for its owner.
 * - A new user whose name is taken begins with a tag: `"Alex#4821"`
 *   (`withFreeName`). No later sign-in changes a name or a picture.
 * - Tokens are encrypted with `ENCRYPTION_KEY`. Without one they are stored as
 *   they are in development and in tests, and anywhere else nobody signs in.
 * - Somebody new who signs in twice in one moment, in two tabs, is one user.
 *   The second one is refused the address or the account, begins again, and
 *   finds what the first one has stored.
 *
 * Give it the tracked client, inside `qd.run`: then pages that show the user
 * hear what a sign-in changes.
 *
 * @example
 * onLogin: (profile, provider) => qd.run(() => upsertOAuthUser(db, profile, provider)),
 */
export async function upsertOAuthUser<Db extends SignInDatabase>(
  db: Db,
  profile: Omit<AuthProfile, "raw">,
  provider: string,
  options: UpsertOAuthUserOptions<Db> = {},
): Promise<string | null> {
  const attempt = attemptOf(db, profile, provider, options as UpsertOAuthUserOptions);
  for (let left = TRIES - 1; ; left -= 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- once more only when something was taken
      return await findOrCreate(attempt);
    } catch (error) {
      if (left === 0 || !isTaken(error)) {
        throw error;
      }
    }
  }
}
