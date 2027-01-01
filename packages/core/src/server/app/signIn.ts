// How one signs in to an app that `defineApp` made: what the app says of it
// (`SignIn`), and what quickdraw makes of that, namely the auth routes for
// Express and `createServer`'s `auth`. The template had it in
// `apps/api/src/auth/index.ts`. What an app may leave out is made in
// `managedSignIn.ts`.

import type { Logger } from "../../contract/logger";
import {
  createAuthRoutes,
  discord,
  github,
  google,
  mock,
  socketAuth,
  type AuthProfile,
  type AuthProvider,
  type AuthRoutes,
  type AuthRoutesOptions,
  type DevCredentials,
  type MockOAuthUser,
  type OAuthSignInProvider,
  type OptionalClientOptions,
  type SessionKeys,
  type SessionStore,
} from "../auth";
import type { SessionTable, SignInDatabase, USER_COLUMNS, UserTable } from "../auth/tables";
import type { ServerAuth } from "../transports/auth";
import type {
  DbOf,
  MaybePromise,
  Principal,
  PrincipalOf,
  QuickdrawTypes,
  ServiceGrants,
} from "../types";
import { grantsSourceOf } from "./app";
import { apiUrl, isDevelopmentEnv, jwtSecretFromEnv, localApiUrl } from "./settings";

/** The sign-ins whose two keys are settings. */
type HostedSignIn = "google" | "discord" | "github";

/** One way to sign in: a name that quickdraw knows, or a provider as `createAuthRoutes` takes it. */
type WayToSignIn = HostedSignIn | "demo" | AuthProvider;

/** What every app can say of its sign-in, whatever its database is. */
interface SignInParts {
  /**
   * The ways to sign in, in the order in which a page lists them.
   *
   * - `"google"`, `"discord"` and `"github"` have their keys from the settings
   *   (`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, and so on). One without
   *   its keys isn't offered.
   * - `"demo"` shows `demoUsers`, and whoever clicks one is signed in. It's
   *   only there with `ENABLE_MOCK_OAUTH=true`, in development and in tests.
   * - Anything else that `createAuthRoutes` takes, such as `guest(…)`.
   */
  readonly with: readonly WayToSignIn[];
  /**
   * Who may sign in: asked at each sign-in, before anybody is looked for or
   * stored. Whoever gets anything but `true` lands on `errorPath` with
   * `?error=denied`. Without it, everybody may who has an account there.
   *
   * `profile.email` is `null` unless the provider has verified it, since
   * anybody can type in somebody else's. It's in small letters, as it's stored.
   * A guest has no profile, and isn't asked about. Whoever is signed in already
   * stays so.
   *
   * @example
   * allow: ({ email }) => email?.endsWith("@example.com") ?? false,
   */
  readonly allow?: (profile: AuthProfile, provider: string) => MaybePromise<boolean>;
  /**
   * Called once somebody signed out of a session (its id), or of all that they
   * have (`null`), after the pages of it were closed: for what else the app
   * keeps open with it. A failure is logged, and the sign-out stands.
   */
  readonly onRevoke?: AuthRoutesOptions["onRevoke"];
  /**
   * Who `"demo"` shows. Default: the first twenty users, in an app whose
   * Prisma schema has the table `User`.
   */
  readonly demoUsers?: () => Promise<MockOAuthUser[]>;
  /**
   * Where a sign-in ends, in the web app, when its `returnTo` names an origin
   * alone, is left out, or has more than 2,048 characters. One that names a
   * page ends on that page. Default: `/auth/callback`.
   */
  readonly successPath?: string;
  /** Where one ends that failed, with `?error=`. Default: `/auth/login`. */
  readonly errorPath?: string;
}

interface Sessions {
  /**
   * Where sessions are stored. Default: the table `Session` of the app's
   * Prisma schema (`prismaSessions`). When TypeScript asks for it, the schema
   * lacks that table or a column of it. The README lists them.
   */
  readonly sessions: SessionStore;
}

interface Login<P extends Principal> {
  /**
   * Who somebody is in this app: their id, or `null` to refuse them. Default:
   * their row in the table `User` of the app's Prisma schema, which their
   * first sign-in makes (`upsertOAuthUser`). When TypeScript asks for it, the
   * schema lacks `User`, `Account` or a column of them. The README lists them.
   */
  readonly onLogin: AuthRoutesOptions["onLogin"];
  /**
   * Somebody by their id alone, or `null`: for tools on a developer's machine.
   * It's only asked with `ENABLE_DEV_CREDENTIALS=true`, in development and in
   * tests.
   */
  readonly devCredentials?: DevCredentials<P>;
}

/** Without an `onLogin` of the app's own, everybody is in the table `User`. */
interface Newcomers<P extends Principal, Db> {
  readonly onLogin?: undefined;
  /**
   * What somebody new starts with. It runs right after their first sign-in made
   * their row, in the same transaction: write through `tx`, and when it fails,
   * nothing of them is stored and they aren't signed in. It may run again for
   * the same person after a try that was undone, so do nothing in here that a
   * transaction can't take back.
   *
   * @example
   * onNewUser: ({ id }, tx) => tx.list.create({ data: { title: "My first list", ownerId: id } }),
   */
  readonly onNewUser?: (user: { readonly id: string }, tx: Db) => MaybePromise<unknown>;
  /**
   * Somebody by their id alone, or `null`: for tools on a developer's machine.
   * It's only asked with `ENABLE_DEV_CREDENTIALS=true`, in development and in
   * tests. Default: anybody in `User`. `false` is nobody.
   */
  readonly devCredentials?: DevCredentials<P> | false;
}

interface Grants {
  /**
   * What somebody may do in each service. It's asked again whenever their
   * stored grants change. Default: `serviceAccess` in the table `User` of the
   * app's Prisma schema, over `SERVICE_DEFAULT_ACCESS`, and Admin in every
   * service for whoever has a verified address of `ADMIN_EMAILS`
   * (`createGrantsLoader`). When TypeScript asks for it, the schema lacks a
   * column of these. The README lists them.
   */
  readonly grants: (userId: string) => MaybePromise<ServiceGrants>;
  /**
   * Where the grants are stored, in a row whose id is the user's. Default:
   * `{ model: "user", column: "serviceAccess" }`.
   */
  readonly grantsIn?: { readonly model: string; readonly column: string };
}

/** Without `grants` of the app's own, they are where quickdraw keeps them. */
interface NoGrants {
  readonly grants?: undefined;
  readonly grantsIn?: undefined;
}

// Each part can be left out when the database `D` has the tables for it. With
// any other, and with one that nobody has said (`unknown`), it has to be there.

type SessionsOver<D> = D extends { readonly prisma: { readonly session: SessionTable } }
  ? Partial<Sessions>
  : Sessions;

type LoginOver<D, P extends Principal, Db> = D extends { readonly db: SignInDatabase }
  ? Login<P> | Newcomers<P, Db>
  : Login<P>;

type GrantsOver<D> = D extends {
  readonly prisma: { readonly user: UserTable<(typeof USER_COLUMNS)["grants"][number]> };
}
  ? Grants | NoGrants
  : Grants;

/** Who somebody is without a `loadPrincipal`. */
interface SignedIn {
  readonly userId: string;
  readonly kind: "user";
}

/** Who somebody is once signed in, or `null` to refuse them. */
type PrincipalOfUser<P extends Principal> = (userId: string) => MaybePromise<P | null>;

/** `loadPrincipal`, which an app has to give when its principal is more than {@link SignedIn}. */
type LoadPrincipal<P extends Principal> = SignedIn extends P
  ? {
      /** Who somebody is once signed in, or `null` to refuse them. Default: `{ userId, kind: "user" }`. */
      readonly loadPrincipal?: PrincipalOfUser<P>;
    }
  : {
      /** Who somebody is once signed in, or `null` to refuse them. */
      readonly loadPrincipal: PrincipalOfUser<P>;
    };

/**
 * How one signs in to an app, as `defineApp` takes it. `T` are the app's types
 * (`initQuickdraw<T>()`), and `D` is its database (`typeof database`).
 *
 * With the tables `User`, `Account` and `Session` in the app's Prisma schema
 * (the README lists their columns), it takes no more than the ways to sign in:
 * where sessions are, who somebody is and what they may do is there. Whichever
 * of these an app says itself is its own from then on. An app with another
 * database, or with other tables, says them all. So does a `SignIn<T>`
 * without its `D`.
 *
 * @example
 * signIn: {
 *   with: ["google", "discord", "github", "demo"],
 *   onNewUser: ({ id }, tx) => tx.list.create({ data: { title: "My first list", ownerId: id } }),
 * },
 *
 * @example
 * // All of it the app's own
 * export const signIn = ({ db }: typeof database): SignIn<AppTypes> => ({
 *   with: ["google", "discord"],
 *   sessions: sessionStore(db),
 *   onLogin: (profile, provider) => findOrCreateUser(db, profile, provider),
 *   grants: (userId) => grantsOf(db, userId),
 * });
 */
export type SignIn<T extends QuickdrawTypes = QuickdrawTypes, D = unknown> = SignInParts &
  SessionsOver<D> &
  LoginOver<D, PrincipalOf<T>, DbOf<T>> &
  GrantsOver<D> &
  LoadPrincipal<PrincipalOf<T>>;

/** The same of an app whose types nobody knows any more, whatever it leaves out. */
export type GivenSignIn = SignInParts &
  Partial<Sessions & Grants & Pick<Login<Principal>, "onLogin">> &
  Omit<Newcomers<Principal, unknown>, "onLogin"> &
  LoadPrincipal<Principal>;

const HOSTED: Readonly<
  Record<HostedSignIn, (keys: OptionalClientOptions) => OAuthSignInProvider | undefined>
> = {
  // Google gives a token that outlasts an hour only to whoever asks for it
  google: (keys) =>
    google.optional({ ...keys, params: { access_type: "offline", prompt: "consent" } }),
  discord: discord.optional,
  github: github.optional,
};

const isHosted = (way: unknown): way is HostedSignIn =>
  typeof way === "string" && Object.hasOwn(HOSTED, way);

/** The names of a sign-in's two settings. */
function settingsOf(id: HostedSignIn): readonly [id: string, secret: string] {
  const name = id.toUpperCase();
  return [`${name}_CLIENT_ID`, `${name}_CLIENT_SECRET`];
}

/**
 * What is wrong with the settings of `signIn`'s ways: a key without the other,
 * or not one key at all where there is no way without. `"demo"` is such a way
 * only in development and in tests, since nobody is offered it elsewhere.
 */
export function signInProblems(
  { with: named }: Pick<GivenSignIn, "with">,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const isSet = (name: string): boolean => (env[name] ?? "") !== "";
  const ways = isDevelopmentEnv(env) ? named : named.filter((way) => way !== "demo");
  if (ways.length === 0 && named.length > 0) {
    return ['Nobody could sign in: "demo" is only there in development and in tests'];
  }
  const pairs = ways.filter(isHosted).map(settingsOf);
  const halves = pairs.filter(([id, secret]) => isSet(id) !== isSet(secret));
  if (halves.length === 0 && pairs.length === ways.length && !pairs.flat().some(isSet)) {
    const wanted = pairs.map((pair) => pair.join(" and ")).join(", or ");
    return pairs.length === 0 ? [] : [`Nobody could sign in: it takes ${wanted}`];
  }
  return halves.map(([id, secret]) =>
    isSet(id) ? `${secret} is missing: ${id} is set` : `${id} is missing: ${secret} is set`,
  );
}

function providerOf(way: WayToSignIn, signIn: SignIn): AuthProvider | undefined {
  if (typeof way !== "string") {
    return way;
  }
  if (isHosted(way)) {
    const [id, secret] = settingsOf(way);
    return HOSTED[way]({ clientId: process.env[id], clientSecret: process.env[secret] });
  }
  if (way !== "demo") {
    throw new TypeError(
      `defineApp: signIn.with has ${JSON.stringify(way)}, and quickdraw knows "google", "discord", "github" and "demo"`,
    );
  }
  if (signIn.demoUsers === undefined) {
    throw new TypeError('defineApp: signIn.with has "demo", which shows demoUsers, and has none');
  }
  // It asks this very process who that was: API_URL may not lead there from inside a container
  return mock({ listUsers: signIn.demoUsers, internalUrl: localApiUrl() });
}

/** What a {@link SignIn} is to a server. */
export interface AppAuth {
  readonly keys: SessionKeys;
  /** The auth routes, for Express. */
  readonly routes: AuthRoutes;
  /** `createServer`'s `auth`. */
  readonly server: ServerAuth;
}

/** Makes the auth routes and `createServer`'s `auth` of what an app says of its sign-in. */
export function openSignIn(
  signIn: SignIn,
  settings: Pick<AuthRoutesOptions, "allowedOrigins" | "onRevoke" | "rateLimit"> & {
    readonly logger: Logger;
  },
): AppAuth {
  const { devCredentials, loadPrincipal } = signIn;
  const { allowedOrigins } = settings;
  const keys: SessionKeys = { sessions: signIn.sessions, jwtSecret: jwtSecretFromEnv() };
  const byIdAlone = process.env.ENABLE_DEV_CREDENTIALS === "true" && isDevelopmentEnv();
  return {
    keys,
    routes: createAuthRoutes({
      ...keys,
      ...settings,
      providers: signIn.with.map((way) => providerOf(way, signIn)),
      onLogin: signIn.onLogin,
      publicUrl: apiUrl(),
      successPath: signIn.successPath ?? "/auth/callback",
      errorPath: signIn.errorPath ?? "/auth/login",
    }),
    server: {
      authenticate: socketAuth({
        ...keys,
        allowedOrigins,
        ...(byIdAlone && devCredentials !== undefined && { devCredentials }),
        ...(loadPrincipal !== undefined && {
          loadPrincipal: (userId: string) => loadPrincipal(userId),
        }),
      }),
      loadServiceAccess: signIn.grants,
      serviceAccessSource: grantsSourceOf(signIn),
    },
  };
}
