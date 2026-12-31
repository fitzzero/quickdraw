// The world of what somebody changes (`editsRules.ts`; RFC 0003 section 11.4) in a script's live store: its connection, and what
// shows all over the page of a change that isn't on its way yet.
//
// - There's a line once the server has said hello on it, and not when the socket connects. Until then nobody knows whom a new
//   connection acts for: after `setAuth`, a call made in between would go out as the next user.
// - A change is whose page it is (`lastUserOf`): the user's whom a hello has named last. It stays so once the server has ended
//   their session, and through hellos that name nobody, as when somebody comes back to the page before they have signed in
//   again. They go on typing, and see it all. But nothing goes before a hello names them: there's no line until then.
// - Made before any hello, it's the next one's under the same credentials, as a call is (`issuer.ts`).
// - Another user's hello leaves nothing of the others.
// - New credentials may be the same user's, a newer token, or somebody else's. Until their hello says so, or for as long as the
//   connection is closed, nobody sees what was changed before, nothing of it goes, and nothing of it is thrown away. If they
//   name nobody, somebody has signed out, and nothing is left.
//
// React-free, and TanStack-free.

import { bringOverlays } from "./bringOverlays";
import { failureOf, isUnknownOutcome, isUnsent } from "./call";
import { userOf } from "./cacheSession";
import { credentialsEpochOf, lastUserOf } from "./connection";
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

/** Whose a change is: the user's whose page it was made on, or, made before any hello, whoever its ticket says. */
type Signed = { readonly ticket: Ticket } | { readonly user: string | null };

/** The world of changes to the rows of `service`, which `send` saves. Without a `service`, nothing shows of a change. */
export function worldOf(
  store: LiveStore,
  service: string | undefined,
  send: (input: EditedRow) => Promise<unknown>,
): EditsWorld {
  const { connection } = store;
  const overlays = liveOverlaysOf(store).open(bringOverlays);
  const isSignedOut = (): boolean =>
    typeof lastUserOf(connection) === "string" && userOf(connection.getState().hello) === null;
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
      return status === "connected" && hello !== null && !isSignedOut() ? hello : undefined;
    },
    isSignedOut,
    isResting: () => connection.backoffRemaining("mutation") > 0,
    sign(): Signed {
      const user = lastUserOf(connection);
      return user === undefined ? { ticket: ticketOf(connection) } : { user };
    },
    isTheirs(signed) {
      const by = signed as Signed;
      let user: string | null | undefined;
      if ("ticket" in by) {
        const { hello } = connection.getState();
        if (hello !== null) {
          // The ticket would hear of it a moment after whoever listens to the connection, and by then a change would have gone
          by.ticket.hear(hello);
        }
        user = by.ticket.user();
        if (user === undefined) {
          return shownTo(by.ticket, hello, credentialsEpochOf(connection));
        }
      } else {
        ({ user } = by);
      }
      const here = lastUserOf(connection);
      return here === undefined ? undefined : here === user;
    },
    fateOf,
    listen: connection.subscribe,
  };
}
