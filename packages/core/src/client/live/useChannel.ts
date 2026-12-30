"use client";

// `qd.<service>.<channel>.useChannel()` (RFC 0003 section 12.5): sends on a
// channel from a component, and says when it may. When a message goes out and
// when it is dropped is `channel.ts`, which a script's `channelOf` uses too.

import { useCallback, useMemo } from "react";
import type { ChannelFacts } from "../../contract/facts";
import { useConnectionState, useQuickdrawContext } from "../context";
import { sendMessage, takesMessages } from "./channel";

/** What `useChannel` returns. */
export interface UseChannelResult<Payload> {
  /**
   * Sends one message; does nothing while the socket is not connected, or
   * its own hello has not arrived yet (a reconnect's socket may speak for
   * another user), or while the connection is backed up. Stable across
   * renders.
   */
  send(payload: Payload): void;
  /** True while the socket is connected and the server has said hello on that socket. */
  readonly isReady: boolean;
}

/** One channel of a service, as its member sends on it; `def` is the contract's, for a host-served one. */
export function useChannel<Payload>(
  service: string,
  channel: string,
  def?: ChannelFacts,
): UseChannelResult<Payload> {
  const { connection } = useQuickdrawContext(`${service}.${channel}.useChannel`);
  const state = useConnectionState(connection);
  const send = useCallback(
    (payload: Payload) => {
      sendMessage(connection, { service, channel, def }, payload);
    },
    [connection, service, channel, def],
  );
  const isReady = takesMessages(connection, state);
  return useMemo(() => ({ send, isReady }), [send, isReady]);
}
