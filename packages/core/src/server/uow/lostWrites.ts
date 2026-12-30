// The writes whose answer got lost (`sent.ts`). They may be stored, or not, or
// their COMMIT arrives a minute later. Every page that has their rows open has
// to hear of them once they are, without a word from the app. What they take
// from somebody can't even wait for that: whoever is out must not go on reading.
// So the server looks for them itself (`lostRows.ts` says how), in this order:
//
// 1. At once: it forgets what it has kept about their rows, and the first look
//    takes its place in the queue of live updates, before the app's code hears
//    the error. So whatever is written after this leaves after that look.
// 2. It's stored: the writes are flushed as always, in the look's own turn,
//    which checks access before anything else leaves. Then the connections of
//    the people named are closed, since what the app does after a commit never
//    ran for them. A write that takes nothing away names nobody, so no
//    connection is closed for it. Not there yet: nobody hears anything.
// 3. A second has passed without an answer: the connections of the people named
//    are closed, on every server, and the queue goes on. Their pages connect
//    again by themselves, and get what they may read then. That second runs
//    whatever the queue is doing, since a flush in front may hang.
// 4. It looks again, out of the queue: 2 seconds after a look that was
//    answered, 5 after one that wasn't. It stops when the write is found
//    stored, when its answer comes after all, or 2 minutes after the first look
//    that was answered. A COMMIT can be on its way that long, on a line that
//    was held up.
//
// A look that fails is one without an answer. An answer that comes later than a
// second still counts when it comes. Nobody but the people named connects anew:
// a thousand pages at once would hit a database that has just come back.
//
// When the row can't be read at all, no look will ever say more, so nobody looks
// again. The people named connect anew once, and the log has an error.
//
// The server never does a write again by itself: whether twice does no harm, only
// the app knows.
//
// The log says when nobody knows about a write, and when that's over: two lines
// for an outage, however many writes it has lost.

import { AsyncLocalStorage } from "node:async_hooks";
import { errorText, type Logger } from "../../contract/logger";
import type { FindTaken } from "../access/changes";
import { within } from "../cluster/acks";
import type { OrderedSink } from "./flush";
import type { FlushOrigin, FlushSink } from "./flushSink";
import { createAlarm } from "./lateWatch";
import { find, inDoubt, isDue, type Found, type InDoubt, type Reads } from "./lostRows";
import type { WriteRecord } from "./types";

/** So long a look may hold up the queue, and so long the people named may stay without an answer. */
export const LOOK_MS = 1_000;

/** The next look comes so long after one that was answered. */
export const AGAIN_MS = 2_000;

/** The next look comes so long after one that wasn't answered. */
export const AGAIN_SILENT_MS = 5_000;

/** Nobody looks any more, so long after the first look that was answered. */
export const GIVE_UP_MS = 120_000;

/** The last look of a server that closes may take so long: whoever waits for it waits a second at most. */
export const LAST_LOOK_MS = 500;

/** What the server looks for lost writes with. */
export interface LostWritesParts {
  readonly storage: Reads;
  readonly logger: Logger;
  /** Gives a look its place in the queue of flushes. */
  readonly inTurn: OrderedSink["inTurn"];
  /** Flushes writes as the unit would have that made them. Never rejects. */
  readonly flush: (writes: readonly WriteRecord[], origin: FlushOrigin) => Promise<void>;
  /** Whom writes may have taken something from. It forgets what the server has kept of that. */
  readonly doubt: FindTaken;
  /** Has the pages of whoever lost something connect anew, on every server. */
  readonly reconnect: (taken: InDoubt["taken"]) => void;
}

/** A dispatcher's looks for lost writes. */
export interface LostWrites {
  /** The database gave no answer to these writes: `FlushSink.lost`. */
  readonly lost: NonNullable<FlushSink["lost"]>;
  /**
   * The server closes, and looks once more for whatever is still in doubt.
   * Without an answer the people named connect anew wherever they are now.
   * Resolves after a second at most.
   */
  readonly lastLook: () => Promise<void>;
  /** Nobody looks any more: the server has closed. */
  readonly stop: () => void;
}

/** What one call has written, while nobody knows whether it's stored. */
interface Lost extends InDoubt {
  readonly origin: FlushOrigin;
  /** Rings when it has been lost for a second. Every end clears it, and every answer. */
  readonly timer: ReturnType<typeof setTimeout>;
  /** The connections of the people named were closed since the database last answered. */
  isLetGo: boolean;
  /** When a look was first answered. */
  answeredAt: number | undefined;
}

/** How a doubt ends: a look found the write, its answer came after all, or nobody knows to this day. */
type End = "stored" | "answered" | "unknown";

/** What has made a write, for the log. */
function writerIn({ service, method }: FlushOrigin): string {
  return service === undefined ? "a write outside any call" : `${service}.${method}`;
}

/** The two lines in the log: nobody knows about a write, and that is over. */
function createReport(logger: Logger) {
  const category = "quickdraw.writes";
  let ends: End[] = [];
  let lost = 0;
  return {
    begins(origin: FlushOrigin): void {
      const { service, method, requestId } = origin;
      lost += 1;
      if (lost === 1) {
        logger.warn(
          `The database gave no answer to ${writerIn(origin)}. ` +
            "The server looks whether it's stored, and logs when that is known of every such write " +
            '(docs/deploying.md, "When the database goes silent")',
          { category, service, method, requestId },
        );
      }
    },
    /** `left` are still in doubt after this one. */
    ended(how: End, left: number): void {
      ends.push(how);
      if (left > 0) {
        return;
      }
      const count = (one: End): number => ends.filter((end) => end === one).length;
      const [stored, answered] = [count("stored"), count("answered")];
      logger.info(
        `Nothing is in doubt any more. Of ${lost} ${lost === 1 ? "write" : "writes"} without an answer ` +
          `the server found ${stored} stored, and ${answered} got the answer after all`,
        { category, lost, stored, answered },
      );
      ends = [];
      lost = 0;
    },
  };
}

/** Has the pages of the people named connect anew, if there are any. Whatever goes wrong there, the looks go on. */
function letGo({ reconnect, logger }: LostWritesParts, { taken, origin }: Lost): void {
  if (taken.users.size + taken.changes.length === 0) {
    return;
  }
  try {
    reconnect(taken);
  } catch (error) {
    logger.error("Closing the connections of people who may have lost something failed", {
      category: "quickdraw.writes",
      requestId: origin.requestId,
      error: errorText(error),
    });
  }
}

/**
 * Flushes what a look has found, which checks access before anything of it is
 * sent, and closes the connections of the people named. That comes a second
 * later at most, since the flush may wait behind one that hangs.
 */
async function tell(
  parts: LostWritesParts,
  lost: Lost,
  news: readonly WriteRecord[],
): Promise<void> {
  const flushed = parts.flush(news, lost.origin);
  await within(flushed, LOOK_MS).catch(() => undefined);
  if (lost.taken.users.size > 0) {
    letGo(parts, lost);
  }
  await flushed;
}

/** The writes that are in doubt, in the order they were lost. */
function createDoubts(parts: LostWritesParts) {
  const open = new Set<Lost>();
  const report = createReport(parts.logger);
  const end = (lost: Lost, how: End): void => {
    clearTimeout(lost.timer);
    if (open.delete(lost)) {
      report.ended(how, open.size);
    }
  };
  /** Nobody has answered: the people named don't wait for it. Once is enough, until somebody does. */
  const silent = (lost: Lost): void => {
    if (open.has(lost) && !lost.isLetGo) {
      lost.isLetGo = true;
      letGo(parts, lost);
    }
  };
  /** No look will ever say more. The people named ask once what they may read. */
  const giveUp = (lost: Lost, error: unknown): void => {
    const { service, method, requestId } = lost.origin;
    parts.logger.error(
      `Nobody can find out whether ${writerIn(lost.origin)} is stored, because its row can't be read`,
      { category: "quickdraw.writes", service, method, requestId, error: errorText(error) },
    );
    silent(lost);
    end(lost, "unknown");
  };
  return {
    open,
    end,
    silent,
    add(lost: Lost): void {
      open.add(lost);
      report.begins(lost.origin);
    },
    /**
     * Takes in what a look has found, and gives back what there is to tell, in
     * the order it was lost. Whatever is decided is off the list by then, so no
     * other look tells it again.
     */
    decide(found: ReadonlyMap<Lost, Found>): (() => Promise<void>)[] {
      const now = performance.now();
      const telling: (() => Promise<void>)[] = [];
      for (const lost of open) {
        const { finding, values, news, error } = found.get(lost) ?? {};
        if (finding === "unreadable") {
          giveUp(lost, error);
        }
        if (finding === undefined || finding === "unreadable") {
          continue;
        }
        clearTimeout(lost.timer);
        lost.isLetGo = false;
        lost.answeredAt ??= now;
        // Nobody can judge it, and no column would say more: the second time is the last.
        const isLast =
          news !== undefined && lost.told !== undefined && lost.speaker.columns.length === 0;
        if (news !== undefined) {
          lost.told = { values, at: now };
          telling.push(() => tell(parts, lost, news));
        }
        if (finding === "stored") {
          end(lost, "stored");
        } else if (isLast || now - lost.answeredAt >= GIVE_UP_MS) {
          end(lost, "unknown");
        }
      }
      return telling;
    },
  };
}

/** Runs something as nobody's: neither in the call that lost a write, nor in the queue's turn. */
type Outside = <T>(fn: () => T) => T;

/** The looks at what is in doubt, and when they come. */
function createLooks(
  { storage, logger, inTurn }: LostWritesParts,
  doubts: ReturnType<typeof createDoubts>,
  outside: Outside,
) {
  const alarm = createAlarm(outside, () => void look(LOOK_MS));
  /** The first look at what has just been lost waits in the queue. */
  let isWaiting = false;

  /** The next look comes in `delayMs`, and none while nothing is in doubt. */
  const lookIn = (delayMs: number): void => {
    alarm.clear();
    if (doubts.open.size > 0) {
      alarm.set(delayMs);
    }
  };

  /** Tells what a look has found, and says when the next one comes. */
  const settle = async (found: ReadonlyMap<Lost, Found>, isInTurn: boolean): Promise<void> => {
    const telling = doubts.decide(found);
    lookIn(found.size > 0 ? AGAIN_MS : AGAIN_SILENT_MS);
    if (!isInTurn) {
      // Each takes its place in the queue now.
      await Promise.all(telling.map((one) => one()));
      return;
    }
    // In the look's turn each flush leaves at once. So the next begins once it has ended: what one
    // takes away, the next must not send.
    for (const one of telling) {
      await one();
    }
  };

  /** Looks for everything that is in doubt, for `limitMs`. What is answered later still counts. */
  const look = async (limitMs: number, isInTurn = false): Promise<void> => {
    alarm.clear();
    const now = performance.now();
    const asked = [...doubts.open].filter((lost) => isDue(lost, now));
    if (asked.length === 0) {
      lookIn(AGAIN_MS);
      return;
    }
    const found = new Map<Lost, Found>();
    let isOver = false;
    const answers = find(storage, asked).map(async (answer) => {
      try {
        const some = await answer;
        if (isOver) {
          await outside(() => settle(some, false));
          return;
        }
        for (const [lost, what] of some) {
          found.set(lost, what);
        }
      } catch (error) {
        logger.debug("A look for writes without an answer got none either", {
          category: "quickdraw.writes",
          error: errorText(error),
        });
      }
    });
    await within(Promise.all(answers), limitMs).catch(() => undefined);
    isOver = true;
    for (const lost of asked.filter((one) => !found.has(one))) {
      doubts.silent(lost);
    }
    await settle(found, isInTurn);
  };

  return {
    look,
    /** Takes a place in the queue. One is enough for everything that is lost until its turn. */
    lookInTurn(): void {
      if (!isWaiting) {
        isWaiting = true;
        void inTurn(async () => {
          isWaiting = false;
          await look(LOOK_MS, true);
        });
      }
    },
    /** Looks in a while, unless a look is to come already: the first one may never have its turn. */
    lookAnyway: () => alarm.set(AGAIN_SILENT_MS),
    /** One less is in doubt. After the last of them nobody looks. */
    rest(): void {
      if (doubts.open.size === 0) {
        alarm.clear();
      }
    },
    stop: () => alarm.stop(),
  };
}

/** Looks for the writes that get lost, as the top of this file says. */
export function createLostWrites(parts: LostWritesParts): LostWrites {
  // A look belongs to no call. Inside the one that lost its write, it would go through that call's
  // transaction, and count as one of its statements.
  const outside: Outside = AsyncLocalStorage.snapshot();
  const doubts = createDoubts({
    ...parts,
    // What an app does as a page leaves may write, and that waits for a turn like any other write.
    reconnect: (taken) => outside(() => parts.reconnect(taken)),
  });
  const looks = createLooks(parts, doubts, outside);
  let isStopped = false;
  return Object.freeze({
    lost(writes: readonly WriteRecord[], origin: FlushOrigin) {
      const doubted = isStopped ? undefined : inDoubt(writes, parts.doubt);
      if (doubted === undefined) {
        return undefined;
      }
      const ring = (): void => {
        doubts.silent(lost);
        looks.lookAnyway();
      };
      const timer = outside(() => setTimeout(ring, LOOK_MS));
      timer.unref();
      const lost: Lost = { ...doubted, origin, timer, isLetGo: false, answeredAt: undefined };
      doubts.add(lost);
      outside(looks.lookInTurn);
      return {
        known() {
          doubts.end(lost, "answered");
          looks.rest();
        },
      };
    },
    async lastLook() {
      for (const lost of doubts.open) {
        lost.isLetGo = false;
      }
      if (doubts.open.size > 0) {
        const looked = outside(() => looks.look(LAST_LOOK_MS));
        await within(looked, LOOK_MS).catch(() => undefined);
      }
    },
    stop() {
      isStopped = true;
      looks.stop();
      for (const lost of doubts.open) {
        doubts.end(lost, "unknown");
      }
    },
  });
}
