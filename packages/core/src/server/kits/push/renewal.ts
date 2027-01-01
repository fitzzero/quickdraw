// A browser's push service gives it another address now and then. Only its
// service worker hears of that, and it has no socket: it posts the new one here.
// Whoever is signed in does it, as on any route of the app (`requireSession`),
// and the method `subscribePush` takes it in process, as that person. So
// whatever holds for the method holds here: the hosts, the kinds of principal,
// the write that pages hear of.

import type { ServerResponse } from "node:http";
import { httpStatus, INTERNAL_MESSAGE, QuickdrawError } from "../../../protocol/errors";
import {
  requireSession,
  sessionOf,
  type RequireSessionOptions,
} from "../../auth/routes/requireSession";
import { refuse, sendJson, type AuthRouteRequest } from "../../auth/routes/respond";
import type { SessionKeys } from "../../auth/routes/tokens";
import { errorText, type Logger } from "../../../contract/logger";
import { isJsonRequest, readJsonInput } from "../../transports/body";
import type { Principal } from "../../types";

/** The most that a subscription may take, in bytes: an address of 2,048 characters, two keys, and some space. */
const MAX_BODY_BYTES = 8_192;

/** A limiter, as `express-rate-limit` makes them: it answers the request, or calls `next()`. */
export type Limiter = (req: never, res: never, next: (error?: unknown) => void) => unknown;

/** What the renewal needs. */
export interface RenewalSettings extends RequireSessionOptions {
  readonly keys: SessionKeys;
  /** `undefined` for the kit's own, `false` for none. */
  readonly rateLimit: Limiter | false | undefined;
  readonly logger: Logger;
  /** Calls `subscribePush` as `principal`. */
  readonly renew: (principal: Principal, subscription: unknown) => Promise<unknown>;
}

/** The limiter in use: the app's, the kit's own, or `null` when that one can't be loaded. */
async function limiterOf({ rateLimit, logger }: RenewalSettings): Promise<Limiter | null> {
  if (rateLimit === false) {
    return (_req, _res, next) => {
      next();
    };
  }
  if (rateLimit !== undefined) {
    return rateLimit;
  }
  try {
    // An optional peer, which only the routes of an app need
    const { createAuthLimiter } = await import("../../express/rateLimit");
    return createAuthLimiter();
  } catch (error) {
    logger.error(
      "push.routes: the limiter needs express-rate-limit; install it, or pass rateLimit",
      { category: "quickdraw.push", error: errorText(error) },
    );
    return null;
  }
}

async function answer(
  req: AuthRouteRequest,
  res: ServerResponse,
  renew: RenewalSettings["renew"],
): Promise<void> {
  try {
    await renew(sessionOf(req).principal, await readJsonInput(req, MAX_BODY_BYTES));
    sendJson(res, 200, { success: true });
  } catch (error) {
    if (!(error instanceof QuickdrawError) || httpStatus(error.code) >= 500) {
      throw error;
    }
    const { code, message } = error;
    sendJson(res, code === "VALIDATION" ? 400 : httpStatus(code), { error: code, message });
  }
}

/** The route that takes a browser's new address. */
export function renewalRoute(
  settings: RenewalSettings,
): (req: AuthRouteRequest, res: ServerResponse) => void {
  const { keys, loadPrincipal, allowedOrigins, cookieName, logger, renew } = settings;
  const signedIn = requireSession(keys, {
    // One that stands for another person than the cookie decides alone, also when it's a bad one
    tokenPrecedence: "bearer-first",
    logger,
    ...(loadPrincipal === undefined ? {} : { loadPrincipal }),
    ...(allowedOrigins === undefined ? {} : { allowedOrigins }),
    ...(cookieName === undefined ? {} : { cookieName }),
  });
  const limiter = limiterOf(settings);
  return (req, res) => {
    const fail = (error: unknown): void => {
      logger.error("Renewing a push subscription failed", {
        category: "quickdraw.push",
        error: errorText(error),
      });
      refuse(res, "INTERNAL", INTERNAL_MESSAGE);
    };
    /** Goes on with `step`, unless what came before it failed. */
    const then =
      (step: () => unknown) =>
      (error?: unknown): void => {
        if (error === undefined) {
          Promise.resolve().then(step).catch(fail);
        } else {
          fail(error);
        }
      };
    const renewed = then(() => answer(req, res, renew));
    const checked = then(() => {
      if (isJsonRequest(req)) {
        signedIn(req, res, renewed);
      } else {
        const message = "Send the subscription with Content-Type: application/json";
        sendJson(res, 400, { error: "VALIDATION", message });
      }
    });
    limiter
      .then(async (limit) => {
        if (limit === null) {
          refuse(res, "INTERNAL", "The limiter of the push routes is unavailable");
          return;
        }
        await limit(req as never, res as never, checked);
      })
      .catch(fail);
  };
}
