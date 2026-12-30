// How one signs in to an app that `defineApp` made: what the app says of it
// (`SignIn`), and what quickdraw makes of that, namely the auth routes for
// Express and `createServer`'s `auth`. The template had it in
// `apps/api/src/auth/index.ts`.

import type { Logger } from "../../contract/logger";
import {
  createAuthRoutes,
  discord,
  github,
  google,
  mock,
  socketAuth,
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
import type { ServerAuth } from "../transports/auth";
import type { MaybePromise, Principal, PrincipalOf, QuickdrawTypes, ServiceGrants } from "../types";
import { grantsSourceOf } from "./app";
import { apiUrl, isDevelopmentEnv, jwtSecretFromEnv, localApiUrl } from "./settings";

/** The sign-ins whose two keys are settings. */
type HostedSignIn = "google" | "discord" | "github";

/** One way to sign in: a name that quickdraw knows, or a provider as `createAuthRoutes` takes it. */
type WayToSignIn = HostedSignIn | "demo" | AuthProvider;

interface SignInParts<P extends Principal> {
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
  /** Where sessions are stored. */
  readonly sessions: SessionStore;
  /** Who somebody is in this app: their id, or `null` to refuse them. */
  readonly onLogin: AuthRoutesOptions["onLogin"];
  /** What somebody may do in each service. It's asked again whenever their stored grants change. */
  readonly grants: (userId: string) => MaybePromise<ServiceGrants>;
  /**
   * Where the grants are stored, in a row whose id is the user's. Default:
   * `{ model: "user", column: "serviceAccess" }`.
   */
  readonly grantsIn?: { readonly model: string; readonly column: string };
  /** Who `"demo"` shows. */
  readonly demoUsers?: () => Promise<MockOAuthUser[]>;
  /**
   * Somebody by their id alone, or `null`: for tools on a developer's machine.
   * It's only asked with `ENABLE_DEV_CREDENTIALS=true`, in development and in
   * tests.
   */
  readonly devCredentials?: DevCredentials<P>;
  /** Where a sign-in ends, in the web app. Default: `/auth/callback`. */
  readonly successPath?: string;
  /** Where one ends that failed, with `?error=`. Default: `/auth/login`. */
  readonly errorPath?: string;
}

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
 * (`initQuickdraw<T>()`).
 *
 * @example
 * export const signIn = ({ db, prisma }: typeof database): SignIn<AppTypes> => ({
 *   with: ["google", "discord", "demo"],
 *   sessions: prismaSessions(prisma),
 *   onLogin: (profile, provider) => qd.run(() => upsertUser(db, profile, provider)),
 *   grants: (userId) => grantsOf(prisma, userId),
 *   demoUsers: () => listDemoUsers(prisma),
 * });
 */
export type SignIn<T extends QuickdrawTypes = QuickdrawTypes> = SignInParts<PrincipalOf<T>> &
  LoadPrincipal<PrincipalOf<T>>;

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
  { with: named }: Pick<SignIn, "with">,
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
  settings: Pick<AuthRoutesOptions, "allowedOrigins" | "onRevoke"> & { readonly logger: Logger },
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
