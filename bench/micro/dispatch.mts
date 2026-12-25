import { parseArgs } from "node:util";
import { z } from "zod";
import { median, round, summarize } from "../src/stats";
import { coreAt, todaysCore, type Core } from "./base";
import { ask, connect, count, listen, print, quietLogger } from "./tools";

/**
 * What one call costs, from the client's emit to its acknowledgement: a real
 * `qd.createServer` and one Socket.IO client in this process, calling a
 * public query whose handler answers at once, so what is left is the
 * framework, Socket.IO and the loopback socket.
 *
 *   bun run --cwd bench micro micro/dispatch.mts --base <commit> --runs 3
 *
 * Two servers answer blocks of 200 calls by turns, "base" and "head":
 *
 * - `--base <commit>`: base runs core as it was at that commit, head today's.
 * - `--call-stats`: both run today's core, and head has
 *   `createServer({ callStats: true })` on.
 * - `--tracing`: both run today's core, and head has
 *   `createServer({ tracing: otelTracing({ tracer }) })` on, with a tracer
 *   that samples one call in ten.
 * - none of them: both are the same, which shows how far the same code
 *   differs from itself.
 *
 * `medianDelta` is head minus base, the median of the runs. Compare only the
 * two sides of one run: separate runs differ by more than a change does.
 * With `--tracing`, `headP99ToBaseP95` says how many times base's p95 head's
 * p99 is: the slowest hundredth of its calls are all sampled ones.
 */

process.env.NODE_ENV = "production";

const WARMUP_CALLS = 2_000;
const BLOCKS = 50;
const BLOCK_CALLS = 200;
const INPUT = { chatId: "chat_abc123", content: "Hello quickdraw 2027 benchmark!" };
const SAMPLED_SHARE = 0.1;

const { values: options } = parseArgs({
  options: {
    base: { type: "string" },
    "call-stats": { type: "boolean", default: false },
    tracing: { type: "boolean", default: false },
    runs: { type: "string", default: "3" },
  },
});
const runs = count("runs", options.runs);

/** A running server and the client that calls it. */
interface Side {
  /** Makes one call and returns how long it took, in microseconds. */
  readonly call: () => Promise<number>;
  readonly close: () => Promise<void>;
}

/** What a side turns on that is off by default. */
type Features = Pick<Parameters<Core["server"]["createServer"]>[0], "callStats" | "tracing">;

function serve({ contract, server }: Core, features: Features) {
  const ping = contract.defineContract("pingService", {
    methods: {
      ping: contract.query({
        input: z.object({ chatId: z.string(), content: z.string() }),
        output: z.object({ id: z.string(), chatId: z.string(), ok: z.boolean() }),
      }),
    },
  });
  const qd = server.initQuickdraw();
  const pingService = qd.defineService(ping, {
    methods: {
      ping: {
        access: "public",
        handler: ({ input }) => Promise.resolve({ id: "msg_1", chatId: input.chatId, ok: true }),
      },
    },
  });
  // The default limit, 600 events a minute per socket, would refuse the calls after the first 600.
  return qd.createServer({
    services: [pingService],
    logger: quietLogger,
    rateLimit: false,
    ...features,
  });
}

async function start(core: Core, features: Features = {}): Promise<Side> {
  const server = serve(core, features);
  const client = await connect(await listen(server.httpServer), core);
  let id = 0;
  return {
    call: async () => {
      id += 1;
      const startedAt = performance.now();
      await ask(client, "qd:call", { id, s: "pingService", m: "ping", i: INPUT });
      return (performance.now() - startedAt) * 1000;
    },
    close: async () => {
      client.disconnect();
      await server.close();
    },
  };
}

async function calls(side: Side, times: number, samples: number[]): Promise<void> {
  for (let call = 0; call < times; call += 1) {
    samples.push(await side.call());
  }
}

/** One run: each block of one side beside a block of the other, whose turn comes first changing each time. */
async function run(base: Side, head: Side) {
  const samples = { base: [] as number[], head: [] as number[] };
  for (let block = 0; block < BLOCKS; block += 1) {
    if (block % 2 === 0) {
      await calls(base, BLOCK_CALLS, samples.base);
      await calls(head, BLOCK_CALLS, samples.head);
    } else {
      await calls(head, BLOCK_CALLS, samples.head);
      await calls(base, BLOCK_CALLS, samples.base);
    }
  }
  return { base: summarize(samples.base), head: summarize(samples.head) };
}

type Run = Awaited<ReturnType<typeof run>>;

const FIGURES = ["p50", "p95", "p99", "mean"] as const;

function figures(stats: Run["base"]): Record<string, number> {
  return Object.fromEntries(FIGURES.map((figure) => [figure, round(stats[figure] ?? 0, 2)]));
}

/** Head minus base for one figure: the median over the runs, in microseconds and as a share of base's. */
function delta(done: readonly Run[], figure: (typeof FIGURES)[number]) {
  const each = done.map(({ base, head }) => {
    const before = base[figure] ?? 0;
    const us = (head[figure] ?? 0) - before;
    return { us, pct: (us / before) * 100 };
  });
  return {
    us: round(median(each.map(({ us }) => us)) ?? 0, 2),
    pct: round(median(each.map(({ pct }) => pct)) ?? 0, 2),
  };
}

/** How many times base's p95 head's p99 is: the median over the runs. */
function tail(done: readonly Run[]): number {
  return round(median(done.map(({ base, head }) => (head.p99 ?? 0) / (base.p95 ?? 1))) ?? 0, 2);
}

const today = await todaysCore();
const base = await start(options.base === undefined ? today : await coreAt(options.base));
const features: Features = {
  ...(options["call-stats"] ? { callStats: true } : {}),
  ...(options.tracing
    ? { tracing: (await import("./tracing")).sampledTracing(SAMPLED_SHARE) }
    : {}),
};
const head = await start(today, features);
const ignored: number[] = [];
for (let call = 0; call < WARMUP_CALLS; call += 1) {
  await calls(base, 1, ignored);
  await calls(head, 1, ignored);
}
const done: Run[] = [];
for (let turn = 0; turn < runs; turn += 1) {
  done.push(await run(base, head));
}
await base.close();
await head.close();
print({
  base: options.base ?? "today",
  head: ["today", ...Object.keys(features)].join(" with "),
  callsPerSidePerRun: BLOCKS * BLOCK_CALLS,
  medianDelta: Object.fromEntries(FIGURES.map((figure) => [figure, delta(done, figure)])),
  ...(options.tracing ? { headP99ToBaseP95: tail(done) } : {}),
  runsUs: done.map((each) => ({ base: figures(each.base), head: figures(each.head) })),
});
process.exit(0);
