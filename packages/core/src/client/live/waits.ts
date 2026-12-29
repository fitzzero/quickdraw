// Who waits for an answer (RFC 0003 section 11.5). A script's `refresh()` of
// a row or a query resolves with the answer to a request sent after it was
// called, never with one that was on its way already: that may have been read
// before what the script wants to see. Whoever sends the requests numbers
// them, from 1.
//
// React-free, and TanStack-free.

/** Who waits for one row, or one query. */
export interface Waits {
  /** Resolves once a request numbered above `sent` is answered, or nothing will be (`end`). */
  after(sent: number): Promise<void>;
  /** Request number `turn` was answered, with what was asked for or a refusal. */
  answered(turn: number): void;
  /** Lets everybody go: it is held no more, or the connection closed. */
  end(): void;
}

export function createWaits(): Waits {
  const waiting = new Map<() => void, number>();
  const answered = (turn: number): void => {
    for (const [resolve, sent] of waiting) {
      if (sent < turn) {
        waiting.delete(resolve);
        resolve();
      }
    }
  };
  return Object.freeze({
    after: (sent: number) =>
      new Promise<void>((resolve) => {
        waiting.set(resolve, sent);
      }),
    answered,
    end(): void {
      answered(Number.POSITIVE_INFINITY);
    },
  });
}
