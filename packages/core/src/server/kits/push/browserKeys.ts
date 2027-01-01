// What a push is encrypted with: the browser's public key, a point of the curve
// P-256, and the secret that it shares with the server. `subscribePush` stores
// what a browser says they are. Nobody can encrypt for a browser with keys that
// are none, at no time, so the kit forgets it at the first push. Only the kit's
// own transport asks: one of the app's own may get any keys.

import { ECDH } from "node:crypto";
import { errorText } from "../../../contract/logger";
import type { PushSubscriptionInput } from "../../../contract/kits/pushSchemas";

/** Nothing can be encrypted for a browser: what was stored as its keys is none. */
export class BrowserKeysError extends Error {
  constructor(cause: unknown) {
    super(`The browser's keys can't be used: ${errorText(cause)}`, { cause });
    this.name = "BrowserKeysError";
  }
}

/** Whether `web-push` takes these keys: a whole point of the curve, and a secret of 16 bytes or more. */
export function areBrowserKeys({ p256dh, auth }: PushSubscriptionInput["keys"]): boolean {
  const point = Buffer.from(p256dh, "base64url");
  try {
    // Throws for what is no point of the curve
    ECDH.convertKey(point, "prime256v1");
  } catch {
    return false;
  }
  return point.length === 65 && Buffer.from(auth, "base64url").length >= 16;
}
