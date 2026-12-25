// A TCP proxy in front of the cluster projects' Valkey that a test can cut
// and restore: Valkey "stops" for the nodes behind it, and for no other test
// running on the same Valkey at the same time. It can also be a slow line:
// what a node sends then reaches Valkey later, in the order it was sent. And
// it can hold everything for a while: Valkey hangs for the nodes behind it.

import net from "node:net";
import { VALKEY_URL } from "./valkey";

/** A cuttable connection to Valkey. */
export interface ValkeyProxy {
  /** The URL the nodes connect to. */
  readonly url: string;
  /** Drops every connection and refuses new ones until `restore`. */
  cut(): Promise<void>;
  /** Accepts connections again, on the same port. */
  restore(): Promise<void>;
  /** Keeps what clients send from Valkey, connections open, until `release`. */
  hold(): void;
  /** Hands Valkey what was held, in the order it was sent. */
  release(): void;
  close(): Promise<void>;
}

function listen(server: net.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve((server.address() as net.AddressInfo).port);
    });
  });
}

/**
 * Starts a proxy to the cluster projects' Valkey on a free port. With
 * `delayMs`, what a client sends reaches Valkey that much later.
 */
export async function startValkeyProxy(
  options: { readonly delayMs?: number } = {},
): Promise<ValkeyProxy> {
  const { delayMs = 0 } = options;
  const target = new URL(VALKEY_URL);
  const sockets = new Set<net.Socket>();
  let held: (() => void)[] | undefined;
  const pipe = (client: net.Socket): void => {
    const upstream = net.connect(Number(target.port || 6379), target.hostname);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => undefined);
      socket.on("close", () => {
        sockets.delete(socket);
        client.destroy();
        upstream.destroy();
      });
    }
    client.on("data", (chunk) => {
      const send = (): void => {
        upstream.write(chunk);
      };
      if (held !== undefined) {
        held.push(send);
      } else if (delayMs === 0) {
        send();
      } else {
        setTimeout(send, delayMs);
      }
    });
    upstream.pipe(client);
  };
  let server = net.createServer(pipe);
  const port = await listen(server, 0);
  const drop = (): Promise<void> =>
    new Promise((resolve) => {
      for (const socket of sockets) {
        socket.destroy();
      }
      sockets.clear();
      server.close(() => {
        resolve();
      });
    });
  return {
    url: `redis://127.0.0.1:${port}`,
    cut: drop,
    async restore() {
      server = net.createServer(pipe);
      await listen(server, port);
    },
    hold() {
      held ??= [];
    },
    release() {
      const waiting = held ?? [];
      held = undefined;
      for (const send of waiting) {
        send();
      }
    },
    close: drop,
  };
}
