// The hosted providers' halves the routes drive (the mock provider runs end to
// end in createAuthRoutes.test.ts): the authorization URL each sends the
// browser to, and the profile each reads after the code exchange, with the
// provider's endpoints answered by a stubbed `fetch`.

import { afterEach, describe, expect, it, vi } from "vitest";
import { googleProvider } from "../google";
import { exchangeOAuthCode } from "../oauth";
import { guest } from "./guest";
import { discord, github, google, mock } from "./providers";

const REDIRECT = "https://api.test/auth/google/callback";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Answers the token request, then the userinfo request; records both. */
function stubProvider(userInfo: unknown): { readonly requests: [string, RequestInit][] } {
  const requests: [string, RequestInit][] = [];
  const answers = [
    { access_token: "at", token_type: "Bearer", expires_in: 3600, refresh_token: "rt" },
    userInfo,
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit) => {
      requests.push([url, init]);
      return Promise.resolve(new Response(JSON.stringify(answers.shift()), { status: 200 }));
    }),
  );
  return { requests };
}

describe("google()", () => {
  it("sends the browser to Google with the state, the redirect URI and the app's parameters", () => {
    const provider = google({
      clientId: "cid",
      clientSecret: "secret",
      params: { access_type: "offline", prompt: "consent" },
    });
    expect(provider).toMatchObject({ kind: "oauth", id: "google" });
    const url = new URL(provider.authorizeUrl("st", REDIRECT));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "cid",
      redirect_uri: REDIRECT,
      response_type: "code",
      scope: "openid email profile",
      state: "st",
      access_type: "offline",
      prompt: "consent",
    });
    expect(JSON.stringify(Object.fromEntries(url.searchParams))).not.toContain("secret");
  });

  it("exchanges the code and reads the profile", async () => {
    const { requests } = stubProvider({
      id: "g-1",
      email: "ada@gmail.test",
      name: "Ada",
      picture: "https://img.test/a.png",
      verified_email: true,
    });
    const profile = await google({ clientId: "cid", clientSecret: "secret" }).profile(
      "the-code",
      REDIRECT,
    );
    expect(profile).toEqual({
      providerAccountId: "g-1",
      email: "ada@gmail.test",
      emailVerified: true,
      name: "Ada",
      image: "https://img.test/a.png",
      tokens: expect.objectContaining({ access_token: "at", refresh_token: "rt" }),
      raw: expect.objectContaining({ id: "g-1" }),
    });
    const [token, userInfo] = requests;
    expect(token?.[0]).toBe("https://oauth2.googleapis.com/token");
    expect(Object.fromEntries(token?.[1].body as URLSearchParams)).toEqual({
      client_id: "cid",
      client_secret: "secret",
      code: "the-code",
      grant_type: "authorization_code",
      redirect_uri: REDIRECT,
    });
    expect(userInfo?.[0]).toBe("https://www.googleapis.com/oauth2/v2/userinfo");
  });
});

describe("discord()", () => {
  it("asks for the app's scopes, and maps the profile with its avatar URL", async () => {
    const provider = discord({ clientId: "cid", clientSecret: "secret", scopes: ["identify"] });
    const url = new URL(provider.authorizeUrl("st", "https://api.test/auth/discord/callback"));
    expect(url.origin + url.pathname).toBe("https://discord.com/api/oauth2/authorize");
    expect(url.searchParams.get("scope")).toBe("identify");
    stubProvider({
      id: "80351110224678912",
      username: "nelly",
      discriminator: "0",
      email: null,
      avatar: null,
      verified: false,
    });
    expect(await provider.profile("c", "https://api.test/auth/discord/callback")).toEqual({
      providerAccountId: "80351110224678912",
      email: null,
      emailVerified: false,
      name: "nelly",
      image: "https://cdn.discordapp.com/embed/avatars/5.png",
      tokens: expect.objectContaining({ access_token: "at" }),
      raw: expect.objectContaining({ username: "nelly" }),
    });
  });

  it("rejects when the code exchange fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("invalid_grant", { status: 400 }))),
    );
    await expect(
      discord({ clientId: "c", clientSecret: "s" }).profile("bad", REDIRECT),
    ).rejects.toThrow("Token exchange failed: invalid_grant");
  });
});

describe("github()", () => {
  const CALLBACK = "https://api.test/auth/github/callback";

  /** GitHub's user info for a user who keeps their address private. */
  const OCTOCAT = {
    id: 583231,
    login: "octocat",
    name: "The Octocat",
    email: null,
    avatar_url: "https://avatars.githubusercontent.com/u/583231?v=4",
  };

  /** Answers the token request, then `/user`, then `/user/emails`, each with its status; records them. */
  function stubGitHub(...answers: (readonly [unknown, number?])[]): {
    readonly requests: [string, RequestInit][];
  } {
    const requests: [string, RequestInit][] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init: RequestInit) => {
        requests.push([url, init]);
        const [body, status = 200] = answers.shift() ?? [{ message: "unexpected" }, 500];
        return Promise.resolve(new Response(JSON.stringify(body), { status }));
      }),
    );
    return { requests };
  }

  const TOKEN = { access_token: "gho_at", token_type: "bearer", scope: "read:user,user:email" };

  it("sends the browser to GitHub with the state, the redirect URI and its default scopes", () => {
    const provider = github({
      clientId: "cid",
      clientSecret: "secret",
      params: { allow_signup: "false" },
    });
    expect(provider).toMatchObject({ kind: "oauth", id: "github", name: "GitHub" });
    const url = new URL(provider.authorizeUrl("st", CALLBACK));
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "cid",
      redirect_uri: CALLBACK,
      response_type: "code",
      scope: "read:user user:email",
      state: "st",
      allow_signup: "false",
    });
    expect(url.href).not.toContain("secret");
  });

  it("reads the primary verified address from /user/emails when /user has none, with GitHub's headers", async () => {
    const { requests } = stubGitHub(
      [TOKEN],
      [OCTOCAT],
      [
        [
          {
            email: "octocat@users.noreply.github.com",
            primary: false,
            verified: true,
            visibility: null,
          },
          { email: "octocat@github.test", primary: true, verified: true, visibility: "private" },
        ],
      ],
    );
    const profile = await github({ clientId: "cid", clientSecret: "secret" }).profile(
      "the-code",
      CALLBACK,
    );
    expect(profile).toEqual({
      providerAccountId: "583231",
      email: "octocat@github.test",
      emailVerified: true,
      name: "The Octocat",
      image: "https://avatars.githubusercontent.com/u/583231?v=4",
      tokens: TOKEN,
      raw: { ...OCTOCAT, id: "583231" },
    });
    const [token, user, emails] = requests;
    expect(token?.[0]).toBe("https://github.com/login/oauth/access_token");
    expect(token?.[1].headers).toMatchObject({ Accept: "application/json" });
    expect(Object.fromEntries(token?.[1].body as URLSearchParams)).toEqual({
      client_id: "cid",
      client_secret: "secret",
      code: "the-code",
      grant_type: "authorization_code",
      redirect_uri: CALLBACK,
    });
    const githubHeaders = {
      Accept: "application/vnd.github+json",
      "User-Agent": "@fitzzero/quickdraw-core",
      Authorization: "Bearer gho_at",
    };
    expect(user?.[0]).toBe("https://api.github.com/user");
    expect(user?.[1].headers).toEqual(githubHeaders);
    expect(emails?.[0]).toBe("https://api.github.com/user/emails");
    expect(emails?.[1].headers).toEqual(githubHeaders);
    expect(requests).toHaveLength(3);
  });

  it("takes another verified address over an unverified primary, and the login for a missing name", async () => {
    stubGitHub(
      [TOKEN],
      [{ ...OCTOCAT, name: null, email: "public@github.test" }],
      [
        [
          { email: "new@github.test", primary: true, verified: false, visibility: "public" },
          { email: "old@github.test", primary: false, verified: true, visibility: null },
        ],
      ],
    );
    expect(await github({ clientId: "c", clientSecret: "s" }).profile("c", CALLBACK)).toMatchObject(
      {
        email: "old@github.test",
        emailVerified: true,
        name: "octocat",
      },
    );
  });

  it("never reports an address as verified unless /user/emails says so", async () => {
    const provider = github({ clientId: "c", clientSecret: "s" });
    // Only unverified addresses: the primary one, unverified.
    stubGitHub(
      [TOKEN],
      [{ ...OCTOCAT, email: "public@github.test" }],
      [
        [
          { email: "second@github.test", primary: false, verified: false, visibility: null },
          { email: "first@github.test", primary: true, verified: "true", visibility: null },
        ],
      ],
    );
    expect(await provider.profile("c", CALLBACK)).toMatchObject({
      email: "first@github.test",
      emailVerified: false,
    });
    // No primary among them: the public profile address, unverified.
    stubGitHub([TOKEN], [{ ...OCTOCAT, email: "public@github.test" }], [[]]);
    expect(await provider.profile("c", CALLBACK)).toMatchObject({
      email: "public@github.test",
      emailVerified: false,
    });
  });

  it("reads no email list without an email scope: the public address, unverified", async () => {
    const provider = github({ clientId: "c", clientSecret: "s", scopes: ["read:user"] });
    expect(new URL(provider.authorizeUrl("st", CALLBACK)).searchParams.get("scope")).toBe(
      "read:user",
    );
    const { requests } = stubGitHub([TOKEN], [{ ...OCTOCAT, email: "public@github.test" }]);
    expect(await provider.profile("c", CALLBACK)).toMatchObject({
      email: "public@github.test",
      emailVerified: false,
    });
    expect(requests.map(([url]) => url)).toEqual([
      "https://github.com/login/oauth/access_token",
      "https://api.github.com/user",
    ]);
    // The `user` scope reads it too.
    const withUser = github({ clientId: "c", clientSecret: "s", scopes: ["user"] });
    const read = stubGitHub(
      [TOKEN],
      [OCTOCAT],
      [[{ email: "o@github.test", primary: true, verified: true, visibility: null }]],
    );
    expect(await withUser.profile("c", CALLBACK)).toMatchObject({ emailVerified: true });
    expect(read.requests).toHaveLength(3);
  });

  it("fails when GitHub refuses the code with HTTP 200, and asks nothing more", async () => {
    const { requests } = stubGitHub([
      {
        error: "bad_verification_code",
        error_description: "The code passed is incorrect or expired.",
        error_uri: "https://docs.github.com/apps/troubleshooting",
      },
    ]);
    await expect(
      github({ clientId: "c", clientSecret: "s" }).profile("bad", CALLBACK),
    ).rejects.toThrow(
      "Token exchange failed: bad_verification_code: The code passed is incorrect or expired.",
    );
    expect(requests).toHaveLength(1);
  });

  it("fails when /user/emails or /user fails, or /user names no account", async () => {
    const provider = github({ clientId: "c", clientSecret: "s" });
    stubGitHub([TOKEN], [OCTOCAT], [{ message: "Resource not accessible by integration" }, 403]);
    await expect(provider.profile("c", CALLBACK)).rejects.toThrow(
      "GitHub's email list failed: HTTP 403",
    );
    stubGitHub([TOKEN], [OCTOCAT], [{ emails: [] }]);
    await expect(provider.profile("c", CALLBACK)).rejects.toThrow(
      "GitHub's email list is not a list",
    );
    stubGitHub([TOKEN], [{ message: "Bad credentials" }, 401]);
    await expect(provider.profile("c", CALLBACK)).rejects.toThrow("User info fetch failed");
    stubGitHub([TOKEN], [{ ...OCTOCAT, id: undefined }]);
    await expect(provider.profile("c", CALLBACK)).rejects.toThrow(
      "GitHub's user info has no id or login",
    );
  });
});

describe("exchangeOAuthCode", () => {
  it("refuses a token response without an access token, naming only its error", async () => {
    const answer = (body: unknown) =>
      vi.stubGlobal(
        "fetch",
        vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))),
      );
    const failure = async (): Promise<string> => {
      const error: unknown = await google({ clientId: "c", clientSecret: "s" })
        .profile("code", REDIRECT)
        .catch((reason: unknown) => reason);
      return error instanceof Error ? error.message : "resolved";
    };
    // Never the response's other fields, which may hold other tokens.
    answer({ access_token: 42, refresh_token: "secret-rt", token_type: "bearer" });
    expect(await failure()).toBe("Token exchange failed: the response has no access_token");
    answer({ access_token: "", error: "invalid_grant" });
    expect(await failure()).toBe("Token exchange failed: invalid_grant");
    answer(null);
    expect(await failure()).toBe("Token exchange failed: the response has no access_token");
  });

  it("sends a provider's userInfoHeaders with the user info request, never in place of its token", async () => {
    const { requests } = stubProvider({ id: "u-1" });
    const provider = {
      ...googleProvider,
      userInfoHeaders: {
        Accept: "application/vnd.id+json",
        Authorization: "token other",
        "X-Id": "1",
      },
    };
    const config = { clientId: "c", clientSecret: "s", redirectUri: REDIRECT };
    await exchangeOAuthCode(provider, config, "code");
    expect(requests[1]?.[1].headers).toEqual({
      Accept: "application/vnd.id+json",
      Authorization: "Bearer at",
      "X-Id": "1",
    });
  });
});

describe("the provider builders", () => {
  it("check what they are given", () => {
    expect(() => google({ clientId: "", clientSecret: "s" })).toThrow(
      "google(): clientId is required",
    );
    expect(() => discord({ clientId: "c", clientSecret: "" })).toThrow(
      "discord(): clientSecret is required",
    );
    expect(() => github({ clientId: "", clientSecret: "s" })).toThrow(
      "github(): clientId is required",
    );
    expect(() => mock({} as never)).toThrow("mock(): listUsers is required");
    expect(() => guest({} as never)).toThrow("guest(): createUser is required");
  });

  it("build nothing for a provider without credentials, with optional(), but refuse half of them", () => {
    expect(google.optional({ clientId: undefined, clientSecret: undefined })).toBeUndefined();
    expect(discord.optional({ clientId: "", clientSecret: "" })).toBeUndefined();
    expect(google.optional({ clientId: "c", clientSecret: "s" })).toMatchObject({
      kind: "oauth",
      id: "google",
    });
    expect(discord.optional({ clientId: "c", clientSecret: "s" })).toMatchObject({ id: "discord" });
    expect(() => google.optional({ clientId: "c", clientSecret: undefined })).toThrow(
      "google(): clientSecret is required",
    );
    expect(github.optional({ clientId: undefined, clientSecret: undefined })).toBeUndefined();
    expect(github.optional({ clientId: "c", clientSecret: "s" })).toMatchObject({ id: "github" });
    expect(() => github.optional({ clientId: undefined, clientSecret: "s" })).toThrow(
      "github(): clientId is required",
    );
  });
});
