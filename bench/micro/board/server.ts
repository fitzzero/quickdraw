import { createServer } from "node:http";
import type { Socket } from "node:net";
import { Server, type ServerOptions } from "socket.io";
import { createJsonParser } from "../../../packages/core/src/protocol/parser";
import { PreEncoded } from "../../../packages/core/src/protocol/preEncoded";

/** How a board server answers. */
export interface Answering {
  /** One text for every socket, as a shared run's reply; otherwise each socket's reply is encoded for it. */
  readonly shared: boolean;
  readonly perMessageDeflate: ServerOptions["perMessageDeflate"];
}

/** A plain Socket.IO server with core's JSON parser that answers every `qd:col:sub` with `board`. */
export function serveBoard(board: object, { shared, perMessageDeflate }: Answering) {
  const httpServer = createServer();
  const connections: Socket[] = [];
  httpServer.on("connection", (connection) => connections.push(connection));
  const server = new Server(httpServer, {
    transports: ["websocket"],
    parser: createJsonParser(),
    perMessageDeflate,
  });
  let text: string | undefined;
  const sharedText = (): string => {
    text ??= JSON.stringify(board);
    return text;
  };
  server.on("connection", (socket) => {
    socket.on("qd:col:sub", (_frame: unknown, acknowledge: (reply: unknown) => void) => {
      acknowledge(shared ? new PreEncoded(board, sharedText) : { ...board });
    });
  });
  return {
    httpServer,
    /** What the server sent on every connection so far. */
    bytesWritten: () => connections.reduce((sum, connection) => sum + connection.bytesWritten, 0),
    close: () => server.close(),
  };
}
