// When what a user may read has changed (RFC 0003 sections 8.3 and 11.3):
// the server pushes new service grants (`qd:access`), or ends a subscription
// (`qd:revoked`: access to a row or a scope was revoked, or its anchor
// deleted). A method may then answer what it refused, or refuse what it
// served, so the queries read before are asked for again: the hooks' through
// the invalidation coordinator (`session.ts`), and a live store's
// (`live/queries.ts`).
//
// React-free, and TanStack-free.

import { SERVER_EVENTS } from "../contract/names";
import { isName, isRecord } from "../protocol/guards";
import type { QuickdrawConnection } from "./connection";

/**
 * Calls `changed` with the service whose queries may answer something else
 * now, or with `undefined` when every service's may (new grants); returns the
 * function that stops.
 */
export function onAccessChange(
  connection: QuickdrawConnection,
  changed: (service: string | undefined) => void,
): () => void {
  const { socket } = connection;
  const onAccess = (): void => {
    changed(undefined);
  };
  const onRevoked = (frame: unknown): void => {
    if (isRecord(frame) && isName(frame.s)) {
      changed(frame.s);
    }
  };
  socket.on(SERVER_EVENTS.access, onAccess);
  socket.on(SERVER_EVENTS.revoked, onRevoked);
  return () => {
    socket.off(SERVER_EVENTS.access, onAccess);
    socket.off(SERVER_EVENTS.revoked, onRevoked);
  };
}
