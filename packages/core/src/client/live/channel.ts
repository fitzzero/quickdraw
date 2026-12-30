// Sending on a channel (RFC 0003 section 12.5), for `useChannel` and a
// script's `channelOf` alike: fast one-way input such as cursors or typing.
// A message goes out as `qd:ch [service, channel, payload]`; while the way to
// the server is backed up (`../backlog.ts`: 64 packets, or more than 32 KiB,
// waiting) it is dropped rather than queued, which is what input superseded
// by the next message wants. Never for a write in flight, as Socket.IO's
// volatile flag drops one: of the messages sent in one tick it kept only the
// first. There is no answer; the server drops a message over its rate, with
// an invalid payload or without access, silently. Ported from 4.1's
// `useChannelSend` (4.1 `src/client/useChannelSend.ts:36`).
//
// A message is dropped, too, until the socket's own `qd:hello` has arrived:
// a reconnect's socket may speak for someone else (a session cookie that
// changed meanwhile), and a channel that requires no room takes a message
// from any signed-in socket, so Ada's input would run as Ed. `isReady` reads
// false meanwhile, though a drop keeps the last hello (`../call.ts` holds
// calls the same way; a channel message is input the next one supersedes,
// so it is dropped rather than held). One sent while the socket still
// reads connected after its engine's ping is overdue waits in Socket.IO's
// send buffer, which the next connect would send before its hello: the
// drop that follows fails it there (`failBuffered`, `../connection.ts`).
//
// A host-served channel (`serve: "host"`) goes to the host of the room its
// `requires: { room }` names instead, over this connection's way to it
// (`../host/links.ts`): dropped while no way is open, as a message is when
// the connection is backed up.
//
// React-free, and TanStack-free.

import { CLIENT_EVENTS } from "../../contract/names";
import type { ChannelFacts } from "../../contract/facts";
import { isHostServed } from "../../contract/realtime";
import { backedUp } from "../backlog";
import { callHoldOf, type ConnectionState, type QuickdrawConnection } from "../connection";
import { hostsOf } from "../host/hosts";
import { hostLinksOf } from "../host/links";
import { channelRoomOf } from "../host/rooms";

/** One channel of a service; `def` is the contract's, for a host-served one. */
export interface ChannelRoute {
  readonly service: string;
  readonly channel: string;
  readonly def?: ChannelFacts | undefined;
}

/** True while a message may go out on `connection`'s socket: connected, and its own hello in. */
function confirmedSocket(connection: QuickdrawConnection): boolean {
  return connection.socket.connected && callHoldOf(connection)?.confirmed !== false;
}

/** `isReady`: true while the socket is connected, and the server has said hello on that socket. */
export function takesMessages(
  connection: QuickdrawConnection,
  state: ConnectionState = connection.getState(),
): boolean {
  // The hello a drop keeps is the last socket's: ready once this one's own has arrived.
  return state.status === "connected" && state.hello !== null && confirmedSocket(connection);
}

/** Sends one message on `route`'s channel over `connection`, or drops it (see the top of this file). */
export function sendMessage(
  connection: QuickdrawConnection,
  { service, channel, def }: ChannelRoute,
  payload: unknown,
): void {
  const { socket } = connection;
  // Until its own hello, whom the socket speaks for is not known: the message is dropped.
  if (!confirmedSocket(connection)) {
    return;
  }
  if (def !== undefined && isHostServed(def)) {
    const room = channelRoomOf(def, payload, hostsOf(connection).rooms.keys());
    if (room !== undefined) {
      hostLinksOf(connection).send(room, service, channel, payload);
    }
    return;
  }
  // Dropped, never queued, while the way to the server is backed up.
  if (!backedUp(socket)) {
    socket.emit(CLIENT_EVENTS.channel, [service, channel, payload]);
  }
}
