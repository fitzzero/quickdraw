import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { median, round } from "../src/stats";
import type { Opened } from "./board/clients";
import { settledMemory, watchPeak } from "./board/memory";
import { boardRows } from "./board/rows";
import { serveBoard, type Answering } from "./board/server";
import { count, cpuMs, listen, print } from "./tools";

/**
 * 200 sockets open one large board at the same moment: what that costs the
 * server in CPU, memory and bytes on the wire, when each reply is encoded on
 * its own or all share one text, and with WebSocket compression or without.
 *
 *   bun run --cwd bench micro micro/compression-200.mts --runs 3
 *
 * A plain Socket.IO server with core's JSON parser answers the `qd:col:sub`,
 * so it measures that choice, not core's collections. The clients live in a
 * process of their own, so the numbers are the server's alone.
 */

const SOCKETS = 200;
const ROWS = 7_823;
const UNFINISHED_ROWS = 2_282;
const MIB = 1024 * 1024;

/** Level 1, and no window kept per socket between messages: the cheap way to compress. */
const LIGHT_DEFLATE = {
  threshold: 32_768,
  zlibDeflateOptions: { level: 1 },
  serverNoContextTakeover: true,
  clientNoContextTakeover: true,
  concurrencyLimit: 10,
};

interface Arm extends Answering {
  readonly name: string;
  readonly board: "all" | "unfinished";
}

const ARMS: readonly Arm[] = [
  {
    name: "1_today_7823_perSocket_noDeflate",
    board: "all",
    shared: false,
    perMessageDeflate: false,
  },
  {
    name: "2_7823_perSocket_deflateDefault_lv6_slidingWindow",
    board: "all",
    shared: false,
    perMessageDeflate: { threshold: 32_768 },
  },
  {
    name: "3_7823_perSocket_deflateLv1_noContextTakeover_limit10",
    board: "all",
    shared: false,
    perMessageDeflate: LIGHT_DEFLATE,
  },
  {
    name: "4_7823_sharedPreEncoded_noDeflate",
    board: "all",
    shared: true,
    perMessageDeflate: false,
  },
  {
    name: "5_7823_sharedPreEncoded_deflateLv1_noContextTakeover",
    board: "all",
    shared: true,
    perMessageDeflate: LIGHT_DEFLATE,
  },
  {
    name: "6_unfinished2282_perSocket_noDeflate",
    board: "unfinished",
    shared: false,
    perMessageDeflate: false,
  },
  {
    name: "7_unfinished2282_perSocket_deflateLv1_noContextTakeover",
    board: "unfinished",
    shared: false,
    perMessageDeflate: LIGHT_DEFLATE,
  },
];

/** The next message the clients' process sends; an error when it ends instead. */
async function answerOf(clients: ChildProcess): Promise<unknown> {
  return await new Promise((resolve, reject) => {
    clients.once("message", resolve);
    clients.once("exit", (code) => {
      reject(new Error(`the clients' process ended with ${code}`));
    });
  });
}

/** Opens the board on every socket once, on a fresh server with fresh clients. */
async function openOnce(arm: Arm, board: object) {
  const server = serveBoard(board, arm);
  const port = await listen(server.httpServer);
  const script = fileURLToPath(new URL("board/clients.ts", import.meta.url));
  const clients = fork(script, [String(port), String(SOCKETS)]);
  await answerOf(clients);
  const idle = await settledMemory();
  const written = server.bytesWritten();
  const peakMemory = watchPeak();
  const cpu = process.cpuUsage();
  const answer = answerOf(clients);
  clients.send("open");
  const { wallMs, p95Ms } = (await answer) as Opened;
  const serverCpuMs = cpuMs(cpu);
  const peak = peakMemory();
  const wire = server.bytesWritten() - written;
  // What the server keeps while all of them stay connected.
  const kept = await settledMemory();
  // Gone before the next one is measured.
  const gone = once(clients, "exit");
  clients.kill();
  await gone;
  await server.close();
  return {
    serverCpuMs,
    wireTotalMiB: wire / MIB,
    burstWallMs: wallMs,
    clientOpenP95Ms: p95Ms,
    baseServerRssMiB: idle / MIB,
    peakServerRssDeltaMiB: (peak - idle) / MIB,
    retained200SocketsRssDeltaMiB: (kept - idle) / MIB,
  };
}

type Measured = Awaited<ReturnType<typeof openOnce>>;

/** The median of each number over an arm's runs. */
function medians(measured: readonly Measured[]): Record<string, number> {
  const names = Object.keys(measured[0] ?? {}) as (keyof Measured)[];
  return Object.fromEntries(
    names.map((name) => [name, round(median(measured.map((each) => each[name])) ?? 0, 1)]),
  );
}

const { values: options } = parseArgs({
  options: { runs: { type: "string", default: "3" } },
});
const runs = count("runs", options.runs);
const rows = boardRows(ROWS, UNFINISHED_ROWS);
const reply = (index: readonly unknown[]) => ({
  ok: true,
  rev: 1042,
  total: index.length,
  items: [],
  index,
});
const boards = { all: reply(rows), unfinished: reply(rows.slice(-UNFINISHED_ROWS)) };
const results: Record<string, unknown> = {
  boardBytes: Buffer.byteLength(JSON.stringify(boards.all)),
  unfinishedBoardBytes: Buffer.byteLength(JSON.stringify(boards.unfinished)),
};
for (const arm of ARMS) {
  const measured: Measured[] = [];
  for (let run = 0; run < runs; run += 1) {
    measured.push(await openOnce(arm, boards[arm.board]));
  }
  results[arm.name] = medians(measured);
}
print(results);
process.exit(0);
