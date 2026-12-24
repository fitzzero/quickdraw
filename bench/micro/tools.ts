import type { Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Logger } from "@fitzzero/quickdraw-core";
import { io, type Socket } from "socket.io-client";
import type { Core } from "./base";

/** What the scripts of this directory share: their options, a quiet logger, sockets, CPU time and the result they print. */

/** A positive whole number from the command line. */
export function count(name: string, given: string): number {
  const value = Number(given);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`--${name} must be a whole number, at least 1 (got "${given}")`);
  }
  return value;
}

const nothing = (): void => undefined;

/** Drops everything but errors, which would mean a script measures a failure. */
export const quietLogger: Logger = {
  debug: nothing,
  info: nothing,
  warn: nothing,
  error: (message, meta) => {
    process.stderr.write(`${message} ${JSON.stringify(meta ?? {})}\n`);
  },
  child: () => quietLogger,
};

/** Listens on a free loopback port and returns it. */
export async function listen(httpServer: HttpServer): Promise<number> {
  await new Promise<void>((resolve) => {
    httpServer.listen(0, "127.0.0.1", resolve);
  });
  return (httpServer.address() as AddressInfo).port;
}

/** A protocol 5 client on a connection of its own, once the server greeted it. */
export async function connect(port: number, core: Core): Promise<Socket> {
  const client = io(`http://127.0.0.1:${port}`, {
    transports: ["websocket"],
    auth: { qd: { protocol: 5, client: "bench-micro/1.0" } },
    parser: core.parser.createJsonParser(),
    forceNew: true,
  });
  await new Promise<void>((resolve, reject) => {
    client.once("qd:hello", () => resolve());
    client.once("connect_error", reject);
  });
  return client;
}

/** Emits `event` and resolves with its acknowledgement; a refusal is an error, since it is not what a script measures. */
export async function ask(client: Socket, event: string, frame: unknown): Promise<unknown> {
  return await new Promise((resolve, reject) => {
    client.emit(event, frame, (reply: { readonly ok: boolean }) => {
      if (reply.ok) {
        resolve(reply);
      } else {
        reject(new Error(`${event} was refused: ${JSON.stringify(reply)}`));
      }
    });
  });
}

/** CPU time this process used since `start`, in milliseconds. */
export function cpuMs(start: NodeJS.CpuUsage): number {
  const used = process.cpuUsage(start);
  return (used.user + used.system) / 1000;
}

/** Prints a script's result as JSON, its last output. */
export function print(result: unknown): void {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
