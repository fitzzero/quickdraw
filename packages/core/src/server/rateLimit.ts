/**
 * Rate limiting middleware for Socket.io events.
 *
 * Provides per-socket rate limiting to prevent abuse and ensure
 * fair resource usage across clients.
 *
 * @example
 * ```typescript
 * import { createRateLimiter, applyRateLimitMiddleware } from '@fitzzero/quickdraw-core/server';
 *
 * // Create a rate limiter
 * const rateLimiter = createRateLimiter({
 *   windowMs: 60000, // 1 minute window
 *   maxRequests: 100, // 100 requests per window
 * });
 *
 * // Apply to Socket.io server
 * applyRateLimitMiddleware(io, rateLimiter);
 * ```
 */

import type { Server as SocketIOServer, Socket } from "socket.io";
import type { Logger } from "../contract/logger";
import { consoleLogger } from "../contract/logger";
import type { Failure } from "../protocol/envelope";
import { PROTOCOL_VERSION } from "../protocol/version";

/**
 * What a rate limiter counts a socket's events against: `"socket"`, one
 * budget per socket (the default), or `"principal"`, one budget per signed-in
 * user shared by all of that user's sockets (`user:<userId>`, from
 * `socket.data.principal`), and one per socket for an anonymous one
 * (`socket:<socket.id>`).
 */
export type RateLimitKeyBy = "socket" | "principal";

/**
 * Rate limiter configuration options. `S` is the socket type the callbacks
 * receive: `createServer` gives them its typed `QuickdrawServerSocket`.
 */
export interface RateLimitOptions<S extends Socket = Socket> {
  /**
   * Time window in milliseconds (default: 60000 = 1 minute)
   */
  windowMs?: number;

  /**
   * Maximum number of requests per window (default: 600, which `createServer`'s
   * socket limiter uses too; 4.x defaulted to 100)
   */
  maxRequests?: number;

  /**
   * Events to exclude from rate limiting (e.g., ['ping', 'pong'])
   */
  excludeEvents?: string[];

  /**
   * Event-name prefixes to exclude from rate limiting.
   * Pass `[CHANNEL_EVENT_PREFIX]` ("channel:") so channel traffic bypasses
   * the global limiter — channels enforce their own per-socket token buckets.
   */
  excludePrefixes?: string[];

  /**
   * Passes an event uncounted when it returns true, given the event's name,
   * its arguments and the socket that sent it. `createServer`'s socket
   * limiter passes a peer link's bye (`qd:peer` whose `sig` is
   * `{ bye: true }`), which only ends what the server holds for the pair and
   * has its own bucket.
   */
  skip?: (eventName: string, args: readonly unknown[], socket: S) => boolean;

  /**
   * What the socket's events are counted against (default `"socket"`). Set
   * `keyGenerator` instead for any other grouping; not both.
   */
  keyBy?: RateLimitKeyBy;

  /**
   * Custom key generator for grouping requests.
   * Default uses socket.id (see `keyBy`).
   */
  keyGenerator?: (socket: S, eventName: string) => string;

  /**
   * Callback when rate limit is exceeded. Default: 4.1's `"error"` event
   * (`{ code: "RATE_LIMITED", message, retryAfter }`), sent to every socket
   * but a protocol 5 one, which reads the acknowledgement instead.
   */
  onRateLimitExceeded?: (socket: S, eventName: string) => void;

  /**
   * The acknowledgement a dropped event's callback receives, given the socket,
   * the event name and the milliseconds until the limit resets. Default:
   * protocol 5's `{ ok: false, e: { code: "RATE_LIMITED", message: "Rate
   * limit exceeded", data: { retryAfterMs } } }` for a socket whose
   * `socket.data.protocol` is 5, and the 4.x `{ success: false, error: "Rate
   * limit exceeded", code: 429 }` for any other.
   */
  ackPayload?: (socket: S, eventName: string, retryAfterMs: number) => unknown;

  /**
   * Logger instance
   */
  logger?: Logger;
}

/**
 * Requests allowed per window by default: 600 a minute, so a socket can
 * refetch a watched query four times a second (the coordinator's window)
 * with room to spare. 4.x allowed 100, which refused part of a busy
 * board's work in the 5.0 benchmark (`bench/reports/5.0.0.md`).
 */
const DEFAULT_MAX_REQUESTS = 600;

/**
 * Rate limit entry tracking requests in a window.
 */
interface RateLimitEntry {
  count: number;
  resetAt: number;
}

/**
 * Rate limiter instance.
 */
export interface RateLimiter<S extends Socket = Socket> {
  /**
   * Check if a request should be allowed.
   * Returns true if allowed, false if rate limited.
   */
  check: (key: string) => boolean;

  /**
   * Get remaining requests for a key.
   */
  getRemaining: (key: string) => number;

  /**
   * Get time until rate limit resets for a key.
   */
  getResetTime: (key: string) => number;

  /**
   * Clear all rate limit entries (useful for testing).
   */
  clear: () => void;

  /**
   * Configuration options.
   */
  options: Required<
    Pick<
      RateLimitOptions<S>,
      "windowMs" | "maxRequests" | "excludeEvents" | "excludePrefixes" | "skip"
    >
  >;
}

/**
 * The key a socket's events are counted against: `keyGenerator` when given,
 * else by `keyBy` (`"socket"`, the default: the socket's id; `"principal"`:
 * `user:<userId>` for a signed-in socket, `socket:<socket.id>` for an
 * anonymous one, so neither can take the other's budget).
 */
export function rateLimitKeyOf<S extends Socket = Socket>(
  options: Pick<RateLimitOptions<S>, "keyBy" | "keyGenerator">,
): (socket: S, eventName: string) => string {
  if (options.keyGenerator !== undefined) {
    return options.keyGenerator;
  }
  if (options.keyBy === "principal") {
    return (socket) => {
      const data = socket.data as { readonly principal?: { readonly userId?: unknown } | null };
      const userId = data?.principal?.userId;
      return typeof userId === "string" && userId.length > 0
        ? `user:${userId}`
        : `socket:${socket.id}`;
    };
  }
  return (socket) => socket.id;
}

/** Protocol 5's reply to a call the limiter dropped. */
export function rateLimitedFailure(retryAfterMs: number): Failure {
  return {
    ok: false,
    e: { code: "RATE_LIMITED", message: "Rate limit exceeded", data: { retryAfterMs } },
  };
}

/** Whether the socket speaks protocol 5 (`socket.data.protocol`, as `createServer` records it). */
function speaksV5(socket: Socket): boolean {
  const data = socket.data as { readonly protocol?: unknown } | null | undefined;
  return data?.protocol === PROTOCOL_VERSION;
}

/**
 * Create a rate limiter instance.
 *
 * @param options - Rate limiter configuration
 * @returns Rate limiter instance
 *
 * @example
 * ```typescript
 * const limiter = createRateLimiter({
 *   windowMs: 60000,
 *   maxRequests: 100,
 * });
 *
 * if (limiter.check('user-123')) {
 *   // Request allowed
 * } else {
 *   // Rate limited
 * }
 * ```
 */
export function createRateLimiter<S extends Socket = Socket>(
  options: RateLimitOptions<S> = {},
): RateLimiter<S> {
  const {
    windowMs = 60000,
    maxRequests = DEFAULT_MAX_REQUESTS,
    excludeEvents = [],
    excludePrefixes = [],
    skip = () => false,
  } = options;

  const entries = new Map<string, RateLimitEntry>();

  // Cleanup old entries periodically
  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of entries) {
      if (entry.resetAt <= now) {
        entries.delete(key);
      }
    }
  }, windowMs);

  // Prevent the interval from keeping the process alive
  if (cleanupInterval.unref) {
    cleanupInterval.unref();
  }

  return {
    check(key: string): boolean {
      const now = Date.now();
      const entry = entries.get(key);

      if (!entry || entry.resetAt <= now) {
        // New window
        entries.set(key, {
          count: 1,
          resetAt: now + windowMs,
        });
        return true;
      }

      if (entry.count >= maxRequests) {
        return false;
      }

      entry.count++;
      return true;
    },

    getRemaining(key: string): number {
      const now = Date.now();
      const entry = entries.get(key);

      if (!entry || entry.resetAt <= now) {
        return maxRequests;
      }

      return Math.max(0, maxRequests - entry.count);
    },

    getResetTime(key: string): number {
      const now = Date.now();
      const entry = entries.get(key);

      if (!entry || entry.resetAt <= now) {
        return 0;
      }

      return entry.resetAt - now;
    },

    clear(): void {
      entries.clear();
    },

    options: {
      windowMs,
      maxRequests,
      excludeEvents,
      excludePrefixes,
      skip,
    },
  };
}

/**
 * Apply rate limiting middleware to a Socket.io server.
 *
 * This intercepts all incoming events and checks them against
 * the rate limiter before allowing them to proceed.
 *
 * @param io - Socket.io server instance
 * @param rateLimiter - Rate limiter instance
 * @param options - Additional options
 *
 * @example
 * ```typescript
 * const rateLimiter = createRateLimiter({ maxRequests: 100 });
 *
 * applyRateLimitMiddleware(io, rateLimiter, {
 *   keyBy: 'principal', // one budget per signed-in user, across their tabs
 *   onRateLimitExceeded: (socket, event) => {
 *     socket.emit('error', { code: 'RATE_LIMITED', event });
 *   },
 * });
 * ```
 */
export function applyRateLimitMiddleware<S extends Socket = Socket>(
  io: SocketIOServer,
  rateLimiter: RateLimiter<S>,
  options: Pick<
    RateLimitOptions<S>,
    "keyBy" | "keyGenerator" | "onRateLimitExceeded" | "logger" | "ackPayload"
  > = {},
): void {
  const logger =
    options.logger?.child({ service: "RateLimiter" }) ??
    consoleLogger.child({ service: "RateLimiter" });

  const keyGenerator = rateLimitKeyOf(options);
  const onRateLimitExceeded =
    options.onRateLimitExceeded ??
    ((socket: S, eventName: string) => {
      // A protocol 5 client reads the acknowledgement; 4.x clients listen for this.
      if (speaksV5(socket)) {
        return;
      }
      socket.emit("error", {
        code: "RATE_LIMITED",
        message: `Rate limit exceeded for event: ${eventName}`,
        retryAfter: rateLimiter.getResetTime(keyGenerator(socket, eventName)),
      });
    });

  const ackPayload =
    options.ackPayload ??
    ((socket: S, _eventName: string, retryAfterMs: number) =>
      speaksV5(socket)
        ? rateLimitedFailure(retryAfterMs)
        : { success: false, error: "Rate limit exceeded", code: 429 });

  const { excludeEvents, excludePrefixes, skip } = rateLimiter.options;

  io.on("connection", (connected) => {
    // The caller names the socket type its callbacks take (`S`): the sockets of the server it passes.
    const socket = connected as S;
    // Use Socket.io's built-in middleware for incoming packets
    socket.use(([eventName, ...args], next) => {
      // A client may name an event with a number, which Socket.IO accepts;
      // no listener serves one, so it passes uncounted.
      if (typeof eventName !== "string") {
        next();
        return;
      }

      // Skip excluded events
      if (excludeEvents.includes(eventName)) {
        next();
        return;
      }

      // Skip excluded prefixes (e.g., "channel:" — channels self-limit)
      if (excludePrefixes.some((prefix) => eventName.startsWith(prefix))) {
        next();
        return;
      }

      // Skip internal Socket.io events
      if (eventName.startsWith("$")) {
        next();
        return;
      }

      if (skip(eventName, args, socket)) {
        next();
        return;
      }

      const key = keyGenerator(socket, eventName);

      if (rateLimiter.check(key)) {
        next();
      } else {
        logger.warn(`Rate limit exceeded for socket ${socket.id} on event ${eventName}`);
        onRateLimitExceeded(socket, eventName);

        // Don't call next() - this drops the event
        // If there's a callback, call it with an error
        const lastArg = args[args.length - 1];
        if (typeof lastArg === "function") {
          lastArg(ackPayload(socket, eventName, rateLimiter.getResetTime(key)));
        }
      }
    });
  });

  logger.info(
    `Rate limiting enabled: ${rateLimiter.options.maxRequests} requests per ${rateLimiter.options.windowMs}ms`,
  );
}

/**
 * Create a tiered rate limiter with different limits for different event types.
 *
 * @param tiers - Map of event patterns to rate limit options
 * @param defaultOptions - Default options for events not matching any tier
 * @returns Rate limiter that applies different limits based on event name
 *
 * @example
 * ```typescript
 * const tieredLimiter = createTieredRateLimiter(
 *   {
 *     // Strict limits for write operations
 *     'create*': { maxRequests: 10, windowMs: 60000 },
 *     'update*': { maxRequests: 20, windowMs: 60000 },
 *     'delete*': { maxRequests: 5, windowMs: 60000 },
 *     // Generous limits for reads
 *     'list*': { maxRequests: 200, windowMs: 60000 },
 *     'get*': { maxRequests: 200, windowMs: 60000 },
 *   },
 *   { maxRequests: 100, windowMs: 60000 } // Default
 * );
 * ```
 */
export function createTieredRateLimiter(
  tiers: Record<string, RateLimitOptions>,
  defaultOptions: RateLimitOptions = {},
): {
  check: (key: string, eventName: string) => boolean;
  getRemaining: (key: string, eventName: string) => number;
  clear: () => void;
} {
  // Create a limiter for each tier
  const tierLimiters = new Map<string, RateLimiter>();
  const tierPatterns: Array<{ pattern: RegExp; limiter: RateLimiter }> = [];

  for (const [pattern, options] of Object.entries(tiers)) {
    const limiter = createRateLimiter({ ...defaultOptions, ...options });
    tierLimiters.set(pattern, limiter);

    // Convert glob-like pattern to regex
    const regexPattern = pattern.replace(/\*/g, ".*").replace(/\?/g, ".");
    tierPatterns.push({
      pattern: new RegExp(`^${regexPattern}$`),
      limiter,
    });
  }

  const defaultLimiter = createRateLimiter(defaultOptions);

  function getLimiterForEvent(eventName: string): RateLimiter {
    for (const { pattern, limiter } of tierPatterns) {
      if (pattern.test(eventName)) {
        return limiter;
      }
    }
    return defaultLimiter;
  }

  return {
    check(key: string, eventName: string): boolean {
      const limiter = getLimiterForEvent(eventName);
      // Include event name in key to separate limits per event type
      return limiter.check(`${key}:${eventName}`);
    },

    getRemaining(key: string, eventName: string): number {
      const limiter = getLimiterForEvent(eventName);
      return limiter.getRemaining(`${key}:${eventName}`);
    },

    clear(): void {
      for (const limiter of tierLimiters.values()) {
        limiter.clear();
      }
      defaultLimiter.clear();
    },
  };
}
