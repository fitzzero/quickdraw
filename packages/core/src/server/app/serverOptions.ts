// What `createServer` gets from an app: what the app says itself, and for
// whatever it leaves out what suits most. The quickdraw template had the
// latter in its `apps/api/src/index.ts`, line by line.

import type { ServerOnlyOptions } from "../createServer";
import { createCallLimiter } from "../express/rateLimit";
import type { PipelineOptions } from "../pipeline/settings";
import type { PrincipalOf, QuickdrawTypes } from "../types";

// `build.ts` takes it from here, within its import budget.
export type { ServerTracing } from "../observability/tracing";

/** What an app may say of `createServer`'s options: all that `defineApp` doesn't fill in by itself. */
export type AppServerOptions<T extends QuickdrawTypes = QuickdrawTypes> = Omit<
  PipelineOptions & ServerOnlyOptions<PrincipalOf<T>>,
  "app" | "httpServer" | "auth" | "cors" | "logger" | "tracing" | "handleSignals"
>;

/** One budget for a person on all their pages, and none for an agent. */
function rateLimitOf(given: AppServerOptions["rateLimit"]): AppServerOptions["rateLimit"] {
  return (
    given !== false && {
      ...given,
      keyBy: given?.keyBy ?? (given?.keyGenerator === undefined ? "principal" : undefined),
      exemptKinds: given?.exemptKinds ?? ["agent"],
    }
  );
}

/**
 * `given`, with what suits most in the place of whatever it leaves out. With
 * `hasNoLimits`, nobody is counted, also not by a limiter of the app's.
 */
export function serverOptionsOf(
  given: AppServerOptions = {},
  hasNoLimits = false,
): AppServerOptions {
  const { http, callStats } = given;
  const stats = typeof callStats === "object" ? callStats : {};
  return {
    ...given,
    rateLimit: !hasNoLimits && rateLimitOf(given.rateLimit),
    // The sockets' limit doesn't see a call over HTTP
    http: http !== false && {
      ...http,
      rateLimit: hasNoLimits ? undefined : (http?.rateLimit ?? createCallLimiter()),
    },
    // For `quickdraw-stats`. A method beyond `top` has no line of its own
    callStats: callStats !== false && { ...stats, top: stats.top ?? 200 },
    stallWatchdog: given.stallWatchdog ?? true,
  };
}
