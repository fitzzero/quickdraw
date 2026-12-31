import { signInUrl } from "@fitzzero/quickdraw-core/client";

/** The link of a sign-in button. The app's own `/auth/done` says hello, and goes on from there. */
export function loginLink(provider: string): string {
  return signInUrl(provider, { returnTo: location.origin });
}
