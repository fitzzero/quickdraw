import type { Server as HttpServer } from "node:http";
import { Duplex } from "node:stream";

/**
 * A caller whose socket throws away what it is sent. The server sees a
 * WebSocket like any other: its HTTP parser, engine.io, `ws` and Socket.IO
 * all run, and a text becomes bytes, in one buffer used again and again.
 * Only the kernel and the client are missing, whose work would hide a
 * difference in the server's. So is the memory a socket allocates for each
 * text: with it, a round of the same code costs 45 ms or 75.
 */

export interface DiscardingCaller {
  /** Calls a method over `qd:call`; resolves once the whole acknowledgement was written. */
  readonly call: (service: string, method: string, input: unknown) => Promise<void>;
  /** Hangs up. */
  readonly leave: () => void;
}

const UPGRADE = [
  "GET /socket.io/?EIO=4&transport=websocket HTTP/1.1",
  "Host: bench",
  "Connection: Upgrade",
  "Upgrade: websocket",
  "Sec-WebSocket-Version: 13",
  `Sec-WebSocket-Key: ${Buffer.alloc(16).toString("base64")}`,
  "",
  "",
].join("\r\n");

/** Where every text is written before it is thrown away; far larger than a reply. */
const scratch = Buffer.alloc(4 * 1024 * 1024);

/** A client's text frame. Its mask is all zeros, which leaves the text as it is. */
function frame(text: string): Buffer {
  const payload = Buffer.from(text);
  const long = payload.length > 125;
  if (payload.length > 65_535) {
    throw new RangeError("a caller only sends short frames");
  }
  const head = Buffer.alloc(long ? 8 : 6);
  head[0] = 0x81;
  head[1] = 0x80 | (long ? 126 : payload.length);
  if (long) {
    head.writeUInt16BE(payload.length, 2);
  }
  return Buffer.concat([head, payload]);
}

/** Connects a caller to a server that need not listen, and resolves once the server greeted it. */
export async function discardingCaller(httpServer: HttpServer): Promise<DiscardingCaller> {
  let id = 0;
  let hear: (text: string) => void = () => undefined;
  const socket = new Duplex({
    read: () => undefined,
    // As a TCP socket does: a text reaches `write` as it is, not copied into a buffer of its own.
    decodeStrings: false,
    write: (chunk: string | Buffer, _encoding, written) => {
      // Buffers are frame headers, and the HTTP response to the upgrade.
      if (typeof chunk === "string") {
        scratch.write(chunk);
        if (chunk === "2") {
          socket.push(frame("3"));
        } else {
          hear(chunk);
        }
      }
      written();
    },
  });
  const heard = async (start: string): Promise<void> => {
    await new Promise<void>((resolve) => {
      hear = (text) => {
        if (text.startsWith(start)) {
          resolve();
        }
      };
    });
  };
  const opened = heard("0{");
  httpServer.emit("connection", socket);
  socket.push(UPGRADE);
  await opened;
  const greeted = heard('42["qd:hello"');
  socket.push(frame(`40${JSON.stringify({ qd: { protocol: 5, client: "bench-micro/1.0" } })}`));
  await greeted;
  return {
    call: async (service, method, input) => {
      id += 1;
      const answered = heard(`43${id}[{"ok":true`);
      const call = { id, s: service, m: method, i: input };
      socket.push(frame(`42${id}${JSON.stringify(["qd:call", call])}`));
      await answered;
    },
    leave: () => {
      socket.push(null);
      socket.destroy();
    },
  };
}
