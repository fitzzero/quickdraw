// The address of a picture that comes from outside: the one that a sign-in
// provider has of somebody, or one that somebody typed into their profile.
// The quickdraw template had it in `apps/api/src/utils/safe-image-url.ts`.

/**
 * The address of a picture when it is one over `https:`, or `null`. Whatever
 * else comes in (`http:`, `javascript:`, `data:`, no address at all) means "no
 * picture": neither an error nor something unsafe to store.
 *
 * What it gives is the address as it was read, and not the text as it came: a
 * quotation mark or a line break in it is no more than a part of the address.
 */
export function safeImageUrl(value: string | null | undefined): string | null {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}
