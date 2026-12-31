// Who waits for an answer (RFC 0003 section 11.5). The `refresh()` of a row,
// a query or a feed resolves with the answer to a request sent after it was called,
// never with one that was on its way already: that may have been read before
// what the caller wants to see. Whoever sends the requests numbers them, from
// 1. Nobody waits for an answer that no connection is coming to bring
// (`answeredOrGone`, for a scope's too): who shows a spinner meanwhile would
// show it for ever.
//
// React-free, and TanStack-free.

import { mayConnect, type QuickdrawConnection } from "../connection";

/** Who waits for one row, one query or one feed. */
export interface Waits {
  /** Calls `done` once a request numbered above `sent` is answered, or nobody holds it any more (`end`). */
  after(sent: number, done: () => void): void;
  /** Request number `turn` was answered, with what was asked for or a refusal. */
  answered(turn: number): void;
  /** Lets everybody go: it is held no more. */
  end(): void;
}

export function createWaits(): Waits {
  const waiting = new Map<() => void, number>();
  const answered = (turn: number): void => {
    for (const [done, sent] of waiting) {
      if (sent < turn) {
        waiting.delete(done);
        done();
      }
    }
  };
  return Object.freeze({
    after(sent: number, done: () => void): void {
      waiting.set(done, sent);
    },
    answered,
    end(): void {
      answered(Number.POSITIVE_INFINITY);
    },
  });
}

/** True while no connection is coming that could bring an answer (`mayConnect`). */
export function isGone(connection: QuickdrawConnection): boolean {
  return !connection.socket.connected && !mayConnect(connection);
}

/**
 * Resolves once `ask` calls what it is given, as the answer to what it asked
 * for arrives, or as soon as no connection is coming, by the rule a call
 * fails by (`mayConnect`): the app closed it or has not opened it yet, or the
 * server ended the session or refused it for good. One that was lost and is
 * coming back is waited for.
 */
export function answeredOrGone(
  connection: QuickdrawConnection,
  ask: (answered: () => void) => void,
): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      stop();
      resolve();
    };
    const check = (): void => {
      if (isGone(connection)) {
        done();
      }
    };
    const stop = connection.subscribe(check);
    ask(done);
    check();
  });
}
