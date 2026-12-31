import type { QuickdrawStatus } from "@fitzzero/quickdraw-core/client";

/** Signed out, as a story shows the page. */
export const signedOut = (connection: QuickdrawStatus["connection"]): QuickdrawStatus => ({
  connection,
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
