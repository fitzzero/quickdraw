// When what a user may read has changed (RFC 0003 sections 8.3 and 11.3):
// the server pushes new service grants (`qd:access`), sends a `qd:hello` on
// reconnect that names other grants for the same user than the connection
// last held, or ends a subscription (`qd:revoked`: access to a row or a
// scope was revoked, or its anchor deleted). A method may then answer what
// it refused, or refuse what it served, so the queries read before are asked
// for again: the hooks' through the invalidation coordinator (`session.ts`),
// and a live store's (`live/queries.ts`).
//
// React-free, and TanStack-free.

import { SERVER_EVENTS } from "../contract/names";
import { isName, isRecord } from "../protocol/guards";
import { onHelloAccessChange, type QuickdrawConnection } from "./connection";

/** What told the connection that the user's access may have changed. */
export interface AccessChange {
  /** The service whose queries may answer something else now, or `undefined` when every service's may. */
  readonly service: string | undefined;
  /**
   * True when the news came from a `qd:hello` after a reconnect (the user's
   * grants changed while the connection was away): many pages come back at
   * once after a deploy, so these reads take the reconnect's jitter.
   */
  readonly reconnected: boolean;
}

/**
 * Calls `changed` when what the user may read has changed: new service grants
 * (`qd:access`), a `qd:hello` naming other grants for the same user than the
 * connection last held (`reconnected: true`), or a revoked subscription
 * (`qd:revoked`, naming its service). Returns the function that stops.
 */
export function onAccessChange(
  connection: QuickdrawConnection,
  changed: (change: AccessChange) => void,
): () => void {
  const { socket } = connection;
  const onAccess = (): void => {
    changed({ service: undefined, reconnected: false });
  };
  const onRevoked = (frame: unknown): void => {
    if (isRecord(frame) && isName(frame.s)) {
      changed({ service: frame.s, reconnected: false });
    }
  };
  socket.on(SERVER_EVENTS.access, onAccess);
  socket.on(SERVER_EVENTS.revoked, onRevoked);
  const stopHello = onHelloAccessChange(connection, () => {
    changed({ service: undefined, reconnected: true });
  });
  return () => {
    socket.off(SERVER_EVENTS.access, onAccess);
    socket.off(SERVER_EVENTS.revoked, onRevoked);
    stopHello();
  };
}
