// The client connection against real servers (RFC 0003 sections 8.1 and
// 11.1): the v5 handshake, refusals for another protocol and for refused
// credentials, a session the server ends (the 5.1 audit's CLIENT-1), a
// server that cannot authenticate (`INTERNAL`: the connection keeps the user
// and connects again by itself), new credentials, `qd:access`, `qd:rotate`,
// retaining across a strict-mode remount, and backoff windows.

import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "socket.io";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickdrawError, QUICKDRAW_VERSION, type ProtocolMismatch } from "../index";
import { captureLogger, tick } from "../server/__tests__/fixtures";
import { callData } from "./call";
import {
  createQuickdrawConnection,
  credentialsEpochOf,
  endedSessionOf,
  lastUserOf,
  callHoldOf,
  isServerDisconnect,
  isSessionRefusal,
  onHelloAccessChange,
  type ConnectionState,
  type QuickdrawConnection,
} from "./connection";
import { reloadOncePerSession, RELOAD_KEY_PREFIX } from "./reload";
import { alice, bob, clientHarness, testAuth, until, whenStatus } from "./__tests__/fixtures";

const harness = clientHarness();

const echo = { service: "probeService", method: "echo", input: { text: "who" } } as const;

async function caller(connection: Parameters<typeof callData>[0]): Promise<unknown> {
  const reply = await callData<{ readonly userId: unknown }>(connection, echo);
  return reply.userId;
}

/** A Socket.IO server that refuses every handshake as a server of protocol 6 would. */
async function protocolSixServer(): Promise<{ readonly url: string; close(): Promise<void> }> {
  const httpServer = createHttpServer();
  const io = new Server(httpServer);
  io.use((_socket, next) => {
    const error = new Error("This server speaks quickdraw protocol 6") as Error & {
      data?: unknown;
    };
    error.data = { code: "PROTOCOL_MISMATCH", expected: 6 };
    next(error);
  });
  await new Promise<void>((resolve) => {
    httpServer.listen(0, "127.0.0.1", resolve);
  });
  const { port } = httpServer.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        void io.close(() => {
          resolve();
        });
      }),
  };
}

/**
 * A server whose `authenticate` fails as an outage of its session store
 * would (a plain `Error`, refused `INTERNAL`) for the next `fail(times)`
 * handshakes, and counts the handshakes it sees.
 */
async function outageServer() {
  let outages = 0;
  let handshakes = 0;
  const { app } = await harness.start({
    auth: {
      authenticate: (request) => {
        handshakes += 1;
        if (outages > 0) {
          outages -= 1;
          throw new Error("the session store is down");
        }
        return testAuth.authenticate?.(request);
      },
    },
    logger: captureLogger(),
  });
  return {
    app,
    fail(times: number): void {
      outages = times;
    },
    handshakes: () => handshakes,
    /** Drops every socket's transport, as a network blip does: the clients reconnect. */
    drop(): void {
      for (const socket of app.server.io.sockets.sockets.values()) {
        socket.conn.close();
      }
    },
  };
}

/** Every state `connection` takes from now on. */
function statesOf(connection: QuickdrawConnection): ConnectionState[] {
  const states: ConnectionState[] = [];
  connection.subscribe(() => {
    states.push(connection.getState());
  });
  return states;
}

/** Socket.IO's reconnection delays, made short for a test. */
const QUICK_RETRIES = { socketOptions: { reconnectionDelay: 20, reconnectionDelayMax: 40 } };

describe("createQuickdrawConnection", () => {
  it("connects with the v5 handshake beside the credentials, and keeps the server's hello", async () => {
    const handshakes: unknown[] = [];
    const { app } = await harness.start({
      auth: {
        authenticate: (request) => {
          handshakes.push(request.auth);
          return testAuth.authenticate?.(request);
        },
      },
    });
    const connection = harness.connection(app.url, { auth: "carol" });
    const statuses: string[] = [];
    connection.subscribe(() => {
      statuses.push(connection.getState().status);
    });
    expect(connection.getState()).toMatchObject({ status: "idle", hello: null, refusal: null });
    connection.open();
    await whenStatus(connection, "connected");
    expect(handshakes).toEqual([
      { token: "carol", qd: { protocol: 5, client: QUICKDRAW_VERSION } },
    ]);
    await until(() => connection.getState().hello !== null);
    expect(connection.getState().hello).toMatchObject({
      protocol: 5,
      server: QUICKDRAW_VERSION,
      limits: { maxInFlightQueries: 16 },
      features: [],
    });
    expect(statuses.slice(0, 2)).toEqual(["connecting", "connected"]);
    expect(await caller(connection)).toBe("carol");
  });

  it("calls onProtocolMismatch when the server speaks another protocol, and does not retry", async () => {
    const server = await protocolSixServer();
    try {
      const onProtocolMismatch = vi.fn();
      const connection = harness.connection(server.url, { onProtocolMismatch });
      connection.open();
      await whenStatus(connection, "refused");
      const mismatch: ProtocolMismatch = { code: "PROTOCOL_MISMATCH", expected: 6 };
      expect(connection.getState().refusal).toEqual(mismatch);
      expect(onProtocolMismatch).toHaveBeenCalledWith(mismatch);
      expect(connection.socket.active).toBe(false);
      await tick(200);
      expect(onProtocolMismatch).toHaveBeenCalledTimes(1);
      expect(connection.getState().status).toBe("refused");
    } finally {
      await server.close();
    }
  });

  it("is refused with UNAUTHENTICATED, not a protocol mismatch, when authenticate refuses", async () => {
    const { app } = await harness.start({
      auth: {
        authenticate: () => {
          throw new QuickdrawError("UNAUTHENTICATED", "the session expired");
        },
      },
      logger: captureLogger(),
    });
    const onProtocolMismatch = vi.fn();
    const connection = harness.connection(app.url, { onProtocolMismatch });
    connection.open();
    await whenStatus(connection, "refused");
    expect(connection.getState().refusal).toEqual({ code: "UNAUTHENTICATED" });
    expect(onProtocolMismatch).not.toHaveBeenCalled();
  });

  it("forgets the hello and the grants when the server ends the session (CLIENT-1)", async () => {
    const { app } = await harness.start();
    const connection = await harness.connect(app.url);
    await until(() => connection.getState().hello !== null);
    app.server.access.disconnectUser("alice");
    await whenStatus(connection, "disconnected");
    expect(connection.getState()).toMatchObject({
      hello: null,
      serviceAccess: null,
      reconnecting: false,
    });
  });

  it("forgets the hello and fails the calls it held when a reconnect is refused (CLIENT-1)", async () => {
    let revoked = false;
    const { app } = await harness.start({
      auth: {
        authenticate: (request) => {
          if (revoked) {
            throw new QuickdrawError("UNAUTHENTICATED", "revoked");
          }
          return testAuth.authenticate?.(request);
        },
      },
      logger: captureLogger(),
    });
    const connection = await harness.connect(app.url);
    await until(() => connection.getState().hello !== null);
    revoked = true;
    // The transport drops without the server ending the session: the client reconnects, and is refused.
    for (const socket of app.server.io.sockets.sockets.values()) {
      socket.conn.close();
    }
    await until(() => connection.getState().reconnecting);
    // A dropped transport keeps the credentials epoch; the refused session moves it on.
    expect(credentialsEpochOf(connection)).toBe(0);
    const pending = callData(connection, echo);
    await whenStatus(connection, "refused");
    expect(connection.getState()).toMatchObject({
      hello: null,
      serviceAccess: null,
      refusal: { code: "UNAUTHENTICATED" },
    });
    expect(credentialsEpochOf(connection)).toBe(1);
    // The hello held through the drop says whose session the refusal ended.
    expect(endedSessionOf(connection)?.hello?.userId).toBe(alice.userId);
    await expect(pending).rejects.toMatchObject({
      code: "CANCELLED",
      message: "The session ended before the call was sent",
    });
    expect(callHoldOf(connection)?.size).toBe(0);
    // Refused again with no hello between: the session ended is still Alice's.
    connection.open();
    await until(() => credentialsEpochOf(connection) === 2);
    expect(endedSessionOf(connection)?.hello?.userId).toBe(alice.userId);
  });

  it("keeps the user through reconnects refused with INTERNAL, and connects again by itself", async () => {
    const server = await outageServer();
    const connection = await harness.connect(server.app.url, QUICK_RETRIES);
    await until(() => connection.getState().hello !== null);
    const reconnected = vi.fn();
    connection.onReconnect(reconnected);
    const states = statesOf(connection);
    const before = server.handshakes();
    // Socket.IO's own reconnect is refused, and so is the connection's first retry.
    server.fail(2);
    server.drop();
    await until(() => connection.getState().reconnecting);
    // A call made meanwhile is held, and goes out once the connection is back, at its hello.
    const pending = caller(connection);
    await until(() => server.handshakes() === before + 3);
    await whenStatus(connection, "connected");
    expect(await pending).toBe("alice");
    expect(states.map((state) => state.status)).not.toContain("refused");
    expect(states.map((state) => state.status)).not.toContain("disconnected");
    expect(states.every((state) => state.hello !== null && state.serviceAccess !== null)).toBe(
      true,
    );
    for (const state of states.filter((each) => each.status === "connecting")) {
      expect(state).toMatchObject({ reconnecting: true, refusal: null });
    }
    expect(reconnected).toHaveBeenCalledTimes(1);
    // The server could not check the credentials: the session stood, and the epoch with it.
    expect(credentialsEpochOf(connection)).toBe(0);
  });

  it("connects by itself once the server can authenticate a first connect it refused with INTERNAL", async () => {
    const server = await outageServer();
    server.fail(1);
    const connection = harness.connection(server.app.url, QUICK_RETRIES);
    const states = statesOf(connection);
    connection.open();
    await until(() => connection.getState().hello?.userId === "alice");
    expect(server.handshakes()).toBe(2);
    expect(states.map((state) => state.status)).not.toContain("refused");
    // never connected on these credentials: connecting, not reconnecting
    expect(states.some((state) => state.reconnecting)).toBe(false);
  });

  it("is refused with INTERNAL, and keeps the user, once Socket.IO's reconnection is off", async () => {
    const server = await outageServer();
    const connection = await harness.connect(server.app.url, {
      socketOptions: { reconnection: false },
    });
    await until(() => connection.getState().hello !== null);
    const { hello, serviceAccess } = connection.getState();
    server.fail(1);
    connection.socket.disconnect();
    connection.open();
    await whenStatus(connection, "refused");
    expect(connection.getState().refusal).toEqual({ code: "INTERNAL" });
    expect(connection.getState().hello).toBe(hello);
    expect(connection.getState().serviceAccess).toBe(serviceAccess);
  });

  it("stops connecting again when the app closes it", async () => {
    const server = await outageServer();
    server.fail(100);
    const connection = harness.connection(server.app.url, {
      socketOptions: { reconnectionDelay: 150, reconnectionDelayMax: 150 },
    });
    const refused: unknown[] = [];
    connection.socket.on("connect_error", (error) => refused.push(error));
    connection.open();
    await until(() => refused.length === 1);
    connection.close();
    await new Promise((resolve) => {
      setTimeout(resolve, 500);
    });
    expect(server.handshakes()).toBe(1);
    expect(connection.getState().status).toBe("idle");
  });

  it("keeps the hello through a refusal that is not the session's", async () => {
    const { app } = await harness.start();
    const onProtocolMismatch = vi.fn();
    const connection = await harness.connect(app.url, { onProtocolMismatch });
    await until(() => connection.getState().hello !== null);
    const { hello, serviceAccess } = connection.getState();
    // A reconnect a server of another protocol refused, once Socket.IO gave up on the socket.
    connection.socket.disconnect();
    const refused = Object.assign(new Error("This server speaks quickdraw protocol 6"), {
      data: { code: "PROTOCOL_MISMATCH", expected: 6 },
    });
    (
      connection.socket as unknown as { emitReserved(event: string, error: Error): void }
    ).emitReserved("connect_error", refused);
    expect(connection.getState()).toMatchObject({
      status: "refused",
      refusal: { code: "PROTOCOL_MISMATCH" },
    });
    expect(connection.getState().hello).toBe(hello);
    expect(connection.getState().serviceAccess).toBe(serviceAccess);
    expect(onProtocolMismatch).toHaveBeenCalledTimes(1);
  });

  it("ends the session for the server's disconnect and a refusal of the session, nothing else", () => {
    expect(isServerDisconnect("io server disconnect")).toBe(true);
    for (const reason of [
      "io client disconnect",
      "transport close",
      "transport error",
      "ping timeout",
      "parse error",
      undefined,
    ]) {
      expect(isServerDisconnect(reason)).toBe(false);
    }
    expect(isSessionRefusal({ code: "UNAUTHENTICATED" })).toBe(true);
    expect(isSessionRefusal({ code: "FORBIDDEN" })).toBe(true);
    for (const data of [
      { code: "PROTOCOL_MISMATCH", expected: 6 },
      { code: "INTERNAL" },
      { code: "REFUSED" },
      "UNAUTHENTICATED",
      null,
      undefined,
    ]) {
      expect(isSessionRefusal(data)).toBe(false);
    }
  });

  it("counts other credentials and a session the server ends in its epoch, nothing else", async () => {
    const { app } = await harness.start();
    const connection = await harness.connect(app.url, { auth: { principal: alice } });
    await until(() => connection.getState().hello?.userId === alice.userId);
    expect(credentialsEpochOf(connection)).toBe(0);
    // A dropped transport, the app's close and open, and the same credentials again keep it.
    for (const socket of app.server.io.sockets.sockets.values()) {
      socket.conn.close();
    }
    await until(() => connection.getState().reconnecting);
    await whenStatus(connection, "connected");
    connection.close();
    connection.open();
    await whenStatus(connection, "connected");
    expect(connection.setAuth({ principal: alice })).toBe(false);
    expect(credentialsEpochOf(connection)).toBe(0);
    expect(endedSessionOf(connection)).toBeUndefined();
    // Other credentials move it on at once, and so does the server ending the session.
    connection.setAuth({ principal: bob });
    expect(credentialsEpochOf(connection)).toBe(1);
    await until(() => connection.getState().hello?.userId === bob.userId);
    app.server.access.disconnectUser(bob.userId);
    await whenStatus(connection, "disconnected");
    expect(credentialsEpochOf(connection)).toBe(2);
    // That epoch keeps whose session it was, until other credentials begin the next.
    expect(endedSessionOf(connection)?.hello?.userId).toBe(bob.userId);
    connection.setAuth({ principal: alice });
    expect(credentialsEpochOf(connection)).toBe(3);
    expect(endedSessionOf(connection)).toBeUndefined();
    // A connection made elsewhere (a mock's) has none.
    expect(credentialsEpochOf({} as QuickdrawConnection)).toBe(0);
    expect(endedSessionOf({} as QuickdrawConnection)).toBeUndefined();
  });

  it("knows whose page it is through an ended session and anonymous hellos, until other credentials", async () => {
    const { app } = await harness.start();
    const auth: { principal?: typeof alice } = { principal: alice };
    const connection = await harness.connect(app.url, { auth });
    // As a cookie that is another one by the next connect
    const reconnect = async (principal: typeof alice | undefined): Promise<void> => {
      const before = connection.getState().hello;
      auth.principal = principal;
      connection.close();
      connection.open();
      await until(() => ![null, before].includes(connection.getState().hello));
    };
    await until(() => connection.getState().hello !== null);
    expect(lastUserOf(connection)).toBe(alice.userId);
    app.server.access.disconnectUser(alice.userId);
    await whenStatus(connection, "disconnected");
    expect(lastUserOf(connection)).toBe(alice.userId);
    await reconnect(undefined);
    expect(connection.getState().hello?.userId).toBeNull();
    expect(lastUserOf(connection)).toBe(alice.userId);
    await reconnect(bob);
    await reconnect(undefined);
    expect(lastUserOf(connection)).toBe(bob.userId);
    connection.setAuth({ refreshed: true });
    expect(lastUserOf(connection)).toBeUndefined();
    await until(() => connection.getState().hello !== null);
    expect(lastUserOf(connection)).toBeNull();
  });

  it("reconnects with new credentials, and only when they change", async () => {
    const { app } = await harness.start();
    const connection = await harness.connect(app.url, {
      auth: { principal: { userId: "alice", kind: "user" } },
    });
    expect(await caller(connection)).toBe("alice");
    const first = connection.socket.id;
    connection.setAuth({ principal: { kind: "user", userId: "alice" } });
    expect(connection.getState().status).toBe("connected");
    connection.setAuth({ principal: bob });
    expect(connection.getState().status).toBe("connecting");
    await whenStatus(connection, "connected");
    expect(connection.socket.id).not.toBe(first);
    expect(await caller(connection)).toBe("bob");
    connection.setAuth("dave");
    await whenStatus(connection, "connected");
    expect(await caller(connection)).toBe("dave");
    connection.setAuth(null);
    await whenStatus(connection, "connected");
    expect(await caller(connection)).toBeNull();
  });

  it("treats a token string and { token } of the same value as the same credentials", async () => {
    const { app } = await harness.start();
    const connection = await harness.connect(app.url, { auth: "carol" });
    const first = connection.socket.id;
    expect(connection.setAuth({ token: "carol" })).toBe(false);
    expect(connection.setAuth("carol")).toBe(false);
    expect(connection.getState().status).toBe("connected");
    expect(connection.socket.id).toBe(first);
    expect(await caller(connection)).toBe("carol");
    expect(connection.setAuth({ token: "dave" })).toBe(true);
    await whenStatus(connection, "connected");
    expect(await caller(connection)).toBe("dave");
  });

  it("fails a call held while offline with CANCELLED when the credentials change, and never sends it", async () => {
    const { app, records, counter: counterService } = await harness.start();
    const connection = await harness.connect(app.url, { auth: { principal: alice } });
    await until(() => connection.getState().hello?.userId === alice.userId);
    // A network outage: Socket.IO keeps the socket active, and the connection holds the calls.
    const manager = connection.socket.io;
    manager.reconnection(false);
    manager.engine.close();
    await until(() => !connection.socket.connected);
    const bump = callData(connection, {
      service: "counterService",
      method: "bump",
      input: { name: "offline" },
      kind: "mutation",
    });
    expect(callHoldOf(connection)?.size).toBe(1);
    expect(connection.socket.sendBuffer).toEqual([]);
    // Alice signs out and Bob signs in on the same tab before the network is back.
    manager.reconnection(true);
    connection.setAuth({ principal: bob });
    await expect(bump).rejects.toMatchObject({
      code: "CANCELLED",
      message: "The credentials changed before the call was sent",
    });
    expect(callHoldOf(connection)?.size).toBe(0);
    await until(() => connection.getState().hello?.userId === bob.userId);
    expect(await caller(connection)).toBe(bob.userId);
    expect(records.filter((record) => record.method === "bump")).toEqual([]);
    expect(counterService.values.get("offline")).toBeUndefined();
  });

  it("fails a call held for the socket's hello with CANCELLED when it closes", async () => {
    const { app, records } = await harness.start();
    const connection = await harness.connect(app.url);
    const manager = connection.socket.io;
    manager.reconnection(false);
    manager.engine.close();
    await until(() => !connection.socket.connected);
    const bump = callData(connection, {
      service: "counterService",
      method: "bump",
      input: { name: "closed" },
      kind: "mutation",
    });
    expect(callHoldOf(connection)?.size).toBe(1);
    connection.close();
    await expect(bump).rejects.toMatchObject({
      code: "CANCELLED",
      message: "The connection closed before the call was sent",
    });
    expect(callHoldOf(connection)?.size).toBe(0);
    manager.reconnection(true);
    connection.open();
    await whenStatus(connection, "connected");
    expect(await caller(connection)).toBe(alice.userId);
    expect(records.filter((record) => record.method === "bump")).toEqual([]);
  });

  it("keeps the grants from the hello and from qd:access, and drops them with the credentials", async () => {
    const grants = new Map<string, Record<string, "Read" | "Moderate">>([
      ["alice", { probeService: "Read" }],
    ]);
    const { app } = await harness.start({
      auth: { ...testAuth, loadServiceAccess: (userId) => grants.get(userId) },
    });
    const connection = harness.connection(app.url);
    expect(connection.getState().serviceAccess).toBeNull();
    connection.open();
    await until(() => connection.getState().hello !== null);
    expect(connection.getState().hello?.userId).toBe("alice");
    expect(connection.getState().serviceAccess).toEqual({ probeService: "Read" });
    grants.set("alice", { probeService: "Moderate" });
    await app.server.access.refresh("alice");
    await until(() => connection.getState().serviceAccess?.probeService === "Moderate");
    connection.setAuth({ principal: bob });
    expect(connection.getState()).toMatchObject({ hello: null, serviceAccess: null });
    await until(() => connection.getState().hello !== null);
    expect(connection.getState()).toMatchObject({ hello: { userId: "bob" }, serviceAccess: {} });
  });

  it("waits the server's time limit plus 2 s once the hello says it, unless timeoutMs was given", async () => {
    const { app } = await harness.start();
    const connection = harness.connection(app.url);
    expect(connection.timeoutMs).toBe(10_000);
    connection.open();
    await until(() => connection.getState().hello !== null);
    expect(connection.getState().hello?.limits.callTimeoutMs).toBe(30_000);
    expect(connection.timeoutMs).toBe(32_000);
    const fixed = await harness.connect(app.url, { timeoutMs: 1500 });
    await until(() => fixed.getState().hello !== null);
    expect(fixed.timeoutMs).toBe(1500);
  });

  it("is reconnecting while a dropped socket comes back, rejoins its topics, and tells onReconnect", async () => {
    const { app } = await harness.start();
    const connection = await harness.connect(app.url);
    const reconnects = vi.fn();
    const stop = connection.onReconnect(reconnects);
    const seen: boolean[] = [];
    connection.subscribe(() => {
      seen.push(connection.getState().reconnecting);
    });
    const first = connection.socket.id;
    app.server.rotate({ withinMs: 0 });
    await until(
      () => connection.socket.id !== first && connection.getState().status === "connected",
    );
    expect(seen).toContain(true);
    expect(connection.getState().reconnecting).toBe(false);
    expect(reconnects).toHaveBeenCalledTimes(1);
    connection.setAuth({ principal: bob });
    expect(connection.getState()).toMatchObject({ status: "connecting", reconnecting: false });
    await whenStatus(connection, "connected");
    expect(reconnects).toHaveBeenCalledTimes(1);
    stop();
    const second = connection.socket.id;
    app.server.rotate({ withinMs: 0 });
    await until(
      () => connection.socket.id !== second && connection.getState().status === "connected",
    );
    expect(reconnects).toHaveBeenCalledTimes(1);
  });

  it("tells onHello of every hello: the current one, each reconnect's and new credentials'", async () => {
    const { app } = await harness.start();
    const connection = await harness.connect(app.url);
    await until(() => connection.getState().hello !== null);
    const hellos: (string | null)[] = [];
    const stop = connection.onHello((hello) => {
      hellos.push(hello.userId);
    });
    // The hello the connection has: in a microtask, not while onHello runs.
    expect(hellos).toEqual([]);
    await until(() => hellos.length === 1);
    const first = connection.socket.id;
    app.server.rotate({ withinMs: 0 });
    await until(() => hellos.length === 2);
    expect(connection.socket.id).not.toBe(first);
    connection.setAuth({ principal: bob });
    await until(() => hellos.length === 3);
    expect(hellos).toEqual([alice.userId, alice.userId, bob.userId]);
    stop();
    const later: unknown[] = [];
    connection.onHello((hello) => later.push(hello));
    await until(() => later.length === 1);
    app.server.rotate({ withinMs: 0 });
    await until(() => later.length === 2);
    expect(hellos).toHaveLength(3);
  });

  it("names the server in each hello: the same id after a blip, another after a restart", async () => {
    const first = await harness.start();
    const connection = await harness.connect(first.app.url);
    await until(() => connection.getState().hello !== null);
    const id = connection.getState().hello?.serverId;
    expect(id).toEqual(expect.any(String));
    const hellos: string[] = [];
    connection.onHello((hello) => hellos.push(hello.serverId));
    first.app.server.rotate({ withinMs: 0 });
    await until(() => hellos.length === 2);
    expect(hellos).toEqual([id, id]);
    // Another server, as after a restart: another id.
    const second = await harness.start();
    const elsewhere = await harness.connect(second.app.url);
    await until(() => elsewhere.getState().hello !== null);
    expect(elsewhere.getState().hello?.serverId).not.toBe(id);
  });

  it("calls an onHello listener that stopped before its microtask with nothing", async () => {
    const { app } = await harness.start();
    const connection = await harness.connect(app.url);
    await until(() => connection.getState().hello !== null);
    const listener = vi.fn();
    connection.onHello(listener)();
    await tick();
    expect(listener).not.toHaveBeenCalled();
  });

  it("reconnects within the window a qd:rotate frame gives", async () => {
    const { app } = await harness.start();
    const connection = await harness.connect(app.url);
    const first = connection.socket.id;
    const statuses: string[] = [];
    connection.subscribe(() => {
      statuses.push(connection.getState().status);
    });
    app.server.rotate({ withinMs: 100 });
    await until(
      () => connection.socket.id !== first && connection.getState().status === "connected",
      2000,
    );
    expect(statuses).toContain("connecting");
    expect(statuses).not.toContain("disconnected");
    expect(await caller(connection)).toBe(alice.userId);
  });

  it("keeps its socket through a release and retain in one tick, and closes a tick after the last release", async () => {
    const { app } = await harness.start();
    const sockets = new Set<string>();
    app.server.io.on("connection", (socket) => {
      sockets.add(socket.id);
    });
    const connection = harness.connection(app.url);
    const release = connection.retain();
    await whenStatus(connection, "connected");
    const id = connection.socket.id;
    release();
    const again = connection.retain();
    await tick(50);
    expect(connection.getState().status).toBe("connected");
    expect(connection.socket.id).toBe(id);
    again();
    again();
    expect(connection.getState().status).toBe("connected");
    await whenStatus(connection, "idle");
    expect(connection.socket.connected).toBe(false);
    expect(sockets.size).toBe(1);
  });

  it("ends a backoff window on its own, never shortens one, and clears them on close", async () => {
    const { app } = await harness.start();
    const connection = await harness.connect(app.url);
    connection.reportRateLimited("subscription", 250);
    expect(connection.getState().backoff.subscription).toBeGreaterThan(Date.now());
    await until(() => connection.getState().backoff.subscription === undefined, 1000);
    expect(connection.backoffRemaining("subscription")).toBe(0);
    connection.reportRateLimited("query", 2000);
    const ends = connection.getState().backoff.query;
    connection.reportRateLimited("query", 250);
    expect(connection.getState().backoff.query).toBe(ends);
    connection.close();
    expect(connection.getState()).toMatchObject({ status: "idle", backoff: {} });
  });

  it("tells onHelloAccessChange only when a subsequent hello names other grants for the same user", async () => {
    const grants = new Map<string, Record<string, "Read" | "Moderate">>([
      ["alice", { probeService: "Read" }],
      ["bob", { probeService: "Moderate" }],
    ]);
    let sessionUser = alice;
    const { app } = await harness.start({
      auth: {
        authenticate: () => sessionUser,
        loadServiceAccess: (userId) => grants.get(userId) ?? {},
      },
    });
    const connection = harness.connection(app.url, { auth: {} });
    const changes = vi.fn();
    const stop = onHelloAccessChange(connection, changes);
    connection.open();
    await until(() => connection.getState().hello !== null);
    // First hello is not a change.
    expect(changes).not.toHaveBeenCalled();

    const rotateAndWait = async (): Promise<void> => {
      const before = connection.getState().hello;
      app.server.rotate({ withinMs: 0 });
      await until(() => {
        const { status, hello } = connection.getState();
        return status === "connected" && hello !== null && hello !== before;
      });
    };

    // Same grants on reconnect: silent.
    await rotateAndWait();
    expect(changes).toHaveBeenCalledTimes(0);

    // Changed grant on reconnect: fires once.
    grants.set("alice", { probeService: "Moderate" });
    await rotateAndWait();
    expect(changes).toHaveBeenCalledTimes(1);

    // Live qd:access lowers the grant; reconnecting with that same grant is silent.
    grants.set("alice", { probeService: "Read" });
    await app.server.access.refresh("alice");
    await until(() => connection.getState().serviceAccess?.probeService === "Read");
    expect(changes).toHaveBeenCalledTimes(1);
    await rotateAndWait();
    expect(changes).toHaveBeenCalledTimes(1);

    // Another user arriving on the same connection (cookie switched): silent.
    sessionUser = bob;
    await rotateAndWait();
    expect(connection.getState().hello?.userId).toBe("bob");
    expect(changes).toHaveBeenCalledTimes(1);

    // New credentials via setAuth clear hello first: silent.
    sessionUser = alice;
    grants.set("alice", {});
    connection.setAuth({ refreshed: true });
    await until(() => connection.getState().hello?.userId === "alice");
    expect(changes).toHaveBeenCalledTimes(1);

    // Server-ended session clears hello first: silent when re-opened.
    app.server.access.disconnectUser("alice");
    await whenStatus(connection, "disconnected");
    grants.set("alice", { probeService: "Read" });
    connection.open();
    await until(() => connection.getState().hello !== null);
    expect(changes).toHaveBeenCalledTimes(1);

    // Stopped listener hears nothing further.
    stop();
    grants.set("alice", { probeService: "Moderate" });
    await rotateAndWait();
    expect(changes).toHaveBeenCalledTimes(1);
  });

  it("refuses a missing url or a time limit that is not a positive number", () => {
    expect(() => createQuickdrawConnection({ url: "" })).toThrow(TypeError);
    for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31]) {
      expect(() => createQuickdrawConnection({ url: "http://x", timeoutMs })).toThrow(
        "timeoutMs must be a number of milliseconds",
      );
    }
  });
});

describe("reloadOncePerSession", () => {
  const mismatch = (expected: number): ProtocolMismatch => ({
    code: "PROTOCOL_MISMATCH",
    expected,
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does nothing without a DOM", () => {
    expect(globalThis).not.toHaveProperty("location");
    expect(() => {
      reloadOncePerSession(mismatch(6));
    }).not.toThrow();
  });

  it("reloads the page once per browser session and server protocol", () => {
    const reload = vi.fn();
    const stored = new Map<string, string>();
    vi.stubGlobal("location", { reload });
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    reloadOncePerSession(mismatch(6));
    reloadOncePerSession(mismatch(6));
    expect(reload).toHaveBeenCalledTimes(1);
    expect([...stored.keys()]).toEqual([`${RELOAD_KEY_PREFIX}6`]);
    reloadOncePerSession(mismatch(7));
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("does not reload when it cannot record the reload", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("storage is disabled");
      },
      setItem: () => undefined,
    });
    reloadOncePerSession(mismatch(6));
    expect(reload).not.toHaveBeenCalled();
  });
});
