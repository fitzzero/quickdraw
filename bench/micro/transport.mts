import { parseArgs } from "node:util";
import type { Socket } from "socket.io-client";
import { z } from "zod";
import { median, round } from "../src/stats";
import { coreAt, todaysCore, type Core } from "./base";
import { ask, connect, count, cpuMs, listen, print, quietLogger } from "./tools";

/**
 * What a game's stream costs: a real `qd.createServer` pushing a world's
 * snapshots to 50 viewers on real sockets, as the template's `world` stream
 * does (volatile, its items unchecked in production, one per tick). It
 * measures the CPU this process uses, the viewers' share included, until
 * the last viewer has the last item.
 *
 *   bun run --cwd bench micro micro/transport.mts --base <commit> --runs 3
 *
 * Two servers with 50 viewers each send 1,200 items a run, in blocks by
 * turns. With `--base`, base runs core as it was at that commit and head
 * today's; without it both run today's. `allowedMs` is how far head's median
 * may lie above base's: 3% of it, or the spread of base's runs when that is
 * more.
 */

process.env.NODE_ENV = "production";

const VIEWERS = 50;
const ITEMS = 1_200;
const BLOCK_ITEMS = 60;
const ALLOWED_SHARE = 0.03;
/** How long a block may take before its missing items count as dropped. */
const DEADLINE_MS = 20_000;
const WORLD = "gameworld_global";
/** One packed snapshot of eight players is about this long: 232 bytes, 312 characters of base64. */
const SNAPSHOT = {
  b: Buffer.from(Uint8Array.from({ length: 232 }, (_, index) => (index * 37) % 256)).toString(
    "base64",
  ),
};

const { values: options } = parseArgs({
  options: {
    base: { type: "string" },
    runs: { type: "string", default: "3" },
  },
});
const runs = count("runs", options.runs);

/** A running server and its viewers. */
interface Side {
  /** Pushes a block of items, and returns the CPU used until every viewer has all of them, in milliseconds. */
  readonly block: () => Promise<number>;
  readonly close: () => Promise<void>;
}

function serve({ contract, server }: Core) {
  const game = contract.defineContract("gameService", {
    methods: {},
    streams: {
      world: {
        item: z.object({ b: z.string() }),
        scope: "worldId",
        volatile: true,
        access: "public",
      },
    },
  });
  const qd = server.initQuickdraw();
  const gameService = qd.defineService(game, {
    methods: {},
    streams: { world: { validate: "development" } },
  });
  const running = qd.createServer({ services: [gameService], logger: quietLogger });
  return { running, world: running.stream(game, "world") };
}

/**
 * Counts the items the viewers get. `all(expected)` resolves once every
 * viewer has the next `expected`, and rejects when some never come: a
 * volatile stream drops an item for a viewer whose connection is backed up,
 * and a run that lost items measured less work.
 */
function audience(viewers: readonly Socket[]) {
  let missing = 0;
  let complete = (): void => undefined;
  const onItem = (): void => {
    missing -= 1;
    if (missing === 0) {
      complete();
    }
  };
  for (const viewer of viewers) {
    viewer.on("qd:stream", onItem);
  }
  return {
    all: async (expected: number): Promise<void> => {
      missing = expected * viewers.length;
      let deadline: NodeJS.Timeout | undefined;
      try {
        await new Promise<void>((resolve, reject) => {
          complete = resolve;
          deadline = setTimeout(() => {
            reject(new Error(`${missing} items never reached their viewers`));
          }, DEADLINE_MS);
        });
      } finally {
        clearTimeout(deadline);
      }
    },
  };
}

/** Lets the event loop go round once: what the sockets have to send and read, they do. */
function nextTurn(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

async function start(core: Core): Promise<Side> {
  const { running, world } = serve(core);
  const port = await listen(running.httpServer);
  const viewers: Socket[] = [];
  for (let viewer = 0; viewer < VIEWERS; viewer += 1) {
    const client = await connect(port, core);
    await ask(client, "qd:stream:sub", { s: "gameService", stream: "world", scope: WORLD });
    viewers.push(client);
  }
  const seen = audience(viewers);
  return {
    block: async () => {
      const everyone = seen.all(BLOCK_ITEMS);
      const cpu = process.cpuUsage();
      for (let item = 0; item < BLOCK_ITEMS; item += 1) {
        world.push(WORLD, SNAPSHOT);
        await nextTurn();
      }
      await everyone;
      return cpuMs(cpu);
    },
    close: async () => {
      for (const viewer of viewers) {
        viewer.disconnect();
      }
      await running.close();
    },
  };
}

/** One run: 1,200 items for each side, a block of one beside a block of the other, whose turn comes first changing each time. */
async function run(base: Side, head: Side) {
  const used = { base: 0, head: 0 };
  for (let block = 0; block < ITEMS / BLOCK_ITEMS; block += 1) {
    if (block % 2 === 0) {
      used.base += await base.block();
      used.head += await head.block();
    } else {
      used.head += await head.block();
      used.base += await base.block();
    }
  }
  return used;
}

const today = await todaysCore();
const base = await start(options.base === undefined ? today : await coreAt(options.base));
const head = await start(today);
// A run nobody reads, for the compiler.
await run(base, head);
const done: Awaited<ReturnType<typeof run>>[] = [];
for (let turn = 0; turn < runs; turn += 1) {
  done.push(await run(base, head));
}
await base.close();
await head.close();
const before = done.map((each) => each.base);
const baseMs = median(before) ?? 0;
const headMs = median(done.map((each) => each.head)) ?? 0;
const spreadMs = Math.max(...before) - Math.min(...before);
print({
  base: options.base ?? "today",
  head: "today",
  viewers: VIEWERS,
  itemsPerSidePerRun: ITEMS,
  medianCpuMs: { base: round(baseMs, 1), head: round(headMs, 1) },
  deltaMs: round(headMs - baseMs, 1),
  deltaPct: round(((headMs - baseMs) / baseMs) * 100, 2),
  baseSpreadMs: round(spreadMs, 1),
  allowedMs: round(Math.max(baseMs * ALLOWED_SHARE, spreadMs), 1),
  runsCpuMs: done.map((each) => ({ base: round(each.base, 1), head: round(each.head, 1) })),
});
process.exit(0);
