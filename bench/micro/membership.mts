import { parseArgs } from "node:util";
import type { CollectionWhere } from "@fitzzero/quickdraw-core";
import type { StorageAdapter, WriteRecord } from "@fitzzero/quickdraw-core/server";
import { z } from "zod";
import { median, round } from "../src/stats";
import { coreAt, todaysCore, type Core } from "./base";
import { count, print } from "./tools";

/**
 * What it costs to decide which lists a changed row belongs to: `columnMoves`
 * on updates of a board's cards, for a list that holds one value of a column
 * (`{ archived: false }`) and one that leaves several out
 * (`{ status: { notIn: [...] } }`). Every write carries the values that
 * decide it, so nothing is read and no server runs.
 *
 *   bun run --cwd bench micro micro/membership.mts --base <commit> --runs 3
 *
 * The equality list on base's code and the same list on today's take blocks of
 * 100,000 rows by turns, in flushes of 100 rows made beforehand. With
 * `--base`, base runs core as it was at that commit; without it, today's.
 * The `notIn` list runs on today's code after them, never between them: a
 * copy of core that has run lists of two shapes is some 70 ns per row slower
 * for both, whichever commit it is, and only today's would have.
 *
 * The figures are nanoseconds per row, the median of a run's 20 blocks: the
 * pauses that clean up what the rows leave behind fall on single blocks.
 * `allowedNs` is how far the equality list may lie above base's: 5% of it, or
 * 15 ns when that is more.
 */

process.env.NODE_ENV = "production";

const BLOCKS = 20;
const WARMUP_BLOCKS = 5;
const BLOCK_ROWS = 100_000;
const FLUSH_ROWS = 100;
const ALLOWED_SHARE = 0.05;
const ALLOWED_NS = 15;
const STATUSES = ["Planning", "Open", "InProgress", "Review", "Complete", "Cancelled"];
const EQUALITY = { archived: false } as const;
const NOT_IN: CollectionWhere = { status: { notIn: ["Complete", "Cancelled"] } };

const { values: options } = parseArgs({
  options: {
    base: { type: "string" },
    runs: { type: "string", default: "3" },
  },
});
const runs = count("runs", options.runs);

/** The updates of a block, by flush: each moves a card to the next status, and one in ten is archived or brought back. */
function flushes(): WriteRecord[][] {
  const writes = Array.from({ length: BLOCK_ROWS }, (_, row): WriteRecord => {
    const archives = row % 10 === 0;
    const archived = row % 20 === 0;
    const status = STATUSES[row % STATUSES.length];
    return {
      model: "card",
      id: `card_${row}`,
      op: "update",
      fields: archives ? ["status", "archived"] : ["status"],
      before: {
        status: STATUSES[(row + STATUSES.length - 1) % STATUSES.length],
        ...(archives ? { archived: !archived } : {}),
      },
      after: { projectId: `project_${row % 7}`, status, archived },
    };
  });
  return Array.from({ length: BLOCK_ROWS / FLUSH_ROWS }, (_, flush) =>
    writes.slice(flush * FLUSH_ROWS, (flush + 1) * FLUSH_ROWS),
  );
}

/** Refuses to read: a read would mean the writes lack a value that decides them. */
const noStorage = {
  findMany: () => Promise.reject(new Error("a row was read")),
} as unknown as StorageAdapter;

/** One list on one version of core. */
interface Side {
  /** Finds the moves of a block's rows and returns the nanoseconds each took. */
  readonly block: () => Promise<number>;
}

function side({ contract, server, registry, bind, moves }: Core, where: CollectionWhere): Side {
  const cards = contract.defineContract("cardService", {
    entity: z.object({
      id: z.string(),
      projectId: z.string(),
      status: z.string(),
      archived: z.boolean(),
    }),
    collections: {
      // A user's own list needs no second service to anchor it; the moves do not depend on it.
      // The cast: which filter it is, is known only when the script runs.
      byProject: {
        scope: "projectId",
        item: "entity",
        where: where as typeof EQUALITY,
        order: [["id", "asc"]],
      },
    },
  });
  const cardService = server.initQuickdraw().defineService(cards, {
    model: "card",
    methods: {},
    collections: { byProject: { scopeAccess: "self" } },
  });
  const collection = bind
    .bindCollections(registry.createRegistry([cardService]), undefined)
    .find("cardService", "byProject");
  if (collection === undefined) {
    throw new Error("the list was not bound");
  }
  let expected: number | undefined;
  return {
    block: async () => {
      let found = 0;
      const startedAt = process.hrtime.bigint();
      for (const writes of block) {
        found += (await moves.columnMoves(noStorage, collection, writes, [])).moves.length;
      }
      const ns = Number(process.hrtime.bigint() - startedAt) / BLOCK_ROWS;
      expected ??= found;
      if (found === 0 || found !== expected) {
        throw new Error(`a block found ${found} moves, the first one ${expected}`);
      }
      return ns;
    },
  };
}

const block = flushes();
const today = await todaysCore();
const sides = {
  base: side(options.base === undefined ? today : await coreAt(options.base), EQUALITY),
  head: side(today, EQUALITY),
  notIn: side(today, NOT_IN),
};
/** One run of `names`: a block of each in a lap, whose turn comes first changing each time. */
async function run<Name extends keyof typeof sides>(
  names: readonly Name[],
  blocks: number,
): Promise<Record<Name, number>> {
  const samples = new Map<Name, number[]>(names.map((name) => [name, []]));
  for (let lap = 0; lap < blocks; lap += 1) {
    for (const name of lap % 2 === 0 ? names : [...names].reverse()) {
      samples.get(name)?.push(await sides[name].block());
    }
  }
  return Object.fromEntries(
    names.map((name) => [name, median(samples.get(name) ?? []) ?? 0]),
  ) as Record<Name, number>;
}

/** The runs of `names`, after a shorter one nobody reads, for the compiler. */
async function measure<Name extends keyof typeof sides>(
  names: readonly Name[],
): Promise<Record<Name, number>[]> {
  await run(names, WARMUP_BLOCKS);
  const done: Record<Name, number>[] = [];
  for (let turn = 0; turn < runs; turn += 1) {
    done.push(await run(names, BLOCKS));
  }
  return done;
}

function medianOf(values: readonly number[]): number {
  return round(median(values) ?? 0, 1);
}

const equality = await measure(["base", "head"]);
const notIn = await measure(["notIn"]);
const baseNs = medianOf(equality.map((each) => each.base));
print({
  base: options.base ?? "today",
  head: "today",
  rowsPerSidePerRun: BLOCKS * BLOCK_ROWS,
  medianNsPerRow: {
    base: baseNs,
    head: medianOf(equality.map((each) => each.head)),
    notIn: medianOf(notIn.map((each) => each.notIn)),
  },
  equalityDeltaNs: medianOf(equality.map((each) => each.head - each.base)),
  allowedNs: round(Math.max(baseNs * ALLOWED_SHARE, ALLOWED_NS), 1),
  runsNsPerRow: equality.map((each, index) => ({
    base: round(each.base, 1),
    head: round(each.head, 1),
    notIn: round(notIn[index]?.notIn ?? 0, 1),
  })),
});
process.exit(0);
