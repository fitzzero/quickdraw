import { socketAuth, validateRedirectOrigin } from "@fitzzero/quickdraw-core/server/auth";
import { loadUser, sessions } from "./sessions.js";

/** Who a socket is. In development its handshake may name a user. */
export const authenticate = socketAuth({
  sessions,
  jwtSecret: process.env.JWT_SECRET ?? "",
  allowedOrigins: ["https://tasks.example.com"],
  loadPrincipal: loadUser,
  devCredentials: process.env.ENABLE_DEV_CREDENTIALS === "true" ? loadUser : undefined,
});

/** Whether a sign-in may send the browser back to `origin`. */
export function isOwnPage(origin: string): boolean {
  // allowCodespaces: true let anybody's Codespace in, and does nothing any more
  return validateRedirectOrigin(origin) !== null;
}
