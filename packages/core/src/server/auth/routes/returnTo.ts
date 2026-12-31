// The page that a sign-in returns to: `?returnTo=` of the start route, and
// what its cookie says in the callback. The origin has to be one that
// `allowedOrigins` lists. The rest is a path on it, which must not lead to
// another origin, however a browser reads it: `//evil.test`, `/\evil.test`,
// a name before an `@`. Both routes check both parts (`oauth.ts`), so
// neither trusts what the other let through.

import type { OriginAllowlist } from "./origins";

/** Where a sign-in returns to. */
export interface ReturnTarget {
  /** The allowed origin. */
  readonly origin: string;
  /** The page's path, query and hash; absent when only an origin was named: `successPath` then. */
  readonly returnPath?: string;
}

/** Longer than any address of a page, so nothing endless is parsed. */
const MAX_RAW = 65_536;

/** The longest page that is kept: a browser drops a cookie of more than 4 KB, which has this in base64. */
const MAX_PAGE = 2048;

/** ASCII control characters: `new URL` drops some of them without a word, so what is checked isn't what was sent. */
// oxlint-disable-next-line no-control-regex -- they are what it looks for
const CONTROL = /[\u0000-\u001f\u007f]/u;

/** `candidate` when it's a path (with its query and hash) that stays on `origin`, else `undefined`. */
export function safeReturnPath(candidate: unknown, origin: string): string | undefined {
  if (
    typeof candidate !== "string" ||
    !candidate.startsWith("/") ||
    candidate.startsWith("//") ||
    candidate.includes("\\") ||
    CONTROL.test(candidate) ||
    origin.length + candidate.length > MAX_PAGE
  ) {
    return undefined;
  }
  try {
    return new URL(candidate, origin).origin === origin ? candidate : undefined;
  } catch {
    return undefined;
  }
}

/** `raw` as the address of a page, or `null` when it's none or could be read as another's. */
function pageOf(raw: string): URL | null {
  const [beforeQuery = ""] = raw.split(/[?#]/u, 1);
  if (raw.length > MAX_RAW || CONTROL.test(raw) || beforeQuery.includes("\\")) {
    return null;
  }
  let url: URL;
  try {
    // Without a base, so a path or `//host` alone is no address
    url = new URL(raw);
  } catch {
    return null;
  }
  const isPage =
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.username === "" &&
    url.password === "" &&
    !url.pathname.startsWith("//");
  return isPage ? url : null;
}

/**
 * What `?returnTo=` names, or `null` when a sign-in may not return there. An
 * origin alone (`https://app.example.com`) has no page: the sign-in lands on
 * `successPath`. `https://app.example.com/` is a page, the first one. One
 * that is too long for the cookie counts as its origin.
 */
export function parseReturnTo(raw: string, origins: OriginAllowlist): ReturnTarget | null {
  const url = pageOf(raw);
  const origin = url === null ? null : origins.allowed(url.origin);
  if (url === null || origin === null) {
    return null;
  }
  const namesPage = /[/#?]/u.test(raw.slice(raw.indexOf("://") + 3));
  // A browser leaves a backslash in a query or a hash as it is; there it's only a character
  const path = `${url.pathname}${url.search}${url.hash}`.replaceAll("\\", "%5C");
  if (!namesPage || origin.length + path.length > MAX_PAGE) {
    return { origin };
  }
  const returnPath = safeReturnPath(path, origin);
  return returnPath === undefined ? null : { origin, returnPath };
}
