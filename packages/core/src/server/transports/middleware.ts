// What every socket passes before `connection` (RFC 0003 section 8.1): the
// protocol check, then authentication. And the socket rate limiter carried
// over from 4.1 (`../rateLimit.ts`), which answers each socket in its own
// protocol's reply shape.

import type { ExtendedError } from "socket.io";
import { CLIENT_EVENTS } from "../../contract/names";
import {
  PROTOCOL_MISMATCH,
  PROTOCOL_VERSION,
  isQdHandshake,
  type AuthenticationRefused,
  type AuthenticationUnavailable,
  type ProtocolMismatch,
} from "../../protocol/version";
import type { LoopWatch } from "../devWarnings";
import { describeError } from "../pipeline/metrics";
import {
  applyRateLimitMiddleware,
  createRateLimiter,
  rateLimitedFailure,
  rateLimitKeyOf,
  type RateLimiter,
  type RateLimitOptions,
} from "../rateLimit";
import type { Principal } from "../types";
import {
  isForbiddenCredential,
  isRefusal,
  socketSessionExpiryOf,
  type ResolvePrincipal,
} from "./auth";
import { legacyFailure } from "./legacy";
import type { QuickdrawIo, QuickdrawServerSocket, SocketContext } from "./types";

type Next = (error?: ExtendedError) => void;

/** A refused handshake: Socket.IO sends `message` and `data` as the client's `connect_error`. */
function refusal(
  message: string,
  data: ProtocolMismatch | AuthenticationRefused | AuthenticationUnavailable,
): ExtendedError {
  const error: ExtendedError = new Error(message);
  error.data = data;
  return error;
}

const MISMATCH: ProtocolMismatch = Object.freeze({
  code: PROTOCOL_MISMATCH,
  expected: PROTOCOL_VERSION,
});

const UNAUTHENTICATED: AuthenticationRefused = Object.freeze({ code: "UNAUTHENTICATED" });

const UNAVAILABLE: AuthenticationUnavailable = Object.freeze({ code: "INTERNAL" });

/**
 * Reads the handshake's `auth.qd`. Protocol 5 is served. A client without
 * `auth.qd` is a 4.x client: the legacy shim serves it when `legacyWire` is
 * on, and otherwise it is refused, like a client that names another protocol
 * or sends a malformed `qd`, with `{ code: "PROTOCOL_MISMATCH", expected: 5 }`
 * as the `connect_error` data.
 */
export function protocolMiddleware(
  legacyWire: boolean,
  context: Pick<SocketContext, "logger">,
): (socket: QuickdrawServerSocket, next: Next) => void {
  return (socket, next) => {
    const auth: unknown = socket.handshake.auth;
    const qd =
      typeof auth === "object" && auth !== null ? (auth as { qd?: unknown }).qd : undefined;
    if (isQdHandshake(qd) && qd.protocol === PROTOCOL_VERSION) {
      socket.data.protocol = PROTOCOL_VERSION;
      socket.data.client = qd.client;
      next();
      return;
    }
    if (qd === undefined && legacyWire) {
      socket.data.protocol = "legacy";
      next();
      return;
    }
    const spoke = qd === undefined ? "a 4.x client (no auth.qd)" : "another protocol";
    context.logger.debug(`Refused a socket that speaks ${spoke}`, {
      category: "quickdraw.socket",
      socketId: socket.id,
    });
    next(refusal(`This server speaks quickdraw protocol ${PROTOCOL_VERSION}`, MISMATCH));
  };
}

/** Epoch milliseconds of 2001-09-09: an expiry before it was almost surely given in seconds. */
const SECONDS_LIKE = 1e12;

/**
 * Logs a socket refused because the session its `authenticate` recorded had
 * expired by the time the handshake ended: at debug, as a session that ran
 * out during a slow `loadPrincipal`; at warn for an expiry so old it was
 * likely given in seconds (a JWT's `exp`) where milliseconds are taken.
 */
function logExpired(
  context: Pick<SocketContext, "logger">,
  socket: QuickdrawServerSocket,
  expiresAt: number,
): void {
  const meta = { category: "quickdraw.socket", socketId: socket.id, expiresAt };
  if (expiresAt < SECONDS_LIKE) {
    context.logger.warn(
      "Refused a socket whose recorded session expired in 1970: recordSocketSession takes a Date or epoch milliseconds, and a JWT's exp is in seconds",
      meta,
    );
    return;
  }
  context.logger.debug("Refused a socket whose session expired during its handshake", meta);
}

/**
 * Authenticates the socket and keeps its principal on `socket.data`. A
 * failure refuses the connection with "Authentication failed", as 4.1 did,
 * and a `connect_error` data a client tells apart from a protocol mismatch:
 *
 * - `{ code: "UNAUTHENTICATED" }` for a refusal `authenticate` makes on
 *   purpose, by throwing a `QuickdrawError` with code `UNAUTHENTICATED` (a
 *   revoked session, say) or `FORBIDDEN`, as the HTTP transport takes them;
 *   it is the client's doing and logs at debug. So is a socket whose
 *   recorded session (`recordSocketSession`) expired before the handshake
 *   ended: it never connects, rather than connecting and being disconnected
 *   at once (the 5.1 audit's AUTH-4). A client signs the user out.
 * - `{ code: "INTERNAL" }` for any other failure (`authenticate` or
 *   `loadServiceAccess` threw something else: the session store or the
 *   database is down), logged at error: the credentials may well be good,
 *   so a client keeps the user and connects again later, where 5.1 signed
 *   every reconnecting user out of a short outage.
 */
export function authMiddleware(
  resolvePrincipal: ResolvePrincipal,
  context: Pick<SocketContext, "logger">,
): (socket: QuickdrawServerSocket, next: Next) => void {
  return (socket, next) => {
    const request = {
      transport: "socket",
      auth: socket.handshake.auth as Readonly<Record<string, unknown>>,
      headers: socket.handshake.headers,
      socket,
    } as const;
    resolvePrincipal(request).then(
      (principal) => {
        const expiresAt = socketSessionExpiryOf(socket);
        if (expiresAt !== undefined && expiresAt <= Date.now()) {
          logExpired(context, socket, expiresAt);
          next(refusal("Authentication failed", UNAUTHENTICATED));
          return;
        }
        socket.data.principal = principal;
        next();
      },
      (error: unknown) => {
        const refused = isRefusal(error) || isForbiddenCredential(error);
        context.logger[refused ? "debug" : "error"]("Socket authentication failed", {
          category: "quickdraw.socket",
          socketId: socket.id,
          error: describeError(error),
        });
        next(refusal("Authentication failed", refused ? UNAUTHENTICATED : UNAVAILABLE));
      },
    );
  };
}

/** The kinds of principal `P` declares, or any string when it declares none. */
type KindOf<P extends Principal> = [NonNullable<P["kind"]>] extends [never]
  ? string
  : NonNullable<P["kind"]>;

/**
 * The socket rate limiter's options, as `createServer` takes them: its
 * callbacks get the server's typed sockets, and `exemptKinds` passes every
 * event of a socket whose principal is of one of those kinds uncounted
 * (trusted machine principals, such as `"agent"` or `"runner"`).
 */
export type SocketRateLimitOptions<P extends Principal = Principal> = Omit<
  RateLimitOptions<QuickdrawServerSocket<P>>,
  "logger" | "ackPayload"
> & {
  /** Principal kinds whose sockets the limiter never counts. Default: none. */
  readonly exemptKinds?: readonly KindOf<P>[];
};

/**
 * Events the limiter never counts: channel messages, which carry their own
 * per-socket token buckets; cancellations, since dropping one only keeps a
 * call running; entity subscriptions, which a page sends once per row it
 * mounts in batches of up to 500 ids, so a board of sixty rows would trip the
 * limiter; collection subscriptions, which a page sends once per list it
 * mounts and again to page through it, and item loads, which a board holding
 * a scope's index sends per window of up to 200 ids; topic watches, which a
 * page sends once per watching query it mounts; stream subscriptions,
 * which a page sends once per feed it shows (RFC 0003 section 3); and peer
 * link relay messages, which a game sends at its tick rate and which carry
 * their own per-peer and per-socket buckets (`realtime/peerState.ts`). The
 * ones that read or authorize (`qd:sub`, `qd:col:sub`, `qd:col:items`,
 * `qd:watch`, `qd:stream:sub`) run in each socket's lane of subscription
 * work instead (`emit/lane.ts`, `limits.subscriptions`). Peer signals
 * (`qd:peer`) are counted, besides their own bucket, but a bye (`isPeerBye`).
 */
const UNLIMITED_EVENTS: readonly string[] = [
  CLIENT_EVENTS.channel,
  CLIENT_EVENTS.cancel,
  CLIENT_EVENTS.sub,
  CLIENT_EVENTS.unsub,
  CLIENT_EVENTS.collectionSub,
  CLIENT_EVENTS.collectionUnsub,
  CLIENT_EVENTS.collectionItems,
  CLIENT_EVENTS.watch,
  CLIENT_EVENTS.unwatch,
  CLIENT_EVENTS.streamSub,
  CLIENT_EVENTS.streamUnsub,
  CLIENT_EVENTS.relay,
];

/**
 * A peer link's bye (`qd:peer` whose `sig` is `{ bye: true }`), which the
 * limiter passes uncounted: it only ends what the server holds for the pair,
 * so refusing it would keep the pair's place, and the peer signals' own
 * bucket still holds it (past it the pair ends, untold).
 */
function isPeerBye(eventName: string, args: readonly unknown[]): boolean {
  const frame = args[0] as { readonly sig?: { readonly bye?: unknown } } | null | undefined;
  return eventName === CLIENT_EVENTS.peer && frame?.sig?.bye === true;
}

function isLegacy(socket: { readonly data: unknown }): boolean {
  return (socket.data as Partial<QuickdrawServerSocket["data"]>).protocol === "legacy";
}

/** 4.1's default notice, which 4.x clients listen for; v5 clients read the acknowledgement instead. */
function noticeForLegacyClients(
  limiter: RateLimiter<QuickdrawServerSocket>,
  keyOf: (socket: QuickdrawServerSocket, eventName: string) => string,
): NonNullable<RateLimitOptions<QuickdrawServerSocket>["onRateLimitExceeded"]> {
  return (socket, eventName) => {
    if (isLegacy(socket)) {
      socket.emit("error", {
        code: "RATE_LIMITED",
        message: `Rate limit exceeded for event: ${eventName}`,
        retryAfter: limiter.getResetTime(keyOf(socket, eventName)),
      });
    }
  };
}

/** What the socket rate limiter is given: the logger, and the dispatcher's loop watch. */
export interface SocketLimitContext extends Pick<SocketContext, "logger"> {
  /** Counts each refusal, and warns in development when one socket keeps getting refused. */
  readonly loops?: Pick<LoopWatch, "refused">;
}

/**
 * Applies the socket rate limiter, answering a dropped call in its client's
 * reply shape. Each refusal is counted by the dispatcher's loop watch
 * (`../devWarnings.ts`). A socket whose principal's kind is in
 * `exemptKinds` is never counted, so never refused.
 */
export function applySocketRateLimit(
  io: QuickdrawIo,
  options: SocketRateLimitOptions,
  context: SocketLimitContext,
): void {
  const { skip, exemptKinds, ...limits } = options;
  const exempt = new Set<string>(exemptKinds);
  const isExempt = (socket: QuickdrawServerSocket): boolean => {
    const kind = socket.data.principal?.kind;
    return kind !== undefined && exempt.has(kind);
  };
  const limiter = createRateLimiter<QuickdrawServerSocket>({
    ...limits,
    excludeEvents: [...UNLIMITED_EVENTS, ...(options.excludeEvents ?? [])],
    skip: (eventName, args, socket) =>
      isPeerBye(eventName, args) || isExempt(socket) || skip?.(eventName, args, socket) === true,
  });
  const keyOf = rateLimitKeyOf(options);
  const notice = options.onRateLimitExceeded ?? noticeForLegacyClients(limiter, keyOf);
  applyRateLimitMiddleware(io, limiter, {
    logger: context.logger,
    keyGenerator: keyOf,
    onRateLimitExceeded: (socket, eventName) => {
      context.loops?.refused(socket.id, eventName);
      notice(socket, eventName);
    },
    ackPayload: (socket, _eventName, retryAfterMs) =>
      isLegacy(socket)
        ? legacyFailure("RATE_LIMITED", "Rate limit exceeded")
        : rateLimitedFailure(retryAfterMs),
  });
}
