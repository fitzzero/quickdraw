// The optional peer `web-push`, which signs and encrypts what goes to a
// browser's push service. It has another license than quickdraw (MPL 2.0), so
// nothing of it is copied here or built into `dist`, and only a server with
// VAPID keys asks for it. A module of its own, like `../../redisPeers.ts`, so
// that a test can stand in for a missing peer.

import { isModuleNotFound } from "../../redisPeers";

/** What the kit uses of `web-push`: making a request, and the check of a server's keys. Sending is `fetch`'s. */
export type WebPush = Pick<typeof import("web-push"), "generateRequestDetails" | "getVapidHeaders">;

/**
 * Loads `web-push`, in 3.x or 4.x, by `load`. Rejects with what to do when the
 * app hasn't installed it.
 */
export async function loadWebPush(
  load: () => Promise<unknown> = () => import("web-push"),
): Promise<WebPush> {
  try {
    // 4.x exports each function by its name, and 3.x all of them as one default
    const loaded = (await load()) as WebPush & { readonly default?: WebPush };
    return loaded.default ?? loaded;
  } catch (error) {
    if (isModuleNotFound(error)) {
      throw new Error(
        "The VAPID keys are set, and web-push, which sends with them, isn't installed: bun add web-push",
        { cause: error },
      );
    }
    throw error;
  }
}
