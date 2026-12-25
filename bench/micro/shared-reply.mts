import { setImmediate as nextTurn } from "node:timers/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { median, round } from "../src/stats";
import { BOARD_STATUSES, buildWorkload, PROJECT_ID } from "../src/workload";
import { coreAt, todaysCore, type Core } from "./base";
import { discardingCaller, type DiscardingCaller } from "./discard";
import { count, cpuMs, print, quietLogger } from "./tools";

/**
 * What a large reply costs that many callers share: 50 people ask for the
 * same board at once, as in the scenario `board-steady`, and get its 516 KB.
 * A real `qd.createServer` runs the query once, writes its text once, and
 * sends it to each of them. It measures the CPU this process uses in a
 * round, from the 50 calls until the last reply was written.
 *
 *   bun run --cwd bench micro micro/shared-reply.mts --base <commit> --runs 3
 *
 * The callers' sockets throw their bytes away (`discard.ts`), so what is
 * left is the dispatcher, Socket.IO and `ws`. Two servers take blocks of
 * rounds by turns. With `--base`, base runs core as it was at that commit
 * and head today's; without it both run today's. `medianDelta` is head minus
 * base, the median of the runs.
 */

process.env.NODE_ENV = "production";

const CALLERS = 50;
const CARDS_PER_COLUMN = 20;
const BLOCKS = 10;
const BLOCK_ROUNDS = 6;
const WARMUP_BLOCKS = 4;
const WRITTEN_AT = "2026-10-02T12:00:00.000Z";

const { values: options } = parseArgs({
  options: {
    base: { type: "string" },
    runs: { type: "string", default: "3" },
  },
});
const runs = count("runs", options.runs);

const { tasks } = buildWorkload();
/** What the release benchmark's board query answers: 20 full rows of each column, and its count. */
const board = BOARD_STATUSES.map((status) => {
  const column = tasks.filter((task) => task.status === status);
  const rows = column.slice(0, CARDS_PER_COLUMN).map((task) => ({
    ...task,
    projectId: PROJECT_ID,
    createdAt: WRITTEN_AT,
    updatedAt: WRITTEN_AT,
  }));
  return { status, tasks: rows, totalCount: column.length };
});

/** A running server and its callers. */
interface Side {
  /** Runs a block of rounds and returns the CPU one round used, in milliseconds. */
  readonly block: () => Promise<number>;
  readonly close: () => Promise<void>;
}

async function start({ contract, server }: Core): Promise<Side> {
  let handled = 0;
  const cards = contract.defineContract("cardService", {
    methods: {
      board: contract.query({
        input: z.object({ projectId: z.string() }),
        output: z.array(z.object({ status: z.string(), totalCount: z.number() }).loose()),
      }),
    },
  });
  const qd = server.initQuickdraw();
  const cardService = qd.defineService(cards, {
    methods: {
      board: {
        access: "public",
        share: "all",
        handler: async () => {
          handled += 1;
          // As a database would, it answers once every caller has asked.
          await nextTurn();
          return board;
        },
      },
    },
  });
  const app = qd.createServer({
    services: [cardService],
    logger: quietLogger,
    rateLimit: false,
  });
  const callers: DiscardingCaller[] = await Promise.all(
    Array.from({ length: CALLERS }, () => discardingCaller(app.httpServer)),
  );
  const input = { projectId: PROJECT_ID };
  return {
    block: async () => {
      handled = 0;
      const startedAt = process.cpuUsage();
      for (let turn = 0; turn < BLOCK_ROUNDS; turn += 1) {
        await Promise.all(callers.map((caller) => caller.call("cardService", "board", input)));
      }
      const used = cpuMs(startedAt) / BLOCK_ROUNDS;
      if (handled !== BLOCK_ROUNDS) {
        throw new Error(`the callers shared no run: ${handled} runs in ${BLOCK_ROUNDS} rounds`);
      }
      return used;
    },
    close: async () => {
      for (const caller of callers) {
        caller.leave();
      }
      await app.close();
    },
  };
}

/** One run: each block of one side beside a block of the other, whose turn comes first changing each time. */
async function run(base: Side, head: Side, blocks: number) {
  const samples = { base: [] as number[], head: [] as number[] };
  for (let block = 0; block < blocks; block += 1) {
    if (block % 2 === 0) {
      samples.base.push(await base.block());
      samples.head.push(await head.block());
    } else {
      samples.head.push(await head.block());
      samples.base.push(await base.block());
    }
  }
  return { base: median(samples.base) ?? 0, head: median(samples.head) ?? 0 };
}

const today = await todaysCore();
const base = await start(options.base === undefined ? today : await coreAt(options.base));
const head = await start(today);
await run(base, head, WARMUP_BLOCKS);
const done: Awaited<ReturnType<typeof run>>[] = [];
for (let turn = 0; turn < runs; turn += 1) {
  done.push(await run(base, head, BLOCKS));
}
await base.close();
await head.close();
const deltas = done.map((each) => each.head - each.base);
const shares = done.map((each) => ((each.head - each.base) / each.base) * 100);
print({
  base: options.base ?? "today",
  head: "today",
  callers: CALLERS,
  replyBytes: Buffer.byteLength(JSON.stringify(board)),
  roundsPerSidePerRun: BLOCKS * BLOCK_ROUNDS,
  medianDelta: { ms: round(median(deltas) ?? 0, 2), pct: round(median(shares) ?? 0, 1) },
  runsCpuMsPerRound: done.map((each) => ({ base: round(each.base, 2), head: round(each.head, 2) })),
});
process.exit(0);
