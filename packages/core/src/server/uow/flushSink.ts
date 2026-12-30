// The flush sink seam (RFC 0003 section 5.3): where a unit of work's writes
// go once the response is sent. The unit merges its writes per row and takes
// one revision (`flush.ts`); each sink then turns the batch into what it
// emits: entity frames, collection deltas, change signals, cache evictions.

import type { Revision } from "../../protocol/envelope";
import type { UnitOfWorkScope, WriteRecord } from "./types";

/** Where writes came from: the call that made them, or the request of a block outside any call. */
export type FlushOrigin = Omit<UnitOfWorkScope, "sink" | "warnings" | "detached">;

/** What a sink learns about a flush besides its writes: where they came from, and the flush's revision. */
export interface FlushInfo extends FlushOrigin {
  /**
   * The flush's revision (RFC 0003 section 5.3, step 2), taken once for the
   * whole batch before any sink runs, so before any row is read.
   */
  readonly rev: Revision;
}

/** Writes that nobody knows the end of, as long as that lasts: {@link FlushSink.lost}. */
export interface Doubt {
  /** Their answer came after all. They are flushed as always, or were never stored. */
  known(): void;
}

/**
 * Receives the writes of one unit of work after the response has been sent:
 * one record per row, merged. A failure is logged with the affected rows and
 * never fails the response.
 */
export interface FlushSink {
  flush(writes: readonly WriteRecord[], info: FlushInfo): Promise<void>;
  /**
   * Called when another sink failed to flush this batch, after every sink
   * ran, so this one can make up for what that one did not send (the
   * collections sink sends a `reset`). Its own failure is logged.
   */
  onFlushError?(
    writes: readonly WriteRecord[],
    info: FlushInfo,
    error: unknown,
  ): void | Promise<void>;
  /**
   * The framework's own, which only a dispatcher's sink has: the database gave
   * no answer to these writes, so nobody knows whether they are stored, and
   * the server looks for them (`lostWrites.ts`). A sink that an app passes is
   * never asked. It hears of such writes by `flush`, once they are found.
   */
  lost?(writes: readonly WriteRecord[], origin: FlushOrigin): Doubt | undefined;
}

/** The default sink: there is nothing to emit until writes are tracked. */
export const noFlushSink: FlushSink = Object.freeze({
  flush: (): Promise<void> => Promise.resolve(),
});
