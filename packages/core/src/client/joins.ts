// A joining call on every connection (RFC 0003 sections 11 and 12.5), for
// `useJoin` (`join.ts`) and a script's `holdJoin` (`live/holdJoin.ts`)
// alike. An app room belongs to one socket: a reconnect (a lost network, a
// `qd:rotate`, new credentials) is a new socket in no room, which hears none
// of the room's events and whose channel messages that require the room are
// dropped. So the call whose handler joins the room (`ctx.rooms.join`) runs
// again on every `qd:hello`.
//
// - Each hello runs the call once more (`connection.onHello`). A failure
//   shows as `error` until the next hello; `RATE_LIMITED` is tried again
//   once its backoff ends, on the socket it was refused on.
// - `status` is the current socket's: `"idle"` while there is no socket to
//   join with (before the first hello, while reconnecting), `"joining"` while
//   the call runs, then `"joined"` or `"error"`. `data` is what the last
//   successful call returned, kept through a reconnect: it belongs to the
//   user whose hello the join ran under (`userOf`, anonymous included) and
//   to the input it ran with (by value), and shows only for both. New
//   credentials hide it until their hello, and the next user's joins start
//   from nothing.
// - `retry()` runs the call again at once on the current socket, for a join
//   that was refused (finding F6.3 of the quickdraw-chat migration). It does
//   nothing while there is no socket to join with: the next hello joins
//   anyway.
// - A join answered after its hello was replaced (new credentials clear it
//   before the old socket closes, a reconnect brings another) is dropped:
//   its data and `joined` are another user's or another socket's.
// - It never leaves a room: `stop` ends the re-joins only.
//
// React-free, and TanStack-free.

import { QuickdrawError } from "../protocol/errors";
import { DEFAULT_BACKOFF_MS, retryAfterOf } from "./backoff";
import { userOf } from "./cacheSession";
import type { ConnectionState, QuickdrawConnection } from "./connection";

/** Where a join stands on the current socket. */
export type JoinStatus = "idle" | "joining" | "joined" | "error";

/** What is shown of a join, by `holdJoin` and `useJoin` alike. */
export interface JoinSnapshot<Output> {
  /**
   * The current socket's join: `"idle"` while there is no socket to join
   * with (before the first hello, while reconnecting), `"joining"` while the
   * call runs, `"joined"` once it succeeded, `"error"` when it failed (see
   * `error`).
   */
  readonly status: JoinStatus;
  /** `status === "joined"`. */
  readonly isJoined: boolean;
  /**
   * What the last successful call returned, on this socket or an earlier
   * one: shown only while the connection's hello names the user the call ran
   * as, so never to another user, nor while new credentials await their
   * hello.
   */
  readonly data: Output | undefined;
  /** Why the call failed on the current socket; `null` otherwise. */
  readonly error: QuickdrawError | null;
}

/** The last join: the socket, the user it ran as and the input it ran with, and how it went. */
export interface JoinState<Output> {
  readonly socketId: string | undefined;
  /** The user the hello it ran under names (`null`: anonymous), whose `data` it holds. */
  readonly userId: string | null;
  /** The key of the input it ran with (`hashKey([input])`), whose `data` it holds. */
  readonly key: string;
  readonly status: Exclude<JoinStatus, "idle">;
  readonly data: Output | undefined;
  readonly error: QuickdrawError | null;
}

/** What each join runs. */
export interface JoinRun<Output> {
  call(): Promise<Output>;
  /** Hears what each successful join returned: once per socket. */
  joined(data: Output): void;
}

/** Writes the last join's state, made from the one before it. */
type SetJoin<Output> = (
  next: (previous: JoinState<Output> | undefined) => JoinState<Output>,
) => void;

function failureOf(error: unknown): QuickdrawError {
  return error instanceof QuickdrawError
    ? error
    : new QuickdrawError("INTERNAL", error instanceof Error ? error.message : String(error));
}

/**
 * Joins on every hello of `connection` from now on, with the input of `key`,
 * until `stop`; `retry` joins again at once, while there is a socket to join
 * with.
 */
export function startJoins<Output>(
  connection: QuickdrawConnection,
  run: JoinRun<Output>,
  key: string,
  setState: SetJoin<Output>,
): { readonly retry: () => void; readonly stop: () => void } {
  let attempt = 0;
  let stopped = false;
  let again: ReturnType<typeof setTimeout> | undefined;
  const join = (): void => {
    clearTimeout(again);
    attempt += 1;
    const mine = attempt;
    const socketId = connection.socket.id;
    // New credentials clear the hello at once, before the old socket closes: a reply that
    // arrives then is the last user's join, never this one's data or joined.
    const { hello } = connection.getState();
    const userId = userOf(hello);
    const current = (): boolean =>
      !stopped && mine === attempt && connection.getState().hello === hello;
    // What the last join returned stays only for the same user and input: never another's.
    const kept = (previous: JoinState<Output> | undefined): Output | undefined =>
      previous?.userId === userId && previous.key === key ? previous.data : undefined;
    const base = { socketId, userId, key };
    setState((previous) => ({ ...base, status: "joining", data: kept(previous), error: null }));
    run.call().then(
      (data) => {
        if (current()) {
          setState(() => ({ ...base, status: "joined", data, error: null }));
          run.joined(data);
        }
      },
      (error: unknown) => {
        if (!current()) {
          return;
        }
        const failure = failureOf(error);
        setState((previous) => ({
          ...base,
          status: "error",
          data: kept(previous),
          error: failure,
        }));
        if (failure.code === "RATE_LIMITED") {
          again = setTimeout(
            () => {
              // Only on the socket it was refused on: a new one's hello joins anyway.
              if (current() && connection.socket.id === socketId) {
                join();
              }
            },
            retryAfterOf(failure) ?? DEFAULT_BACKOFF_MS,
          );
        }
      },
    );
  };
  const stopHellos = connection.onHello(join);
  const stopStates = connection.subscribe(() => {
    // The socket it was refused on is gone: nothing waits for it, nor keeps a script running.
    if (connection.getState().status !== "connected") {
      clearTimeout(again);
    }
  });
  return {
    retry: () => {
      const { status, hello } = connection.getState();
      if (!stopped && status === "connected" && hello !== null) {
        join();
      }
    },
    stop: () => {
      stopped = true;
      clearTimeout(again);
      stopHellos();
      stopStates();
    },
  };
}

/** What a join is shown for: its input's key, and the connection's state and socket. */
export interface JoinView {
  readonly key: string;
  readonly connection: Pick<ConnectionState, "status" | "hello">;
  readonly socketId: string | undefined;
  /** False for a hook that joins nothing now (`enabled: false`). */
  readonly enabled?: boolean;
}

/** What is shown of `state`, the last join: for the input of `view`'s key, on the socket held now. */
export function shownJoin<Output>(
  state: JoinState<Output> | undefined,
  { key, connection, socketId, enabled = true }: JoinView,
): JoinSnapshot<Output> {
  // The last join is this input's, or another's: a hook's next effect joins the new one.
  const ofInput = state?.key === key ? state : undefined;
  const onSocket =
    enabled &&
    connection.status === "connected" &&
    state !== undefined &&
    state.socketId === socketId;
  const shown = onSocket ? ofInput : undefined;
  // A new input on this socket joins from its first render, with nothing of the last one's.
  const status = onSocket ? (shown?.status ?? "joining") : "idle";
  // Only to the user it ran as, while a hello names them, and for the input it ran with: never
  // while new credentials await their hello, nor for another input.
  const data =
    connection.hello !== null && userOf(connection.hello) === ofInput?.userId
      ? ofInput.data
      : undefined;
  return { status, isJoined: status === "joined", data, error: shown?.error ?? null };
}
