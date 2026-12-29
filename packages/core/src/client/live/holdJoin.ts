// `holdJoin(store, { contract, method, input }, listener)` (RFC 0003 sections
// 11.5 and 12.5): stays in an app room without React. It runs the joining
// call, a method whose handler puts the calling socket in the room
// (`ctx.rooms.join`), on every connection, as `useJoin` does and by the same
// code (`../joins.ts`): a new socket is in no room until a method joins it.
//
// The listener hears a join's answer before the events that arrive behind it
// (`onEvent`): it is called a microtask after the answer, and each frame
// behind an answer is handed over in a task of its own (`../received.ts`).
//
// React-free, and TanStack-free.

import type { AnyContract } from "../../contract/defineContract";
import type { MethodName, OutputOf } from "../../contract/infer";
import { callData } from "../call";
import { targetOf, type MethodInput } from "../callMethod";
import { shownJoin, startJoins, type JoinSnapshot, type JoinState } from "../joins";
import { copyOf, hashKey } from "../keys";
import { holdingOf, type Holding } from "./holding";
import type { LiveStore } from "./liveStore";
import { unlessSame } from "./same";

/** What `holdJoin` holds: the room a contract's method joins the socket to. */
export type HoldJoinTarget<C extends AnyContract, M extends MethodName<C>> = {
  readonly contract: C;
  /** The joining method: a query or a mutation. */
  readonly method: M;
  /**
   * Called with what each successful join returned: once per connection,
   * where the listener shows that answer again with every later change. For
   * a list the answer sets and events then change.
   */
  readonly onJoined?: (data: OutputOf<C, M>) => void;
} & MethodInput<C, M>;

/** A room a script stays in. */
export interface JoinHolding<Output> extends Holding<JoinSnapshot<Output>> {
  /**
   * Joins again now, after a refusal the user can act on (the room was full,
   * a grant was missing). Does nothing while there is no socket to join with,
   * since the next connection joins anyway.
   */
  retry(): void;
  /**
   * Joins no more: a join on its way is dropped, and the listener is called
   * no more. It does not leave the room, which this socket stays in until a
   * method leaves it (`ctx.rooms.leave`) or it disconnects.
   */
  release(): void;
}

/**
 * Runs `target.method` with `target.input` on every connection of `store`,
 * now included, and calls `listener` with how the join stands: `status`,
 * `isJoined`, `data` (what the method returned) and `error`. For another
 * input, hold another join. Throws a `TypeError` for a method the contract
 * does not declare.
 *
 * @example
 * const board = holdJoin(live, { contract: task, method: "enterBoard", input: { projectId } }, ({ status, error }) => {
 *   if (status === "error") showProblem(error, board.retry);
 * });
 */
export function holdJoin<C extends AnyContract, M extends MethodName<C>>(
  store: LiveStore,
  target: HoldJoinTarget<C, M>,
  listener: (snapshot: JoinSnapshot<OutputOf<C, M>>) => void,
): JoinHolding<OutputOf<C, M>> {
  type Output = OutputOf<C, M>;
  const { connection } = store;
  const { onJoined } = target;
  // Every later connection joins with it, whatever the app does with its object meanwhile.
  const input = copyOf(target.input);
  const { service, method, kind } = targetOf("holdJoin", target.contract, target.method);
  const key = hashKey([input]);
  let state: JoinState<Output> | undefined;
  let shown: JoinSnapshot<Output> | undefined;
  const listeners = new Set<() => void>();
  const joins = startJoins<Output>(
    connection,
    {
      call: () => callData<Output>(connection, { service, method, kind, input }),
      joined: (data) => onJoined?.(data),
    },
    key,
    (next) => {
      state = next(state);
      for (const changed of listeners) {
        changed();
      }
    },
  );
  const held = holdingOf<JoinSnapshot<Output>>(
    {
      connection,
      read() {
        const view = { key, connection: connection.getState(), socketId: connection.socket.id };
        shown = unlessSame(shown, shownJoin(state, view));
        return shown;
      },
      listen(changed) {
        listeners.add(changed);
        return () => {
          listeners.delete(changed);
        };
      },
      letGo: joins.stop,
    },
    listener,
  );
  return Object.freeze({ ...held, retry: joins.retry });
}
