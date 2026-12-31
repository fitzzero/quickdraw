// What the client-core tests share: a script's live stores against the
// end-to-end app (`test/fixtures/app.ts`), closed after each test, and what
// a network or a server does to their connections. It reaches the client
// through `src/client/core.ts` alone, as a script does.

import { afterEach, expect, vi } from "vitest";
import * as core from "../../src/client/core";
import type { ErrorCode } from "../../src/index";
import type { TestApp } from "../../src/testing/index";
import { as } from "../fixtures/app";

/** What these tests need of a test app: where it listens, and its sockets. */
export type App = Pick<TestApp, "url"> & { readonly server: Pick<TestApp["server"], "io"> };

/** The live stores of a test file: call once per file, after `e2eApp()`, so they close before its apps. */
export function liveStores() {
  const connections: core.QuickdrawConnection[] = [];
  afterEach(() => {
    for (const connection of connections.splice(0)) {
      connection.close();
    }
  });
  /** A live store as `userId`, whose connection nobody has opened yet. */
  const unopened = (
    app: App,
    userId: string,
    options: Partial<core.QuickdrawConnectionOptions> = {},
  ): core.LiveStore => {
    const connection = core.createQuickdrawConnection({
      url: app.url,
      auth: { principal: as(userId) },
      transports: ["websocket"],
      // Back quickly after an outage: the tests wait for it.
      socketOptions: { reconnectionDelay: 20, reconnectionDelayMax: 50 },
      ...options,
    });
    connections.push(connection);
    return core.liveStoreOf(connection);
  };
  return {
    unopened,
    /** A live store as `userId`, made before its connection opens, as a script makes it. */
    as(...made: Parameters<typeof unopened>): core.LiveStore {
      const live = unopened(...made);
      live.connection.open();
      return live;
    },
  };
}

/** Drops the socket at its transport, as a network outage does, and keeps Socket.IO from reconnecting. */
export async function drop(app: App, connection: core.QuickdrawConnection): Promise<void> {
  const { id } = connection.socket;
  connection.socket.io.reconnection(false);
  connection.socket.io.engine.close();
  await vi.waitFor(() => {
    expect(id !== undefined && app.server.io.sockets.sockets.has(id)).toBe(false);
  });
}

/** Lets Socket.IO connect again, and waits for the new socket's hello. */
export async function bringBack(connection: core.QuickdrawConnection): Promise<void> {
  const before = connection.getState().hello;
  connection.socket.io.reconnection(true);
  connection.socket.connect();
  await vi.waitFor(() => {
    const { status, hello } = connection.getState();
    expect(status === "connected" && hello !== null && hello !== before).toBe(true);
  });
}

/** Closes every socket's transport from the server's side: each client reconnects by itself. */
export function breakLines(app: App): void {
  for (const socket of app.server.io.sockets.sockets.values()) {
    socket.conn.close();
  }
}

/** The answer to the next call of `method` never leaves the server, which runs the call and sends its frames. */
export function loseNextAnswer(app: App, method: string): void {
  let lost = false;
  const lose = (packet: unknown[], next: () => void): void => {
    const call = packet[1] as { readonly m?: unknown } | undefined;
    if (!lost && packet[0] === "qd:call" && call?.m === method) {
      lost = true;
      packet.splice(2, 1, () => undefined);
    }
    next();
  };
  for (const socket of app.server.io.sockets.sockets.values()) {
    socket.use(lose);
  }
}

/** The server answers the calls of `method` made on its present sockets only once `release` is called. */
export function holdAnswers(app: App, method: string): { waiting(): number; release(): void } {
  const answers: (() => void)[] = [];
  let released = false;
  const hold = (packet: unknown[], next: () => void): void => {
    const call = packet[1] as { readonly m?: unknown } | undefined;
    const answer = packet[2] as ((...reply: unknown[]) => void) | undefined;
    if (!released && packet[0] === "qd:call" && call?.m === method && answer !== undefined) {
      packet.splice(2, 1, (...reply: unknown[]) => {
        answers.push(() => {
          answer(...reply);
        });
      });
    }
    next();
  };
  for (const socket of app.server.io.sockets.sockets.values()) {
    socket.use(hold);
  }
  return {
    waiting: () => answers.length,
    release() {
      released = true;
      for (const answer of answers.splice(0)) {
        answer();
      }
    },
  };
}

/** Holds back every `qd:hello` `socket` receives until the returned function lets them in. */
export function holdHellos(socket: core.QuickdrawSocket): () => void {
  const patched = socket as unknown as {
    onevent: (packet: { readonly data?: unknown }) => void;
  };
  const deliver = patched.onevent.bind(patched);
  const waiting: { readonly data?: unknown }[] = [];
  patched.onevent = (packet) => {
    if (Array.isArray(packet.data) && packet.data[0] === "qd:hello") {
      waiting.push(packet);
    } else {
      deliver(packet);
    }
  };
  return () => {
    Reflect.deleteProperty(patched, "onevent");
    for (const packet of waiting.splice(0)) {
      deliver(packet);
    }
  };
}

/** The server answers `method` with `error`, without running it, on the sockets that connect from now on, until `stop`. */
export function failCalls(
  app: Pick<App, "server">,
  method: string,
  error: { readonly code: ErrorCode; readonly message: string },
): { asked(): number; stop(): void } {
  let asked = 0;
  let isFailing = true;
  app.server.io.on("connection", (socket) => {
    socket.use((packet: unknown[], next) => {
      const call = packet[1] as { readonly m?: unknown } | undefined;
      const answer = packet[2] as ((reply: unknown) => void) | undefined;
      if (isFailing && packet[0] === "qd:call" && call?.m === method && answer !== undefined) {
        asked += 1;
        answer({ ok: false, e: error });
      } else {
        next();
      }
    });
  });
  return {
    asked: () => asked,
    stop() {
      isFailing = false;
    },
  };
}
