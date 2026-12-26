// GitHub's OAuth endpoints, user info and email list, for `github()`.
// GitHub's `/user` answers only the profile's public email (`null` when the
// user keeps their address private) and never says whether it is verified,
// so a verified address comes from `/user/emails`, which a token with the
// `user:email` (or `user`) scope may read. GitHub's REST API also asks every
// request for its media type and a `User-Agent`.

import { requestProvider, type OAuthProvider } from "./oauth";

/**
 * GitHub user information: what `GET https://api.github.com/user` answers,
 * in part.
 */
export interface GitHubUser {
  /** The account's numeric id, as a string. Unlike `login`, it never changes. */
  id: string;
  /** The username, which the user may change. */
  login: string;
  name: string | null;
  /**
   * The profile's public email: `null` when the user keeps it private.
   * GitHub does not say whether it is verified.
   */
  email: string | null;
  avatar_url: string | null;
}

/**
 * One of the user's email addresses, as
 * `GET https://api.github.com/user/emails` lists them.
 */
export interface GitHubEmail {
  email: string;
  /** The address GitHub sends to. */
  primary: boolean;
  /** Whether the user confirmed the address. */
  verified: boolean;
  /** `"public"`, `"private"`, or `null`. */
  visibility: string | null;
}

/** What GitHub's REST API asks of every request: its media type and a `User-Agent`. */
const GITHUB_API_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  Accept: "application/vnd.github+json",
  "User-Agent": "@fitzzero/quickdraw-core",
});

const GITHUB_EMAILS_URL = "https://api.github.com/user/emails";

/** A non-empty string, else `null`. */
function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** The account id GitHub answers (a number), as a string; `null` when there is none. */
function idOf(value: unknown): string | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? String(value)
    : textOf(value);
}

/**
 * GitHub OAuth provider configuration. `parseUserInfo` throws for user info
 * without an id or a login, so no sign-in maps to an account id such as
 * `"undefined"`.
 */
export const githubProvider: OAuthProvider<GitHubUser> = {
  name: "github",
  authorizationUrl: "https://github.com/login/oauth/authorize",
  tokenUrl: "https://github.com/login/oauth/access_token",
  userInfoUrl: "https://api.github.com/user",
  scopes: ["read:user", "user:email"],
  userInfoHeaders: GITHUB_API_HEADERS,

  parseUserInfo: (data: unknown): GitHubUser => {
    const d = (data ?? {}) as Record<string, unknown>;
    const id = idOf(d.id);
    const login = textOf(d.login);
    if (id === null || login === null) {
      throw new Error("GitHub's user info has no id or login");
    }
    return {
      id,
      login,
      name: textOf(d.name),
      email: textOf(d.email),
      avatar_url: textOf(d.avatar_url),
    };
  },
};

/**
 * The user's email addresses, from `GET https://api.github.com/user/emails`,
 * read with an access token that has the `user:email` (or `user`) scope, or
 * a GitHub App's with its "Email addresses" permission. Throws when GitHub
 * refuses the request, answers something that is not a list, or does not
 * answer within 10 seconds; an entry without an address is skipped, and only
 * `verified: true` counts as verified.
 */
export async function fetchGitHubEmails(accessToken: string): Promise<readonly GitHubEmail[]> {
  const data = await requestProvider(
    githubProvider.name,
    GITHUB_EMAILS_URL,
    { headers: { ...GITHUB_API_HEADERS, Authorization: `Bearer ${accessToken}` } },
    async (response): Promise<unknown> => {
      if (!response.ok) {
        const error = await response.text();
        throw new Error(`GitHub's email list failed: HTTP ${response.status} ${error}`);
      }
      return response.json();
    },
  );
  if (!Array.isArray(data)) {
    throw new Error("GitHub's email list is not a list");
  }
  return data.flatMap((entry: unknown): GitHubEmail[] => {
    const e = (entry ?? {}) as Record<string, unknown>;
    const email = textOf(e.email);
    if (email === null) {
      return [];
    }
    return [
      {
        email,
        primary: e.primary === true,
        verified: e.verified === true,
        visibility: textOf(e.visibility),
      },
    ];
  });
}
