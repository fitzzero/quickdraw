// Sending an unsubscribe event (RFC 0003 section 8.2). A subscribe can still
// wait in the connection's lane (`lane.ts`) when the page lets go of what it
// asks for. Sent before it, the unsubscribe would end nothing, and the socket
// would keep a room for something nobody shows: so it goes out after the
// events that wait then.
//
// React-free.

import type { CLIENT_EVENTS } from "../contract/names";
import type { QuickdrawSocket } from "./connection";
import type { SubscriptionLane } from "./lane";

/** The events that end what a subscription event began. */
type UnsubscribeEvent =
  | typeof CLIENT_EVENTS.unsub
  | typeof CLIENT_EVENTS.collectionUnsub
  | typeof CLIENT_EVENTS.unwatch
  | typeof CLIENT_EVENTS.streamUnsub;

/** What puts an unsubscribe event in a lane's order. */
const ORDERS = new WeakMap<SubscriptionLane, (leave: () => void) => void>();

/**
 * Sends an unsubscribe event, after the subscription events that wait in the
 * connection's lane now; at once when none does. With the socket down it is
 * not sent: the server has forgotten the socket's subscriptions.
 */
export function sendUnsubscribe(
  socket: QuickdrawSocket,
  lane: SubscriptionLane,
  event: UnsubscribeEvent,
  frame: object,
): void {
  const leave = (): void => {
    if (socket.connected) {
      (socket as unknown as Emitter).emit(event, frame);
    }
  };
  (ORDERS.get(lane) ?? ((run) => run()))(leave);
}

/** The untyped face of a socket: one call sends every unsubscribe event. */
interface Emitter {
  emit(event: string, frame: object): void;
}

/** `order` puts the unsubscribe events of `lane`'s connection among those that wait in it. */
export function orderUnsubscribes(
  lane: SubscriptionLane,
  order: (leave: () => void) => void,
): void {
  ORDERS.set(lane, order);
}
