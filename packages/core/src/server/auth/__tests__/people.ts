// The fixture of the tests that sign people in: a database with the tables of
// a sign-in, profiles as a provider reports them, and a sign-in as the auth
// routes make one.

import { afterAll, beforeAll, beforeEach } from "vitest";
import { createHarness, type Harness } from "../../../prisma/__tests__/harness";
import { schemaTextOf } from "../../../prisma/schemaText";
import { captureLogger, type CapturingLogger } from "../../__tests__/fixtures";
import type { WriteRecord } from "../../uow/types";
import type { AuthProfile } from "../routes/providers";
import { upsertOAuthUser, type UpsertOAuthUserOptions } from "../users";

/** What a provider reports of somebody. */
export type Profile = Omit<AuthProfile, "raw">;

/** Somebody at a provider, without a name or a picture. `more` says the rest. */
export function profileOf(
  providerAccountId: string,
  email: string | null,
  emailVerified: boolean,
  more: Partial<Profile> = {},
): Profile {
  return {
    providerAccountId,
    email,
    emailVerified,
    name: null,
    image: null,
    tokens: { access_token: "access", token_type: "Bearer" },
    ...more,
  };
}

/** What a user's row says of them, in these tests. */
const SHOWN = {
  id: true,
  email: true,
  emailVerified: true,
  name: true,
  image: true,
  accounts: { select: { provider: true }, orderBy: { provider: "asc" } },
} as const;

/** Somebody as they are stored, with the providers they can sign in with. */
export interface Person {
  readonly id: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly name: string | null;
  readonly image: string | null;
  readonly providers: readonly string[];
}

/** Call once per test file: a database of its own, empty before each test. */
export function people() {
  let harness: Harness | undefined;
  let logger = captureLogger();
  beforeAll(async () => {
    harness = await createHarness();
  }, 60_000);
  afterAll(async () => {
    await harness?.close();
  });
  beforeEach(async () => {
    await harness?.database.reset();
    logger = captureLogger();
  });

  const h = (): Harness => {
    if (harness === undefined) {
      throw new Error("the database opens before the first test");
    }
    return harness;
  };
  type Options = UpsertOAuthUserOptions<Harness["db"]>;
  /** Signs in, and gives what the pages hear of it too. */
  const signInTold = async (
    profile: Profile,
    provider: string,
    options: Options = {},
  ): Promise<{ readonly id: string | null; readonly writes: readonly WriteRecord[] }> => {
    const { value, writes } = await h().inUnit(() =>
      upsertOAuthUser(h().db, profile, provider, { logger, ...options }),
    );
    return { id: value, writes };
  };
  const person = async (id: string): Promise<Person> => {
    const { accounts, ...row } = await h().prisma.user.findUniqueOrThrow({
      where: { id },
      select: SHOWN,
    });
    return { ...row, providers: accounts.map(({ provider }) => provider) };
  };
  return {
    h,
    logger: (): CapturingLogger => logger,
    signInTold,
    /** Signs in as the routes do, in a unit of work: the user's id, or `null` when it's refused. */
    signIn: async (profile: Profile, provider: string, options?: Options) =>
      (await signInTold(profile, provider, options)).id,
    /** Signs in, and gives them as they are stored then. */
    signedIn: async (profile: Profile, provider: string, options?: Options): Promise<Person> => {
      const { id } = await signInTold(profile, provider, options);
      if (id === null) {
        throw new Error("the sign-in was refused");
      }
      return await person(id);
    },
    person,
    /** How many rows each table of a sign-in has. */
    counts: async () => {
      const { user, account, session } = h().prisma;
      const [users, accounts, sessions] = await Promise.all([
        user.count(),
        account.count(),
        session.count(),
      ]);
      return { users, accounts, sessions };
    },
  };
}

/**
 * `client`, in an app whose Prisma schema is another one: its text is what
 * `edit` makes of it. The database stays as it is.
 */
export function withSchemaText<C extends object>(client: C, edit: (text: string) => string): C {
  const text = edit(schemaTextOf(client) ?? "");
  return new Proxy(client, {
    get: (target, name) =>
      name === "_engineConfig" ? { inlineSchema: text } : (Reflect.get(target, name) as unknown),
  });
}
