// The one spelling of an address, and who has it: a sign-in finds people by it.
// Each provider has it as somebody typed it in there, `Ada@Example.com` at one
// and `ada@example.com` at the other. That's one mailbox, so it's one person here.

import { prismaSchemaOf } from "../../prisma/schemaText";
import type { AuthProfile } from "./routes/providers";
import type { UserTable } from "./tables";

/**
 * `address` as it's stored and compared: in small letters, without spaces
 * around it.
 *
 * The Kelvin sign (U+212A) stays as it is. Of all characters that aren't
 * plain letters, it's the one whose small letter is: a `k`. With it, somebody
 * else's mailbox would be `kate@example.com`.
 */
export function plainAddress(address: string): string {
  return address.trim().replaceAll(/[^\u212A]+/gu, (text) => text.toLowerCase());
}

/**
 * The address that a provider has verified, as it's stored, or `null`. Any
 * other counts for nothing: anybody can type in somebody else's.
 *
 * `allow` is told this one, and `upsertOAuthUser` stores it and looks for it.
 * So nobody is let in for another address than the one they get.
 */
export function verifiedAddress(
  profile: Pick<AuthProfile, "email" | "emailVerified">,
): string | null {
  // As a provider of the app's own may have it
  const { email, emailVerified }: { readonly email: unknown; readonly emailVerified: unknown } =
    profile;
  // Only `true`: some providers write `"false"`, which isn't empty. And only a text: with none,
  // Prisma would keep the address that is stored, and it would count as verified
  const address = emailVerified === true && typeof email === "string" ? plainAddress(email) : "";
  return address === "" ? null : address;
}

/** A user, as far as a sign-in has to know them. */
export interface KnownUser {
  readonly id: string;
  readonly email: string | null;
  readonly emailVerified: boolean | null;
}

export const KNOWN = { id: true, email: true, emailVerified: true } as const;

/** The one call to `User`. `UserTable` is what an app's client is held against. */
export interface AddressRows {
  findMany(args: {
    where: { email: { in: string[]; mode?: "insensitive" } };
    select: typeof KNOWN;
    orderBy: [{ emailVerified: "desc" }, { id: "asc" }];
    take: number;
  }): Promise<KnownUser[]>;
}

/**
 * Where Prisma can be told that capitals don't matter. Any other database
 * knows that by its collation, or not at all (SQLite), and refuses to be told.
 */
const TOLD_OF_CAPITALS: ReadonlySet<string> = new Set([
  "postgresql",
  "postgres",
  "cockroachdb",
  "mongodb",
]);

/** How many rows are read for one address. Only one has it, unless it was stored in several spellings. */
const SPELLINGS = 20;

/**
 * The user who has `address`, a {@link plainAddress}, or `null`. Their row may
 * have it in other letters: the app's seed or a form of its own wrote it, or an
 * earlier version stored it as it came. And several rows may have it, since two
 * spellings were two users then. It's the one that a provider has verified, else
 * the one that spells it like this.
 */
export async function holderOf(
  db: { readonly user: UserTable<keyof typeof KNOWN> },
  address: string,
): Promise<KnownUser | null> {
  const isTold = TOLD_OF_CAPITALS.has(prismaSchemaOf(db)?.provider ?? "postgresql");
  const found = await (db.user as unknown as AddressRows).findMany({
    // Never `equals`: Prisma makes ILIKE of it, where `_` is any letter, and `j_hn@` would be John
    where: { email: { in: [address], ...(isTold && { mode: "insensitive" }) } },
    select: KNOWN,
    orderBy: [{ emailVerified: "desc" }, { id: "asc" }],
    take: SPELLINGS,
  });
  // Which letters are the same to the database is its own matter. Here `plainAddress` says it
  const holders = found.filter(({ email }) => email !== null && plainAddress(email) === address);
  return (
    holders.find(({ emailVerified }) => emailVerified === true) ??
    holders.find(({ email }) => email === address) ??
    holders[0] ??
    null
  );
}
