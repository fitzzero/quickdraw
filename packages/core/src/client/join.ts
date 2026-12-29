"use client";

// `useJoin(member, input, options)` (RFC 0003 sections 11 and 12.5): runs a
// joining call (a method whose handler puts the calling socket in an app
// room with `ctx.rooms.join`, a game's `watchWorld`, a board's `enterBoard`)
// on every `qd:hello`, not on every render, while a query's cached answer
// would still look fine and nothing would read it again. 4.1 apps re-joined
// from `isConnected` effects by hand. When it joins, and what is shown of it,
// is `joins.ts`, which a script's `holdJoin` uses too. The hook adds:
//
// - a new input (compared by value, as query keys are) joins again, from its
//   first render, with nothing of the last input's answer;
// - `enabled: false` joins nothing, and `retry()` does nothing then;
//   unmounting or disabling it stops the re-joins, and leaves no room: leave
//   with a call of its own, or let the server's `onRoomLeave` follow the
//   socket's disconnect.
//
// It calls through `member.call`, so it works on a mock client's members
// too, whose provider gives a hello per session.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConnectionState, useQuickdrawContext } from "./context";
import { shownJoin, startJoins, type JoinSnapshot, type JoinState } from "./joins";
import { hashKey } from "./keys";

export type { JoinStatus } from "./joins";

/**
 * A member `useJoin` can run: any query or mutation member of the typed
 * client (`qd.game.watchWorld`), or of a mock client.
 */
export interface JoinMember<Input, Output> {
  call(input: Input): Promise<Output>;
}

/** Options of {@link useJoin}. */
export interface UseJoinOptions<Output> {
  /**
   * Joins only while true. Turning it false stops the re-joins (it does not
   * leave the room); turning it true again joins at once. Default `true`.
   */
  readonly enabled?: boolean;
  /** Called with what each successful join returned: once per socket. */
  readonly onJoined?: (data: Output) => void;
}

/**
 * What {@link useJoin} returns: the join of the current input, `"idle"` while
 * `enabled` is false too, and `retry`. `data` shows only for the input it ran
 * with (by value).
 */
export interface UseJoinResult<Output> extends JoinSnapshot<Output> {
  /**
   * Runs the call again now on the current socket: after a refusal the user
   * can act on (the room was full, a grant was missing). Does nothing while
   * there is no socket to join with (before the first hello, while
   * reconnecting) or `enabled` is false, since the next hello joins anyway.
   */
  readonly retry: () => void;
}

/** What one run of `useJoin`'s effect reads of its latest render. */
interface Latest<Input, Output> {
  readonly input: Input;
  readonly onJoined: ((data: Output) => void) | undefined;
}

/**
 * Runs `member.call(input)` on every `qd:hello` of the provider's connection
 * (the first one, every reconnect, new credentials) and when `input`
 * changes by value: the joining call of an app room, which a new socket must
 * make again. Not on re-renders.
 *
 * @example
 * // the socket is in the board's room on every connection, so its events and channel reach it
 * const board = useJoin(qd.task.enterBoard, { projectId });
 * if (board.status === "error") return <p>{board.error?.message}</p>;
 */
export function useJoin<Input, Output>(
  member: JoinMember<Input, Output>,
  input: Input,
  options: UseJoinOptions<Output> = {},
): UseJoinResult<Output> {
  const { connection } = useQuickdrawContext("useJoin");
  const connectionState = useConnectionState(connection);
  const enabled = options.enabled !== false;
  const key = hashKey([input]);
  const latest = useRef<Latest<Input, Output>>({ input, onJoined: options.onJoined });
  useEffect(() => {
    latest.current = { input, onJoined: options.onJoined };
  });
  const [state, setState] = useState<JoinState<Output> | undefined>(undefined);
  // The joins of the effect running now, for `retry`; none while disabled.
  const running = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    const run = {
      call: () => member.call(latest.current.input),
      joined: (data: Output) => latest.current.onJoined?.(data),
    };
    const joins = startJoins(connection, run, key, setState);
    running.current = joins.retry;
    return () => {
      joins.stop();
      if (running.current === joins.retry) {
        running.current = undefined;
      }
    };
  }, [connection, member, enabled, key]);
  const retry = useCallback((): void => {
    running.current?.();
  }, []);
  const { status, isJoined, data, error } = shownJoin(state, {
    key,
    connection: connectionState,
    socketId: connection.socket.id,
    enabled,
  });
  return useMemo(
    () => ({ status, isJoined, data, error, retry }),
    [status, isJoined, data, error, retry],
  );
}
