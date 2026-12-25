/**
 * Generic OAuth provider interface.
 */
export interface OAuthProvider<TUser = unknown> {
  name: string;
  authorizationUrl: string;
  tokenUrl: string;
  userInfoUrl: string;
  scopes: string[];

  /**
   * Headers the user info request sends besides its bearer token, over the
   * default `Accept: application/json`: GitHub's API asks for its own media
   * type and a `User-Agent`.
   */
  userInfoHeaders?: Readonly<Record<string, string>>;

  /**
   * Parse user info response into a standardized format.
   */
  parseUserInfo: (data: unknown) => TUser;
}

/**
 * OAuth configuration for a provider.
 */
export interface OAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/**
 * OAuth token response.
 */
export interface OAuthTokenResponse {
  access_token: string;
  token_type: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
}

/**
 * Create an OAuth authorization URL.
 *
 * @param provider - The OAuth provider
 * @param config - OAuth configuration
 * @param state - Optional state parameter for CSRF protection
 */
export function createOAuthURL(
  provider: OAuthProvider,
  config: OAuthConfig,
  state?: string,
): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: provider.scopes.join(" "),
  });

  if (state) {
    params.set("state", state);
  }

  return `${provider.authorizationUrl}?${params.toString()}`;
}

/**
 * What a token response without an access token says went wrong: its
 * `error`, with its `error_description`, and never its other fields, which
 * may hold other tokens.
 */
function tokenErrorOf(body: unknown): string {
  const { error, error_description: description } = (body ?? {}) as Record<string, unknown>;
  if (typeof error !== "string" || error === "") {
    return "the response has no access_token";
  }
  return typeof description === "string" && description !== "" ? `${error}: ${description}` : error;
}

/** How long one request to a provider may take, its whole body included. */
const PROVIDER_TIMEOUT_MS = 10_000;

/** The hosted providers' names as people write them; another provider goes by its `name`. */
const PROVIDER_LABELS: ReadonlyMap<string, string> = new Map([
  ["google", "Google"],
  ["discord", "Discord"],
  ["github", "GitHub"],
]);

/**
 * One request to a provider: what `read` makes of its response. Rejects when
 * the headers and the body `read` takes are not there within
 * `PROVIDER_TIMEOUT_MS`, with an error that names the provider. The signal
 * says whether that limit ended the request, not the error: a replaced `fetch`
 * may reject with one of its own, or of another realm, and an app's shorter
 * limit rejects with a `TimeoutError` too.
 */
export async function requestProvider<T>(
  providerName: string,
  url: string,
  init: RequestInit,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const signal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
  try {
    return await read(await fetch(url, { ...init, signal }));
  } catch (error) {
    if (signal.aborted) {
      const label = PROVIDER_LABELS.get(providerName) ?? providerName;
      throw new Error(`${label} did not answer within ${PROVIDER_TIMEOUT_MS / 1000} s`, {
        cause: error,
      });
    }
    throw error;
  }
}

/**
 * Exchange an OAuth authorization code for tokens and user info. Throws when
 * the provider refuses the code, by its HTTP status or by a response without
 * an `access_token` (GitHub refuses a bad code with HTTP 200 and an `error`),
 * and when it does not answer one of the two requests within 10 seconds.
 *
 * @param provider - The OAuth provider
 * @param config - OAuth configuration
 * @param code - The authorization code from the callback
 */
export async function exchangeOAuthCode<TUser>(
  provider: OAuthProvider<TUser>,
  config: OAuthConfig,
  code: string,
): Promise<{ tokens: OAuthTokenResponse; user: TUser }> {
  // Exchange code for tokens
  const body = await requestProvider(
    provider.name,
    provider.tokenUrl,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: config.redirectUri,
      }),
    },
    async (response): Promise<unknown> => {
      if (!response.ok) {
        throw new Error(`Token exchange failed: ${await response.text()}`);
      }
      return response.json();
    },
  );
  const tokens = (body ?? {}) as Partial<OAuthTokenResponse>;
  if (typeof tokens.access_token !== "string" || tokens.access_token === "") {
    throw new Error(`Token exchange failed: ${tokenErrorOf(body)}`);
  }

  // Fetch user info
  const userData = await requestProvider(
    provider.name,
    provider.userInfoUrl,
    {
      headers: {
        Accept: "application/json",
        ...provider.userInfoHeaders,
        Authorization: `Bearer ${tokens.access_token}`,
      },
    },
    async (response): Promise<unknown> => {
      if (!response.ok) {
        throw new Error(`User info fetch failed: ${await response.text()}`);
      }
      return response.json();
    },
  );
  const user = provider.parseUserInfo(userData);

  return { tokens: tokens as OAuthTokenResponse, user };
}
