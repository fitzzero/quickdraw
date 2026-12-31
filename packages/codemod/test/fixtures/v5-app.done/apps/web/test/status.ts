import type { LiveData, QuickdrawStatus } from "@fitzzero/quickdraw-core/client";

/** Signed out, as a story shows the page. */
export const signedOut = (live: LiveData): QuickdrawStatus => ({
  connection: live.connection,
  live,
  status: "connected",
  isConnected: true,
  isKnown: true,
  reconnecting: false,
  hello: null,
  userId: null,
  serviceAccess: {},
  refusal: null,
  isRateLimited: false,
});
