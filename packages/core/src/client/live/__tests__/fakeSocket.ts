// A connection whose socket the test drives, for races a real server cannot
// order on demand (a delta that arrives while a snapshot is in flight, a
// page answered after a reload began). It records every frame the client
// emits; the test answers acknowledgements and fires server frames itself.
// Its state holds a hello (as user `u1`) from the start, as a connected
// connection's does, and tells its subscribers when the test changes it.
// 4.1's `useCollection` tests drove a mock socket the same way
// (4.1 `src/client/useCollection.test.tsx:44-81`).

import { QueryClient } from "@tanstack/react-query";
import type { HelloFrame } from "../../../protocol/version";
import type { ConnectionState, QuickdrawConnection } from "../../connection";
import { createSubscriptionLane } from "../../lane";
import type { TopicWatch } from "../../watch";

/** The hello a fake connection holds for `userId`: a new object each time, as each connect brings one. */
export function fakeHello(userId: string | null = "u1"): HelloFrame {
  return {
    protocol: 5,
    server: "test",
    serverId: "test-server",
    limits: {} as HelloFrame["limits"],
    features: [],
    userId,
    serviceAccess: {},
  };
}

/** An acknowledgement, as Socket.IO calls it back. */
type Ack = (error: Error | null, reply: unknown) => void;

/** One frame the client emitted, and its acknowledgement when it asked for one. */
export interface Emitted {
  readonly event: string;
  readonly frame: Readonly<Record<string, unknown>>;
  readonly ack: Ack | undefined;
  /** True once its acknowledgement was answered (or failed with the socket). */
  answered: boolean;
}

type Listener = (...args: unknown[]) => void;

/** A fake connection, its emitted frames, and the controls of its socket. */
export function fakeConnection() {
  const listeners = new Map<string, Set<Listener>>();
  const emitted: Emitted[] = [];
  const fire = (event: string, ...args: unknown[]): void => {
    for (const listener of [...(listeners.get(event) ?? [])]) {
      listener(...args);
    }
  };
  const socket = {
    connected: true,
    // What Socket.IO holds back while its engine is gone: nothing here.
    sendBuffer: [] as unknown[],
    on(event: string, listener: Listener) {
      const set = listeners.get(event) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(event, set);
      return socket;
    },
    emit(event: string, frame: Readonly<Record<string, unknown>>, ack?: Ack) {
      emitted.push({ event, frame, ack, answered: ack === undefined });
      return socket;
    },
    timeout() {
      return {
        emit(event: string, frame: Readonly<Record<string, unknown>>, ack: Ack) {
          emitted.push({ event, frame, ack, answered: false });
        },
      };
    },
    listeners: (event: string): Listener[] => [...(listeners.get(event) ?? [])],
  };
  const host = { socket, timeoutMs: () => 10_000, hello: () => null, backoffRemaining: () => 0 };
  const subscriptionLane = createSubscriptionLane(
    host as unknown as Parameters<typeof createSubscriptionLane>[0],
  );
  let state: ConnectionState = {
    status: "connected",
    reconnecting: false,
    hello: fakeHello(),
    serviceAccess: {},
    refusal: null,
    backoff: {},
  };
  const stateListeners = new Set<() => void>();
  const reconnectListeners = new Set<() => void>();
  const helloListeners = new Set<(hello: HelloFrame) => void>();
  const watches = new Set<TopicWatch>();
  let joining: Promise<void> | undefined;
  let calls = 0;
  const connection = {
    socket,
    subscriptionLane,
    timeoutMs: 10_000,
    nextCallId: () => {
      calls += 1;
      return calls;
    },
    getState: () => state,
    subscribe: (listener: () => void) => {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
    onReconnect: (listener: () => void) => {
      reconnectListeners.add(listener);
      return () => {
        reconnectListeners.delete(listener);
      };
    },
    onHello: (listener: (hello: HelloFrame) => void) => {
      helloListeners.add(listener);
      queueMicrotask(() => {
        if (state.hello !== null && helloListeners.has(listener)) {
          listener(state.hello);
        }
      });
      return () => {
        helloListeners.delete(listener);
      };
    },
    watch: (watch: TopicWatch) => {
      watches.add(watch);
      return () => {
        watches.delete(watch);
      };
    },
    waitForJoin: () => joining,
    reportRateLimited: () => undefined,
    backoffRemaining: () => 0,
  } as unknown as QuickdrawConnection;

  const setState = (patch: Partial<ConnectionState>): void => {
    state = { ...state, ...patch };
    for (const listener of [...stateListeners]) {
      listener();
    }
    for (const listener of patch.hello ? [...helloListeners] : []) {
      listener(patch.hello as HelloFrame);
    }
  };
  /** Drops the socket: unanswered frames fail as Socket.IO fails them. */
  const disconnect = (): void => {
    socket.connected = false;
    for (const entry of emitted.filter((candidate) => !candidate.answered)) {
      entry.answered = true;
      entry.ack?.(new Error("socket has been disconnected"), undefined);
    }
    fire("disconnect");
  };
  const waiting = (event: string, index: number): Emitted & { readonly ack: Ack } => {
    const entry = emitted.filter((candidate) => candidate.event === event)[index];
    if (entry?.ack === undefined || entry.answered) {
      throw new Error(`no ${event} #${index} waits for an answer`);
    }
    entry.answered = true;
    return entry as Emitted & { readonly ack: Ack };
  };

  return {
    connection,
    /** Changes the connection's state and tells its subscribers, and then who waits for a hello, as the connection does. */
    setState,
    emitted,
    /** The frames of `event` the client emitted, in order. */
    sent(event: string): Emitted[] {
      return emitted.filter((entry) => entry.event === event);
    },
    /** Answers the acknowledgement of the `index`th frame of `event`. */
    answer(event: string, index: number, reply: unknown): void {
      waiting(event, index).ack(null, reply);
    },
    /** Fails the acknowledgement of the `index`th frame of `event` as Socket.IO does when no answer came in time. */
    fail(event: string, index: number): void {
      waiting(event, index).ack(new Error("operation has timed out"), undefined);
    },
    /** Delivers a server frame to the client. */
    deliver: (event: string, frame: unknown): void => {
      fire(event, frame);
    },
    /** Drops the socket: unanswered frames fail as Socket.IO fails them. */
    disconnect,
    /** Connects the socket again. */
    reconnect(): void {
      socket.connected = true;
      fire("connect");
      for (const listener of [...reconnectListeners]) {
        listener();
      }
    },
    /** The topics watched now, each with the models a watch of the service names. */
    watched: (): string[] =>
      [...watches].map(({ topic, models = [] }) => [topic, ...models].join(" ")),
    /** From now on a topic is being joined, until the returned function is called. Else each is joined at once. */
    holdJoins(): () => void {
      let join = (): void => undefined;
      joining = new Promise((resolve) => {
        join = resolve;
      });
      return () => {
        joining = undefined;
        join();
      };
    },
    /** Tells every watch that its topic was joined only now, after its read. */
    joinLate(): void {
      for (const { onJoined } of [...watches]) {
        onJoined?.();
      }
    },
    /** Tells every watch that its topic has changed. */
    change(): void {
      for (const { service, topic, onChanged } of [...watches]) {
        onChanged({ s: service, topic, rev: 1 });
      }
    },
    /** Closes the connection as the app does: the socket drops and the connection is idle. */
    close(): void {
      disconnect();
      setState({ status: "idle", reconnecting: false });
    },
    listenerCount: (event: string): number => socket.listeners(event).length,
    /** How many subscribe to the connection's state. */
    subscribers: (): number => stateListeners.size,
  };
}

/** A query client for a test. */
export function testQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}
