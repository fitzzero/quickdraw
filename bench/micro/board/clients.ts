import { io } from "socket.io-client";
import { createJsonParser } from "../../../packages/core/src/protocol/parser";
import { summarize } from "../../src/stats";

/**
 * The clients of compression-200.mts, in a process of their own so the
 * server's numbers hold nothing of theirs: `clients.ts <port> <sockets>`
 * connects them, says "connected", and opens the board on all of them at
 * once when its parent sends anything.
 */

/** What the clients say once every one of them has the board. */
export interface Opened {
  readonly wallMs: number;
  readonly p95Ms: number;
}

const port = Number(process.argv[2]);
const sockets = Number(process.argv[3]);

const clients = Array.from({ length: sockets }, () =>
  io(`http://127.0.0.1:${port}`, {
    transports: ["websocket"],
    parser: createJsonParser(),
    forceNew: true,
  }),
);

/** Opens the board on every client in one tick; resolves with how long each waited for it. */
async function openAll(): Promise<number[]> {
  const startedAt = performance.now();
  return await Promise.all(
    clients.map(
      (client) =>
        new Promise<number>((resolve) => {
          client.emit("qd:col:sub", { s: "cardService", c: "boardRows" }, () => {
            resolve(performance.now() - startedAt);
          });
        }),
    ),
  );
}

process.once("message", () => {
  void openAll().then((waits) => {
    const { max, p95 } = summarize(waits);
    process.send?.({ wallMs: max ?? 0, p95Ms: p95 ?? 0 } satisfies Opened);
  });
});

await Promise.all(
  clients.map(
    (client) =>
      new Promise<void>((resolve) => {
        client.once("connect", resolve);
      }),
  ),
);
process.send?.("connected");
