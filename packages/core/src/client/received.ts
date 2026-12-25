// What a socket received, handed over one frame after the other, each after
// the answer before it reached its caller (RFC 0003 sections 8.2 and 8.3).
//
// A browser's WebSocket gives every message a task of its own, so whatever an
// answer sets off in promises (`callData`, TanStack Query's own steps,
// `useJoin`'s `then`) has run before the next frame is heard. Other sockets
// hand over several messages in one read: `ws` on Node, and Socket.IO's
// polling everywhere. Socket.IO then hands over each a microtask after the
// last (a tick on Node), and the frame behind an answer overtakes its caller:
// a list that a join's answer sets and each event replaces goes back to the
// older one.
//
// So here, between Socket.IO's decoder and its sockets, before anything
// routes a packet:
//
// - The packets of one read are split into turns, each ending with an answer
//   (an acknowledgement). The first turn is handed over as Socket.IO does it,
//   in the tick it arrived in; each later one in a task of its own.
// - A read with one message, all a browser's WebSocket ever has, is one turn:
//   nothing waits, nor does a frame with no answer before it in its read.
// - The tasks are all asked for as the read arrives, not each by the one
//   before it, so they run ahead of the renders they cause, as a browser's
//   waiting messages do: under load React renders many turns at once.
// - Every packet takes its turn, whatever it carries (calls, events, streams,
//   presence, host and peer frames, the server's disconnect), and so does the
//   end of the transport. An answer that waits has not arrived yet: its call
//   can still be aborted, or time out.
// - A client that disconnects by itself drops what waits, as a browser's
//   socket does. Before `qd:rotate` replaces the socket everything takes its
//   turn (`after`), and before new credentials do it is handed over at once
//   (`flush`), while the connection is still the last session's.
//
// React-free.

import { PacketType, type Packet } from "socket.io-parser";
import { notifyEach } from "./watch";

type Run = () => void;

/** The packets handed over in one task, in order: `full` once its last is an answer, `started` once its task came. */
interface Turn {
  readonly runs: Run[];
  full: boolean;
  started: boolean;
}

/** What waits its turn on one manager's transport. */
export interface Received {
  /** Runs `run` once everything received by now was handed over: at once when nothing waits. */
  after(run: Run): void;
  /**
   * Hands over everything that waits, now and in its order: for new
   * credentials, which must not wait. A frame then does overtake the caller
   * of an answer that waited with it.
   */
  flush(): void;
}

/** The parts of Socket.IO's manager this works on, `private` in its type declarations. */
interface ManagerParts {
  /** A packet was decoded: emits "packet" for its sockets, in a microtask. */
  ondecoded(packet: Packet): void;
  /** The transport closed, or a packet could not be read. */
  onclose(reason: string, description?: unknown): void;
  /** The client closes the transport itself. */
  _close(): void;
  emitReserved(event: "packet", packet: Packet): void;
}

/** A Socket.IO client socket, by its manager. */
interface HasManager {
  readonly io: object;
}

/** A message port as Node has it: one that listens keeps the process alive, unless `unref`. */
type NodePort = MessagePort & { ref?(): void; unref?(): void };

/** True for a timer function a test replaced: fake timers (Vitest's, Jest's, Sinon's) mark theirs so. */
const isFake = (timer: object): boolean => "clock" in timer;

/**
 * Runs each function given to it in a task of its own, in order, ahead of
 * the renders asked for after it:
 *
 * - On Node by `setImmediate`, in the turn of the event loop that read the
 *   socket; a message would come one turn later, after React's renders.
 *   React Native's may be a microtask, so only Node's will do.
 * - Elsewhere over a message channel, which has no timer's 4 ms floor or
 *   background throttling, and so also on Node when fake timers were set
 *   before this module loads: they would hold every frame back.
 * - Without either (React Native, Jest's jsdom) by `setTimeout`: there, fake
 *   timers set before the import do hold frames back.
 *
 * Both timers are taken as the module loads, so those set later never do.
 */
function createTasks(): (run: Run) => void {
  const onNode = typeof process !== "undefined" && typeof process.versions?.node === "string";
  if (onNode && typeof setImmediate === "function" && !isFake(setImmediate)) {
    const immediate = setImmediate;
    return (run) => {
      immediate(run);
    };
  }
  if (typeof MessageChannel !== "function") {
    const timeout = setTimeout;
    return (run) => {
      timeout(run, 0);
    };
  }
  const waiting: Run[] = [];
  let ports: { readonly listening: NodePort; readonly posting: MessagePort } | undefined;
  return (run) => {
    if (ports === undefined) {
      const { port1, port2 } = new MessageChannel();
      const listening: NodePort = port1;
      listening.onmessage = () => {
        const next = waiting.shift();
        if (waiting.length === 0) {
          listening.unref?.();
        }
        next?.();
      };
      ports = { listening, posting: port2 };
    }
    if (waiting.length === 0) {
      ports.listening.ref?.();
    }
    waiting.push(run);
    ports.posting.postMessage(null);
  };
}

/** One for every connection of the page. */
const inTask = createTasks();

/** Runs `run` in a microtask, as Socket.IO hands over a packet; an error it throws is reported from there. */
function inMicrotask(run: Run): void {
  void Promise.resolve().then(run);
}

/** The queue of turns of one manager. */
interface Turns extends Received {
  readonly isEmpty: () => boolean;
  add(run: Run, isAnswer: boolean): void;
  drop(): void;
}

function createTurns(): Turns {
  const turns: Turn[] = [];

  /** Hands over the next packet of `turn`, unless it was handed over or dropped meanwhile. */
  function next(turn: Turn): void {
    const run = turn.runs.shift();
    if (turn.runs.length === 0 && turns[0] === turn) {
      turns.shift();
    }
    run?.();
  }

  /** Hands over the packets of `turn` from now on, each in a microtask. */
  function start(turn: Turn): void {
    turn.started = true;
    turn.runs.forEach(() => {
      inMicrotask(() => {
        next(turn);
      });
    });
  }

  function add(run: Run, isAnswer: boolean): void {
    const last = turns.at(-1);
    if (last !== undefined && !last.full) {
      last.runs.push(run);
      last.full = isAnswer;
      if (last.started) {
        inMicrotask(() => {
          next(last);
        });
      }
      return;
    }
    const turn: Turn = { runs: [run], full: isAnswer, started: false };
    turns.push(turn);
    if (last === undefined) {
      // Nothing is before it: the turn of this very tick.
      start(turn);
    } else {
      inTask(() => {
        start(turn);
      });
    }
  }

  return {
    add,
    isEmpty: () => turns.length === 0,
    after(run) {
      if (turns.length === 0) {
        run();
      } else {
        add(run, false);
      }
    },
    flush() {
      for (let turn = turns[0]; turn !== undefined; turn = turns[0]) {
        notifyEach([turn], next);
      }
    },
    drop() {
      for (const turn of turns.splice(0)) {
        turn.runs.length = 0;
      }
    },
  };
}

/** What each manager received, by the manager: sockets may share one (`forceNew: false`). */
const received = new WeakMap<object, Received>();

/**
 * Hands over what `socket`'s manager receives in turns, from its next
 * connect on. It wraps methods Socket.IO calls on itself; a release without
 * them would keep Socket.IO's own order (`received.test.ts` fails then).
 */
export function receiveInTurns(socket: HasManager): void {
  const manager = socket.io as ManagerParts;
  const parts: readonly unknown[] = [manager.ondecoded, manager.onclose, manager._close];
  if (received.has(manager) || parts.some((part) => typeof part !== "function")) {
    return;
  }
  const turns = createTurns();
  received.set(manager, turns);
  const onclose = manager.onclose.bind(manager);
  const close = manager._close.bind(manager);
  let byClient = false;
  const closed = (reason: string, description?: unknown): void => {
    turns.drop();
    onclose(reason, description);
  };
  manager.ondecoded = (packet) => {
    turns.add(
      () => {
        manager.emitReserved("packet", packet);
      },
      packet.type === PacketType.ACK || packet.type === PacketType.BINARY_ACK,
    );
  };
  manager.onclose = (reason, description) => {
    if (byClient || turns.isEmpty()) {
      closed(reason, description);
    } else {
      turns.add(() => {
        closed(reason, description);
      }, false);
    }
  };
  manager._close = () => {
    byClient = true;
    try {
      close();
    } finally {
      byClient = false;
    }
  };
}

/** What a socket without turns has waiting: nothing, ever. */
const NOTHING: Received = createTurns();

/** What waits on `socket`'s transport: nothing for a socket `receiveInTurns` was not given. */
export function receivedOf(socket: HasManager): Received {
  return received.get(socket.io) ?? NOTHING;
}
