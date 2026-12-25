// The order in which a connection hands over what it received (RFC 0003
// sections 8.2, 8.3 and 12.5): the answers to its calls and the typed room
// events, each in the order it arrived. An app keeps a list from both, set by
// a join's answer and replaced by each event (`useJoin`, `useEvent`), so an
// older answer must never be heard after a newer event.
//
// One read of the socket can hold several frames: `ws` on Node hands over
// every message of a chunk at once, and Socket.IO's polling every packet of a
// response, each a microtask after the last. A call's promise reaches its
// caller only several microtasks after it is settled (`callData`, TanStack
// Query's own steps, `useJoin`'s `then`), so an event handled at once would
// overtake the answer before it. So:
//
// - From an answer until the next macrotask, when every promise chain it set
//   off has run, events wait in a queue. With no such answer an event is
//   handed over at once, in the tick it arrived in.
// - An answer that arrives while events wait goes behind them: settled at
//   once, it would be heard before them. What follows it waits one macrotask
//   more, for the same reason.
// - `CallRequest.onReply` waits for none of this, and neither do the frames
//   that carry versions (entities and collections).
// - A socket that is gone holds nothing (`end`): its answers are settled, and
//   its events handed over, unless the client itself replaced or closed it:
//   what waited then was for the last session, and is dropped.
//
// React-free: every socket the client makes has one (`createSocket`), kept as
// long as the socket, which lives as long as its connection.

/** Runs `run` in a macrotask of its own, after every microtask queued by then. */
type Later = (run: () => void) => void;

/** `Later` over one message channel, made on first use: no timer, so no 4 ms floor and no background throttling. */
function throughChannel(): Later {
  const waiting: (() => void)[] = [];
  let channel: MessageChannel | undefined;
  return (run) => {
    if (channel === undefined) {
      channel = new MessageChannel();
      channel.port1.onmessage = () => {
        waiting.shift()?.();
      };
    }
    waiting.push(run);
    channel.port2.postMessage(null);
  };
}

/**
 * This runtime's fastest macrotask. `setImmediate` only where it is Node's:
 * React Native's may run as a microtask. An open message channel would keep
 * a Node process alive, so it comes second.
 */
function fastestLater(): Later {
  const onNode = typeof process !== "undefined" && typeof process.versions?.node === "string";
  if (onNode && typeof setImmediate === "function") {
    const immediate = setImmediate;
    return (run) => {
      immediate(run);
    };
  }
  if (typeof MessageChannel === "function") {
    return throughChannel();
  }
  const timeout = setTimeout;
  return (run) => {
    timeout(run, 0);
  };
}

// Taken once, as the module loads: a test's fake timers never hold an event back.
const later: Later = /* @__PURE__ */ fastestLater();

/** One frame waiting its turn: an answer's `run` settles its call, an event's calls its handlers. */
interface Waiting {
  readonly kind: "answer" | "event";
  readonly run: () => void;
}

/** Hands over one connection's answers and events in the order they arrived. */
export interface HandOver {
  /** An answer arrived: runs `settle`, which settles its call's promise, now or behind the events that wait. */
  answer(settle: () => void): void;
  /** An event arrived: runs `deliver`, which must not throw, now or once the answers before it were heard. */
  event(deliver: () => void): void;
  /**
   * The socket is gone, so nothing waits any longer: every answer left is
   * settled, and the events left are handed over in their order, or dropped
   * when the client `replaced` or closed the socket itself.
   */
  end(replaced: boolean): void;
}

/** Creates the order of one connection. */
export function createHandOver(): HandOver {
  const queue: Waiting[] = [];
  /** From an answer until everything that waited behind it is handed over. */
  let holding = false;

  function settle(run: () => void): void {
    holding = true;
    run();
    later(next);
  }

  /** The last answers were heard: hands over the events behind them, up to the next answers. */
  function next(): void {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      if (item.kind === "answer") {
        const { run } = item;
        settle(() => {
          run();
          // The answers right behind it are heard in this order too: one wait does for all.
          while (queue[0]?.kind === "answer") {
            queue.shift()?.run();
          }
        });
        return;
      }
      item.run();
    }
    holding = false;
  }

  return Object.freeze({
    answer(run: () => void): void {
      if (queue.length > 0) {
        queue.push({ kind: "answer", run });
      } else if (holding) {
        // The macrotask on its way comes after this answer's promise chain too.
        run();
      } else {
        settle(run);
      }
    },
    event(run: () => void): void {
      if (holding) {
        queue.push({ kind: "event", run });
      } else {
        run();
      }
    },
    end(replaced: boolean): void {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
        if (item.kind === "answer" || !replaced) {
          item.run();
        }
      }
    },
  });
}

/** The order of each socket `createSocket` made. */
const orders = new WeakMap<object, HandOver>();

/**
 * Gives a new `socket` its order. Its "disconnect" listener is the socket's
 * first, so what the socket received reaches the app before anything its end
 * sets off (a cache emptied, a status). A socket the client gave up itself
 * (new credentials, `close`, `qd:rotate`) hands over no event: the handlers
 * may be another user's by now.
 */
export function orderFrames(socket: {
  on(event: "disconnect", listener: (reason: string) => void): unknown;
}): void {
  const handOver = createHandOver();
  orders.set(socket, handOver);
  socket.on("disconnect", (reason) => {
    handOver.end(reason === "io client disconnect");
  });
}

/**
 * The order `socket` hands over its calls' answers (`call.ts`) and its room
 * events (`live/events.ts`) in; `undefined` for a socket made elsewhere,
 * whose answers and events are handed over as they arrive.
 */
export function handOverOf(socket: object): HandOver | undefined {
  return orders.get(socket);
}
