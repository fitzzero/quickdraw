// The sessions that are over. Nobody gets in with one of them, but a store
// that keeps them grows for ever.

import type { SessionStore } from "../auth/routes/sessions";
import type { Logger } from "../observability/guardLogger";
import { describeError } from "../pipeline/metrics";

const HOUR_MS = 60 * 60 * 1000;

/**
 * Deletes the sessions that are over, now and once an hour, when the store
 * can. When it fails, that's a line in the log, and the next hour tries again.
 * The function it gives back ends that, and resolves once the last time is
 * done.
 */
export function sweepSessions(sessions: SessionStore, logger: Logger): () => Promise<void> {
  const sweep = async (): Promise<void> => {
    try {
      const count = (await sessions.deleteExpired?.(new Date())) ?? 0;
      if (count > 0) {
        logger.info("Deleted expired sessions", { count });
      }
    } catch (error) {
      logger.error("Session cleanup failed", { error: describeError(error) });
    }
  };
  let last = sweep();
  const timer = setInterval(() => {
    last = sweep();
  }, HOUR_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    return last;
  };
}
