// The tables that a sign-in keeps people in: `User`, `Account` and `Session`,
// as far as quickdraw reads and writes them. They are in the app's own Prisma
// schema, with its migrations and with whatever else it wants of them.
//
// What they need is said once, in the lists below, and asked twice. The types
// are made of them, so an app that lacks a column doesn't compile. And
// `defineApp` holds the schema against them as the app starts
// (`../app/managedSignIn.ts`), which also finds a key that isn't unique.
//
// Nothing here names a relation: an app calls its own as it likes.

// The type that the schema has to give each column. One with a `?` has to hold
// null, since that's stored when nobody knows the value. Any other may. Whoever
// only reads a column takes it either way.

export const USER = {
  id: "String",
  email: "String",
  emailVerified: "Boolean",
  name: "String?",
  image: "String?",
  serviceAccess: "Json",
} as const;

export const ACCOUNT = {
  id: "String",
  userId: "String",
  provider: "String",
  providerAccountId: "String",
  accessToken: "String?",
  refreshToken: "String?",
  expiresAt: "Int?",
  tokenType: "String?",
  scope: "String?",
} as const;

export const SESSION = {
  id: "String",
  userId: "String",
  provider: "String",
  expiresAt: "DateTime",
  userAgent: "String?",
  ip: "String?",
} as const;

/** The columns of `User` that each part of a sign-in reads or writes. */
export const USER_COLUMNS = {
  onLogin: ["id", "email", "emailVerified", "name", "image"],
  grants: ["id", "email", "emailVerified", "serviceAccess"],
  demoUsers: ["id", "email", "name", "image"],
} as const;

type TypeName<Type> = Type extends `${infer Name}?` ? Name : Type;

/** A table with `Columns`, as Prisma's client lists them: `prisma.session.fields`. */
interface Table<Columns> {
  readonly fields: {
    readonly [Name in keyof Columns]: { readonly typeName: TypeName<Columns[Name]> };
  };
}

/** A table in which a new row needs no more than `Row`: whatever else it has holds null, or a default. */
interface Fillable<Row> {
  readonly create: (args: {
    readonly data: Row;
    readonly select: { readonly id: true };
  }) => PromiseLike<{ readonly id: string }>;
}

/** Somebody new, as their first sign-in stores them. */
export interface NewUser {
  readonly email: string;
  readonly emailVerified: boolean;
  readonly name: string | null;
  readonly image: string | null;
}

/** Somebody's account at a provider, as a sign-in stores it. */
export interface NewAccount {
  readonly userId: string;
  readonly provider: string;
  readonly providerAccountId: string;
  readonly accessToken: string | null;
  readonly refreshToken: string | null;
  readonly expiresAt: number | null;
  readonly tokenType: string | null;
  readonly scope: string | null;
}

/** A session, as a sign-in stores it. */
export interface NewSession {
  readonly userId: string;
  readonly provider: string;
  readonly expiresAt: Date;
  readonly userAgent: string | null;
  readonly ip: string | null;
}

/** `User`, with these of its columns: `prisma.user`. */
export type UserTable<Name extends keyof typeof USER> = Table<Pick<typeof USER, Name>>;

/** `Account`, where the accounts at the sign-in providers are: `prisma.account`. */
export type AccountTable = Table<typeof ACCOUNT> & Fillable<NewAccount>;

/** `Session`, where it says who is signed in: `prisma.session`. */
export type SessionTable = Table<typeof SESSION> & Fillable<NewSession>;

/** What `upsertOAuthUser` works with: an app's client with `User`, `Account` and transactions. */
export interface SignInDatabase {
  readonly user: UserTable<(typeof USER_COLUMNS)["onLogin"][number]> & Fillable<NewUser>;
  readonly account: AccountTable;
  $transaction(...args: never[]): unknown;
}
