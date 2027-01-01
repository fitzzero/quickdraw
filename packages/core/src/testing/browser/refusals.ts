// What a test has the server refuse: one call, or every live row or list. A
// socket's packet is answered here, before a service hears of it.

import type { Failure } from "../../protocol/envelope";
import type { ErrorCode } from "../../protocol/errors";
import type { Comes } from "./types";

export type { ErrorCode };

interface Packet {
  readonly event: unknown;
  /** The service and the method of a call. */
  readonly service: unknown;
  readonly method: unknown;
}

interface Refusal {
  readonly code: ErrorCode;
  readonly data?: { readonly retryAfterMs: number };
  readonly isOnce: boolean;
  readonly matches: (packet: Packet) => boolean;
}

/**
 * A client asks for a refused row or list again by itself: after about 1, 3,
 * 10 and 30 seconds, or not before the server says. No test takes that long.
 */
const NOT_BY_ITSELF = { retryAfterMs: 5 * 60_000 };

function memberOf(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
}

/** Everything that is refused right now. */
export class Refusals {
  private readonly active = new Set<Refusal>();

  /** Refuses the next call of `name`: `"rename"`, or `"taskService.rename"`. */
  public refuseNext(name: string, code: ErrorCode): void {
    this.active.add({
      code,
      isOnce: true,
      matches: ({ event, service, method }) =>
        event === "qd:call" && (method === name || `${String(service)}.${String(method)}` === name),
    });
  }

  /** Refuses every `event`, until the returned function runs. */
  public refuseAll(event: "qd:sub" | "qd:col:sub", comes: Comes): () => void {
    const refusal: Refusal = {
      code: "INTERNAL",
      isOnce: false,
      matches: (packet) => packet.event === event,
      ...(comes === "when asked" && { data: NOT_BY_ITSELF }),
    };
    this.active.add(refusal);
    return () => {
      this.active.delete(refusal);
    };
  }

  public clear(): void {
    this.active.clear();
  }

  /** Answers a socket's packet when it's refused, and lets every other one pass. */
  public pass([event, envelope, reply]: readonly unknown[], next: () => void): void {
    const packet = { event, service: memberOf(envelope, "s"), method: memberOf(envelope, "m") };
    const refusal = [...this.active].find(({ matches }) => matches(packet));
    if (refusal === undefined || typeof reply !== "function") {
      next();
      return;
    }
    if (refusal.isOnce) {
      this.active.delete(refusal);
    }
    const { code, data } = refusal;
    const failure: Failure = { ok: false, e: { code, message: "Refused by the test", data } };
    Reflect.apply(reply, undefined, [failure]);
  }
}
