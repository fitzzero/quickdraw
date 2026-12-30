// The world of what somebody changes (`editsRules.ts`; RFC 0003 section 11.4) in a script's live store: its connection, and what
// shows all over the page of a change that isn't on its way yet.
//
// - There's a line once the server has said hello on it, and not when the socket connects. Until then nobody knows whom a new
//   connection acts for: after `setAuth`, a call made in between would go out as the next user.
// - Whose change it is says a ticket (`issuer.ts`), as for a call: the user's whom the hello names that it was made under, or,
//   made before any hello, the next one's under the same credentials. Another user's hello and a session that the server ends
//   leave nothing of the others.
//
// React-free, and TanStack-free.

import { bringOverlays } from "./bringOverlays";
import { failureOf, isUnknownOutcome, isUnsent } from "./call";
import { credentialsEpochOf, endedSessionOf } from "./connection";
import type { EditedRow, EditsWorld, Fate } from "./editsState";
import { shownTo, ticketOf, type Ticket } from "./issuer";
import { liveOverlaysOf, type LiveStore } from "./live/liveStore";
import type { QuickdrawError } from "../protocol/errors";

function fateOf(error: QuickdrawError): Fate {
  if (isUnsent(error)) {
    return "unsent";
  }
  return isUnknownOutcome(error) ? "unknown" : "refused";
}

/** The world of changes to the rows of `service`, which `send` saves. Without a `service`, nothing shows of a change. */
export function worldOf(
  store: LiveStore,
  service: string | undefined,
  send: (input: EditedRow) => Promise<unknown>,
): EditsWorld {
  const { connection } = store;
  const overlays = liveOverlaysOf(store).open(bringOverlays);
  let last: Ticket | undefined;
  return {
    async send(input) {
      try {
        return await send(input);
      } catch (error) {
        throw failureOf(error);
      }
    },
    show(id, fields) {
      const made = { collection: undefined, removed: false, fields };
      const layers = service === undefined ? [] : [overlays.add(service, id, made)];
      return () => {
        overlays.discard({ layers, additions: [] });
      };
    },
    line() {
      const { status, hello } = connection.getState();
      return status === "connected" && hello !== null ? hello : undefined;
    },
    isResting: () => connection.backoffRemaining("mutation") > 0,
    sign() {
      // One for all that is typed before a hello, since each of them listens for it
      const isStill = last?.waiting() === true && last.epoch === credentialsEpochOf(connection);
      last = isStill ? last : ticketOf(connection);
      return last;
    },
    isTheirs(signed) {
      const ticket = signed as Ticket;
      const { hello } = connection.getState();
      const epoch = credentialsEpochOf(connection);
      if (hello !== null) {
        return shownTo(ticket, hello, epoch);
      }
      // New credentials may well be the same user's: their hello says. A session that the server ended is over
      return ticket.epoch === epoch || endedSessionOf(connection) === undefined;
    },
    fateOf,
    listen: connection.subscribe,
  };
}
