// The client's lane of subscription events (RFC 0003 section 8.2). The server
// runs `qd:sub`, `qd:col:sub`, `qd:col:items`, `qd:watch` and
// `qd:stream:sub` in a lane per socket:
// `limits.subscriptions.maxInFlight` (8) at once and `maxQueued` (64)
// waiting, then `RATE_LIMITED`. A page that mounts a board can ask for more
// than that in one tick, so the client keeps a lane of its own in front of it:
//
// - at most `maxInFlight` events (from the server's `qd:hello`, 8 before it
//   arrives) await their acknowledgement; the others wait here, in order, so
//   the server's queue never fills;
// - nothing is sent while the connection's `subscription` backoff lasts
//   (after a `RATE_LIMITED` answer): the lane waits it out, then goes on;
// - nothing is sent while the socket is down: an event whose turn comes then
//   is answered at once with an error, and its sender subscribes again when
//   the socket connects (the server forgets a socket's subscriptions anyway);
//   closing the connection answers every waiting event that way at once, and
//   leaves no timer behind.
//
// Unsubscribe events (`qd:unsub`, `qd:col:unsub`, `qd:unwatch`,
// `qd:stream:unsub`) are not in the server's lane, and never wait here
// (`leave`): sent past a subscribe that still waits, one would reach the
// server first, and the subscribe would then join a room nobody leaves. So
// what is let go of is taken out of the events that wait, and the unsubscribe
// is sent at once when a subscribe for it went out on this socket, and not at
// all otherwise.
//
// React-free: the connection owns one; the change topics (`watch.ts`) and the
// live data (`live/`) send through it.

import type { CLIENT_EVENTS } from "../contract/names";
import { isRecord } from "../protocol/guards";
import { MAX_SUBSCRIBE_IDS, type HelloFrame } from "../protocol/version";
import type { BackoffKind } from "./backoff";
import type { QuickdrawSocket } from "./connection";
import { notifyEach } from "./watch";

/** How many subscription events a lane sends at once before the server's `qd:hello` says. */
export const DEFAULT_SUBSCRIPTION_LANE = 8;

/** The events that run in the server's subscription lane. */
export type SubscriptionEvent =
  | typeof CLIENT_EVENTS.sub
  | typeof CLIENT_EVENTS.collectionSub
  | typeof CLIENT_EVENTS.collectionItems
  | typeof CLIENT_EVENTS.watch
  | typeof CLIENT_EVENTS.streamSub;

/** The events that end subscriptions. They pass the lane (`SubscriptionLane.leave`). */
export type UnsubscribeEvent =
  | typeof CLIENT_EVENTS.unsub
  | typeof CLIENT_EVENTS.collectionUnsub
  | typeof CLIENT_EVENTS.unwatch
  | typeof CLIENT_EVENTS.streamUnsub;

/**
 * Receives what came back for one subscription event: an error (no answer
 * in time, the socket dropped, it was down when the event's turn came, or
 * the event was let go of while it waited: `isLetGo`) or the server's reply.
 * `frame` is the frame as it was sent: a `qd:sub` whose ids were partly let go
 * of while it waited names only the others, and the reply answers those.
 */
export type LaneCallback = (error: Error | null, reply: unknown, frame: object) => void;

/** What a lane needs of its connection. */
export interface LaneHost {
  readonly socket: QuickdrawSocket;
  /** How long to wait for an acknowledgement. */
  timeoutMs(): number;
  /** The server's `qd:hello` on the current credentials, or `null` before it arrives. */
  hello(): HelloFrame | null;
  backoffRemaining(kind: BackoffKind): number;
}

/** A connection's lane of subscription events. */
export interface SubscriptionLane {
  /**
   * Sends `event` with `frame` once a slot is free, and calls `done` with
   * what comes back. `done` is called exactly once, and never synchronously
   * from `send` unless the socket is down.
   */
  send(event: SubscriptionEvent, frame: object, done: LaneCallback): void;
  /**
   * Ends the subscriptions `frame` names. Those still waiting for a slot are
   * never sent: a waiting `qd:sub` loses the ids, and an event that names
   * nothing else is answered with an error `isLetGo` knows. `event` is sent at
   * once for those the server may know of, which a subscribe was sent for on
   * the current socket, and not at all when there are none. Returns whether
   * it was sent: `left` is then called with the server's answer, which comes
   * after everything the server sent for them.
   */
  leave(event: UnsubscribeEvent, frame: object, left?: () => void): boolean;
  /** Events sent and not answered yet. */
  inFlight(): number;
  /** Events waiting for a slot. */
  waiting(): number;
  /**
   * The connection closed: answers every event waiting for a slot as if the
   * socket were down (their senders subscribe again on the next connect),
   * and stops waiting out a backoff.
   */
  stop(): void;
}

/** The subscription limits a server announced, checked: they came over the network. */
export interface SubscriptionLimits {
  /** Subscription events one socket may have running at once. */
  readonly maxInFlight: number;
  /** Ids one `qd:sub` may name. */
  readonly maxSubscribeIds: number;
}

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/** The limits `hello` announces, or the defaults where it says nothing usable. */
export function subscriptionLimits(hello: HelloFrame | null): SubscriptionLimits {
  const limits: unknown = hello?.limits;
  const record = isRecord(limits) ? limits : {};
  const lane = isRecord(record.subscriptions) ? record.subscriptions : {};
  return {
    maxInFlight: positiveInteger(lane.maxInFlight, DEFAULT_SUBSCRIPTION_LANE),
    maxSubscribeIds: positiveInteger(record.maxSubscribeIds, MAX_SUBSCRIBE_IDS),
  };
}

interface Pending {
  readonly event: SubscriptionEvent;
  /** Replaced, with its keys, when some of its ids are let go of while it waits. */
  frame: object;
  /** What the frame is about (`keysOf`). */
  keys: readonly string[];
  readonly done: LaneCallback;
}

/** The untyped face of a socket: the lane sends every subscription event through one call. */
interface Emitter {
  emit(event: string, frame: object, ack?: (error: Error | null, reply: unknown) => void): void;
}

/** The fields that say what a frame of the lane is about, whatever its event. */
interface TargetFrame {
  readonly s: string;
  readonly ids?: readonly string[];
  readonly revs?: readonly unknown[];
  readonly c?: string;
  readonly topic?: string;
  readonly stream?: string;
  readonly scope?: string;
}

/**
 * One key for each subscription a frame is about, the same in the subscribe
 * and in the unsubscribe that ends it: a key per id for rows, and one for a
 * scope (`qd:col:items` names ids too, of items in its scope), topic or feed.
 */
function keysOf(frame: object): string[] {
  const { s, c, topic, stream, scope, ids } = frame as TargetFrame;
  return (c === undefined && ids ? ids : [""]).map((id) =>
    JSON.stringify([s, c, topic, stream, scope, id]),
  );
}

/** A frame of rows with the ids at the positions `keep` accepts, each with its revision. */
function withIds(frame: object, keep: (_: unknown, position: number) => boolean): object {
  const { ids, revs } = frame as TargetFrame;
  return { ...frame, ids: ids?.filter(keep), ...(revs && { revs: revs.filter(keep) }) };
}

/** The error of an event that was let go of (`leave`) while it waited for a slot. */
const LET_GO = new Error("Let go of before it was sent");

/** True for the error of an event that was let go of before it was sent: nobody wants its answer. */
export function isLetGo(error: Error | null): boolean {
  return error === LET_GO;
}

/** The error a sender gets for an event the lane did not send because the socket was down. */
function notConnected(): Error {
  return new Error("The socket is not connected; the event was not sent");
}

/** Creates the subscription lane of one connection. */
export function createSubscriptionLane(host: LaneHost): SubscriptionLane {
  const queue: Pending[] = [];
  let inFlight = 0;
  let backoffTimer: ReturnType<typeof setTimeout> | undefined;
  /** The keys a subscribe was sent for on socket `sentOn`, and that were not left since. */
  const sent = new Set<string>();
  let sentOn: string | undefined;

  /** Forgets what was sent on an earlier socket: the server forgot it too. */
  function checkSocket(): void {
    if (host.socket.id !== sentOn) {
      sentOn = host.socket.id;
      sent.clear();
    }
  }

  const answer = (pending: Pending, error: Error | null, reply: unknown): void => {
    notifyEach([pending.done], (done) => {
      done(error, reply, pending.frame);
    });
  };

  function sendOne(pending: Pending): void {
    inFlight += 1;
    checkSocket();
    for (const key of pending.keys) {
      sent.add(key);
    }
    const emitter = host.socket.timeout(host.timeoutMs()) as unknown as Emitter;
    emitter.emit(pending.event, pending.frame, (error, reply) => {
      inFlight -= 1;
      answer(pending, error, reply);
      pump();
    });
  }

  function waitForBackoff(wait: number): void {
    backoffTimer ??= setTimeout(() => {
      backoffTimer = undefined;
      pump();
    }, wait);
  }

  function dropAll(): void {
    for (const dropped of queue.splice(0)) {
      answer(dropped, notConnected(), undefined);
    }
  }

  /** Takes the keys `left` out of the events that wait; answers those that are about nothing else. */
  function dropWaiting(left: ReadonlySet<string>): void {
    for (const pending of queue.splice(0)) {
      const { frame, keys } = pending;
      const stays = keys.filter((key) => !left.has(key));
      if (stays.length === 0) {
        answer(pending, LET_GO, undefined);
        continue;
      }
      if (stays.length < keys.length) {
        pending.frame = withIds(frame, (_, position) => !left.has(keys[position] as string));
        pending.keys = stays;
      }
      queue.push(pending);
    }
    if (queue.length === 0) {
      clearTimeout(backoffTimer);
      backoffTimer = undefined;
    }
  }

  function pump(): void {
    const { maxInFlight } = subscriptionLimits(host.hello());
    while (queue.length > 0 && inFlight < maxInFlight) {
      if (!host.socket.connected) {
        dropAll();
        return;
      }
      const wait = host.backoffRemaining("subscription");
      if (wait > 0) {
        waitForBackoff(wait);
        return;
      }
      sendOne(queue.shift() as Pending);
    }
  }

  return Object.freeze({
    send(event: SubscriptionEvent, frame: object, done: LaneCallback): void {
      queue.push({ event, frame, keys: keysOf(frame), done });
      pump();
    },
    leave(event: UnsubscribeEvent, frame: object, left?: () => void): boolean {
      checkSocket();
      const keys = keysOf(frame);
      const known = keys.map((key) => sent.delete(key));
      dropWaiting(new Set(keys));
      const sends = known.includes(true) && host.socket.connected;
      if (sends) {
        const rest = known.includes(false)
          ? withIds(frame, (_, position) => known[position] === true)
          : frame;
        (host.socket as unknown as Emitter).emit(
          event,
          rest,
          ...(left === undefined ? [] : [left]),
        );
      }
      return sends;
    },
    inFlight: () => inFlight,
    waiting: () => queue.length,
    stop(): void {
      clearTimeout(backoffTimer);
      backoffTimer = undefined;
      dropAll();
    },
  });
}
