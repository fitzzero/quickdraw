// A write on its way to the database. Before it's sent it isn't stored, and
// after its answer everybody knows what became of it. In between nobody does,
// and the line may break there, or go silent without a word: the write is
// stored then, or it isn't, or its COMMIT arrives a minute later.
//
// Whoever sends a write follows it with `sending`, and says how it ended.
// When nobody knows, the writes are handed to the sink they'd have been
// flushed to (`FlushSink.lost`), which looks for them (`lostWrites.ts`).

import { errorText, type Logger } from "../../contract/logger";
import { originOf } from "./flush";
import type { Doubt } from "./flushSink";
import type { UnitOfWorkScope, WriteRecord } from "./types";

/**
 * So long a write may be on its way until it counts as one that nobody knows
 * about, though no error has come. A line that goes silent says nothing: `pg`
 * would wait for ever, and a query's own limit is many seconds. What's taken
 * from somebody can't wait for that.
 */
export const LATE_MS = 1_000;

/** The records of a write on its way, as far as they are known without its answer. Asked for once nobody knows. */
export type Tried = () => readonly WriteRecord[];

/** A write, or the COMMIT of a transaction, that is on its way. */
export interface Sent {
  /** Its end is known: it's stored, or refused, or it was never sent. */
  known(): void;
  /** It failed, and nobody knows whether it's stored. */
  lost(): void;
}

/**
 * Follows a write that is sent now, for the sink of `scope`, which must ask for
 * lost ones. That gets `writes()` once: when `lost` is called or
 * {@link LATE_MS} have passed, whichever comes first. What it returns ends with
 * `known`, since an answer can still come after that.
 *
 * A sink that fails is logged. This runs from a clock, or while an error is on
 * its way to the app, and neither the server nor that error may suffer for it.
 */
export function sending(writes: Tried, scope: UnitOfWorkScope, logger: Logger): Sent {
  let isOver = false;
  let doubt: Doubt | undefined;
  const lost = (): void => {
    clearTimeout(timer);
    if (isOver) {
      return;
    }
    isOver = true;
    try {
      doubt = scope.sink.lost?.(writes(), originOf(scope));
    } catch (error) {
      logger.error("Nobody looks for a write that the database gave no answer to: that failed", {
        category: "quickdraw.writes",
        requestId: scope.requestId,
        error: errorText(error),
      });
    }
  };
  const timer = setTimeout(lost, LATE_MS);
  // Nobody waits for it: a script that is done may end.
  timer.unref();
  return {
    known() {
      clearTimeout(timer);
      isOver = true;
      doubt?.known();
      doubt = undefined;
    },
    lost,
  };
}

/** A transaction on its way: {@link sendingAll}. */
export interface SentAll {
  /** Only its COMMIT is left, or an array-form one begins. */
  sent(): Sent;
  /** An array-form one has one more statement that writes. */
  tries(writes: Tried): void;
  /** An array-form one has such a statement. */
  hasTried(): boolean;
}

/**
 * Follows a transaction, by way of `follow`, with everything it has `written`
 * and what its statements try. Nothing of an array-form one goes to the
 * database before all of its statements are there. So the clock begins anew
 * with each, and what was said of it before that no longer counts.
 */
export function sendingAll(written: Tried, follow: (writes: Tried) => Sent | undefined): SentAll {
  const tried: Tried[] = [];
  let onItsWay: Sent | undefined;
  const begin = (): void => {
    onItsWay?.known();
    onItsWay = follow(() => [...written(), ...tried.flatMap((writes) => writes())]);
  };
  return {
    sent() {
      begin();
      return { known: () => onItsWay?.known(), lost: () => onItsWay?.lost() };
    },
    tries(writes) {
      tried.push(writes);
      begin();
    },
    hasTried: () => tried.length > 0,
  };
}
