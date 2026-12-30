// Has the pages of some users connect anew, on every server. A write may have
// taken something from them, and either nobody knows whether it's stored, or
// the server had to find out by itself, so nothing ran that the app does after
// a commit (`../uow/lostWrites.ts`). As a page comes back it's checked
// afresh: who it is, its grants, and every row, list and room it asks for.
//
// The connection is closed, as a server that shuts down closes it
// (`../lifecycle.ts`). The page takes that for a short drop, keeps what it
// shows, and comes back by itself. `socket.disconnect()` would sign it out.
//
// Another server forgets what it has kept about the rows and the users before
// it closes their connections, or a page could be let in from memory. One of an
// earlier version doesn't know the event, and does nothing.

import { emitToNodes, onNodeEvent } from "../cluster/deployment";
import { readAccessChange, type Forgotten, type Taken } from "../access/changes";
import { socketsOf } from "../transports/grants";
import type { Hub } from "./hub";

/** The server-to-server event it's broadcast on behind a cluster adapter. */
export const RECONNECT_EVENT = "quickdraw:reconnect";

type Io = NonNullable<Hub["io"]>;

/** Closes this server's connections of `users`. */
function closeHere(io: Io, users: Iterable<string>): void {
  for (const userId of users) {
    for (const socket of socketsOf(io, userId)) {
      socket.conn.close();
    }
  }
}

/**
 * Closes the connections of `users` on every server, and has the other servers
 * forget what `changes` name. Without a server there are no pages.
 */
export function reconnect(hub: Hub, { users, changes }: Pick<Taken, "users" | "changes">): void {
  const { io, probe } = hub;
  if (io === undefined) {
    return;
  }
  closeHere(io, users);
  if (!probe.local() && users.size + changes.length > 0) {
    emitToNodes(io, RECONNECT_EVENT, { users: [...users], changes });
  }
}

function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Listens for what other servers say with {@link reconnect}. `forget` drops what this one has kept. */
export function listenForReconnects(hub: Hub, forget: (forgotten: Forgotten) => void): void {
  const { io, logger } = hub;
  if (io === undefined) {
    return;
  }
  onNodeEvent(io, logger, RECONNECT_EVENT, (broadcast) => {
    const { users, changes } = (broadcast ?? {}) as Readonly<Record<string, unknown>>;
    const named = listOf(users).filter(
      (user): user is string => typeof user === "string" && user.length > 0,
    );
    const forgotten: Forgotten[] = [
      ...listOf(changes).flatMap((change) => readAccessChange(change) ?? []),
      ...named.map((userId) => ({ userId })),
    ];
    for (const one of forgotten) {
      forget(one);
    }
    closeHere(io, named);
  });
}
