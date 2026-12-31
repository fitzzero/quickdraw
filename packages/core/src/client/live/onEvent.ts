// `onEvent(live, { contract, event }, listener)` (RFC 0003 sections 8.3,
// 11.5 and 12.5): hears a contract's typed room events without React, from
// the event handlers `useEvent` registers with too (`events.ts`). The socket
// gets the events of the rooms a method joined it to (`ctx.rooms.join`), so
// pair it with `holdJoin` on that method. It listens on through a reconnect
// and another user's hello: what arrives is what that socket is sent.
//
// React-free, and TanStack-free.

import type { AnyContract } from "../../contract/defineContract";
import type { ContractFacts } from "../../contract/facts";
import type { EventName, EventPayloadOf } from "../../contract/infer";
import type { EventHandler } from "./events";
import type { Releasable } from "./holding";
import type { LiveData } from "./stores";

/** The event {@link onEvent} hears. */
export interface OnEventTarget<C extends AnyContract, K extends EventName<C>> {
  readonly contract: C;
  readonly event: K;
}

/**
 * Calls `listener` with the payload of each event `target.event` of
 * `target.contract` the socket receives, until `release()`: every one, as it
 * arrives. `live` is a live store, or a provider's live data
 * (`useQuickdraw().live`). Throws a `TypeError` for an event the contract does not declare.
 *
 * @example
 * const cursors = onEvent(live, { contract: task, event: "cursorMoved" }, ({ userId, x, y }) => {
 *   drawCursor(userId, x, y);
 * });
 */
export function onEvent<C extends AnyContract, K extends EventName<C>>(
  live: LiveData,
  target: OnEventTarget<C, K>,
  listener: (payload: EventPayloadOf<C, K>) => void,
): Releasable {
  const { event } = target;
  const contract: ContractFacts = target.contract;
  if (!Object.hasOwn(contract.events, event)) {
    throw new TypeError(`onEvent: ${contract.name} declares no event ${event}`);
  }
  return Object.freeze({
    release: live.events.on(contract.name, event, listener as EventHandler),
  });
}
