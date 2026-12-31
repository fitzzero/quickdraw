// `channelOf(live, { contract, channel })` (RFC 0003 sections 11.5 and
// 12.5): a contract's channel for a client without React, what `useChannel`
// is to a component and made of the same code (`channel.ts`): when a message
// goes out, when it is dropped, and that a host-served channel reaches the
// host of its room.
//
// React-free, and TanStack-free.

import type { AnyContract } from "../../contract/defineContract";
import type { ContractFacts } from "../../contract/facts";
import type { ChannelInputOf, ChannelName } from "../../contract/infer";
import { sendMessage, takesMessages, type ChannelRoute } from "./channel";
import { holdingOf, type Holding } from "./holding";
import type { LiveData } from "./stores";

/** The channel {@link channelOf} sends on. */
export interface ChannelTarget<C extends AnyContract, K extends ChannelName<C>> {
  readonly contract: C;
  readonly channel: K;
}

/** A contract's channel, over the connection of one live data. */
export interface LiveChannel<Payload> {
  /**
   * Sends one message. It is dropped, never kept for later, while `isReady`
   * is false and while the connection is backed up; one for a room's host,
   * while no way to the host is open.
   */
  send(payload: Payload): void;
  /** True while the socket is connected and the server has said hello on that socket. */
  readonly isReady: boolean;
  /**
   * Calls `listener` with `isReady`: first once this has returned, then as it
   * changes, `false` when the connection drops and `true` on the next one's
   * hello. A channel that requires a room takes a message only once a method
   * joined this socket to it (`holdJoin`).
   */
  onReady(listener: (isReady: boolean) => void): Holding<boolean>;
}

/**
 * Channel `target.channel` of `target.contract`, sent over the connection of
 * `live`: a live store's, or a provider's (`useQuickdraw().live`). It holds nothing, so there is nothing to release but what
 * `onReady` returns. Throws a `TypeError` for a channel the contract does not
 * declare.
 *
 * @example
 * const cursor = channelOf(live, { contract: task, channel: "cursor" });
 * canvas.addEventListener("pointermove", ({ x, y }) => cursor.send({ x, y }));
 */
export function channelOf<C extends AnyContract, K extends ChannelName<C>>(
  live: LiveData,
  target: ChannelTarget<C, K>,
): LiveChannel<ChannelInputOf<C, K>> {
  const { connection } = live;
  const { channel } = target;
  const contract: ContractFacts = target.contract;
  const def = Object.hasOwn(contract.channels, channel) ? contract.channels[channel] : undefined;
  if (def === undefined) {
    throw new TypeError(`channelOf: ${contract.name} declares no channel ${channel}`);
  }
  const route: ChannelRoute = { service: contract.name, channel, def };
  return Object.freeze({
    send(payload: ChannelInputOf<C, K>): void {
      sendMessage(connection, route, payload);
    },
    get isReady(): boolean {
      return takesMessages(connection);
    },
    onReady: (listener: (isReady: boolean) => void): Holding<boolean> =>
      holdingOf(
        {
          connection,
          read: () => takesMessages(connection),
          listen: () => () => undefined,
          letGo: () => undefined,
        },
        listener,
      ),
  });
}
