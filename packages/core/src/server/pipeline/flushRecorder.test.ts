// What `createFlushRecorder` (`metrics.ts`) warns about, with batches made by
// hand: which of them waited, and for how long, must not depend on how busy
// the machine is. `../dispatcher.flush.test.ts` runs real ones.

import { describe, expect, it } from "vitest";
import { captureLogger } from "../__tests__/fixtures";
import { createFlushRecorder, type FlushRecord } from "./metrics";

function batch(waitMs: number, runMs: number, fields: Partial<FlushRecord> = {}): FlushRecord {
  return {
    requestId: "req-1",
    service: "taskService",
    method: "rename",
    rows: 1,
    waitMs,
    runMs,
    ...fields,
  };
}

/** The messages logged for these batches, by a server whose `slowMs` is 1,000. */
function warningsOf(...batches: FlushRecord[]): string[] {
  const logger = captureLogger();
  const record = createFlushRecorder({ logger, onFlush: undefined, slowMs: 1_000 });
  for (const each of batches) {
    record(each, false);
  }
  return logger.at("warn").map((entry) => entry.message);
}

/** Small batches behind a wait of `waitMs`, each of which shortens it. */
const behind = (waitMs: number, count: number): FlushRecord[] =>
  Array.from({ length: count }, (_, index) => batch(waitMs - (index * waitMs) / count, 2));

const slow = (ms: number): string =>
  `The live updates of taskService.importAll took ${ms} ms for 3 rows, and every batch behind them waited`;
const long = (ms: number): string =>
  `Live updates wait ${ms} ms for the batches before them, none of which was slow: there are more than can leave one at a time`;

describe("a batch's warning", () => {
  const importAll = (runMs: number, waitMs = 0.1): FlushRecord =>
    batch(waitMs, runMs, { method: "importAll", rows: 3 });

  it("is the slow batch's alone, however many it held up", () => {
    expect(warningsOf(importAll(1_400), ...behind(1_400, 90))).toEqual([slow(1_400)]);
  });

  it("is each slow batch's, those that waited too", () => {
    expect(
      warningsOf(importAll(1_400), importAll(1_200, 1_300), ...behind(1_900, 40), importAll(1_100)),
    ).toEqual([slow(1_400), slow(1_200), slow(1_100)]);
  });

  it("is not given for a wait that is explained, or within slowMs", () => {
    expect(warningsOf(batch(0.1, 1_000), batch(1_000, 5), batch(999, 1))).toEqual([]);
  });

  it("is given once for a queue that got long with no slow batch in it, and again when it does so again", () => {
    // A hundred batches of 50 ms that came together.
    const burst = Array.from({ length: 100 }, (_, index) => batch(index * 50 + 0.1, 50));
    expect(warningsOf(...burst)).toEqual([long(1_000)]);
    // Its wait goes up and down, but stays long.
    expect(warningsOf(...burst, batch(700, 5), batch(1_500, 5))).toEqual([long(1_000)]);
    expect(warningsOf(...burst, batch(400, 5), ...burst)).toEqual([long(1_000), long(1_000)]);
  });

  it("takes a batch that ran inside another for none that waited", () => {
    const [first, ...rest] = behind(1_400, 90);
    expect(warningsOf(importAll(1_400), batch(0, 1), first ?? batch(0, 0), ...rest)).toEqual([
      slow(1_400),
    ]);
  });
});
