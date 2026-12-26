// What a node keeps while users' grants change on it, besides the order of
// their reads (`grantReads.ts`); `grants.ts` applies the grants.
//
// - Handshakes: a socket is in no room until it connected, so grants applied
//   to its user meanwhile miss it, and the ones its handshake loaded may be
//   older. Each handshake notes whether that can have happened to its own
//   user, whom it knows once `authenticate` answered. A reload on this node
//   and another node's message count, each as it begins, and nothing else: a
//   handshake that begins later loads what was stored by then (grants that
//   `authenticate` brings itself, from a token say, are as old as it has
//   them), so a socket's second read counts for no other one. Another user's
//   grants never count, so a socket keeps what `authenticate` gave it.
// - Passes over a user's subscriptions (`LiveData.regranted`): of two that
//   overlap, the one that ends first may be the older, and the other is then
//   dropped (`../emit/revocation.ts`). So one that began beside another is
//   followed by one more, once none runs, with the grants held then.

import type { Logger } from "../../contract/logger";
import type { ResolvePrincipal, ServerAuth } from "./auth";
import { createGrantReads, type GrantReads } from "./grantReads";
import type { LiveData } from "./pushes";
import type { QuickdrawIo } from "./types";

/** One socket's handshake under way: the users `applied` named since it began, its own alone once known. */
interface Handshake {
  userId: string | undefined;
  readonly applied: Set<string>;
  end(): void;
}

/** The handshakes under way on one node. */
export interface Handshakes {
  /** Notes that a reload of `userId`'s grants begins on this node, or that another node's message about one arrived. */
  applied(userId: string): void;
  /** `resolve`, which authenticates a handshake, with each handshake followed from before it. */
  following(resolve: ResolvePrincipal): ResolvePrincipal;
  /** Ends the handshake of `socket`: true when `applied` named its user since it began. */
  connected(socket: object): boolean;
}

/** Creates the record of one node's handshakes. One that never connects is forgotten with its connection. */
export function createHandshakes(): Handshakes {
  const underWay = new Map<object, Handshake>();
  return Object.freeze({
    applied(userId: string): void {
      for (const handshake of underWay.values()) {
        if (handshake.userId === undefined || handshake.userId === userId) {
          handshake.applied.add(userId);
        }
      }
    },
    following(resolve: ResolvePrincipal): ResolvePrincipal {
      return async (request) => {
        if (request.transport !== "socket") {
          return await resolve(request);
        }
        const { socket } = request;
        // A connection that ended while it was set up is forgotten.
        if (socket.conn.readyState === "closed") {
          return await resolve(request);
        }
        const end = (): void => {
          underWay.delete(socket);
          socket.conn.off("close", end);
        };
        const handshake: Handshake = { userId: undefined, applied: new Set(), end };
        underWay.set(socket, handshake);
        socket.conn.once("close", end);
        try {
          const principal = await resolve(request);
          if (principal === null) {
            end();
            return principal;
          }
          handshake.userId = principal.userId;
          for (const userId of handshake.applied) {
            if (userId !== principal.userId) {
              handshake.applied.delete(userId);
            }
          }
          return principal;
        } catch (error) {
          end();
          throw error;
        }
      };
    },
    connected(socket: object): boolean {
      const handshake = underWay.get(socket);
      handshake?.end();
      return handshake !== undefined && handshake.applied.size > 0;
    },
  });
}

/** One user's passes: those that run, and the one that follows them. */
interface UserPasses {
  readonly running: Set<Promise<void>>;
  next: Promise<void> | undefined;
}

/** The passes over users' subscriptions on one node. */
export interface Passes {
  /** Starts a pass now, so what the user lost ends at once; resolves once their subscriptions follow the newest grants. */
  now(userId: string): Promise<void>;
  /** Makes one pass once none of the user's runs: every caller meanwhile shares it. */
  after(userId: string): Promise<void>;
}

/** Orders the passes `run` makes. */
export function createPasses(run: (userId: string) => Promise<void>): Passes {
  const users = new Map<string, UserPasses>();
  const start = (userId: string): Promise<void> => {
    const passes = users.get(userId) ?? { running: new Set(), next: undefined };
    users.set(userId, passes);
    const pass = run(userId);
    const end = (): void => {
      passes.running.delete(pass);
      if (passes.running.size === 0 && passes.next === undefined) {
        users.delete(userId);
      }
    };
    passes.running.add(pass);
    pass.then(end, end);
    return pass;
  };
  const once = async (userId: string, passes: UserPasses): Promise<void> => {
    while (passes.running.size > 0) {
      await Promise.allSettled(passes.running);
    }
    passes.next = undefined;
    await start(userId);
  };
  const after = (userId: string): Promise<void> => {
    const passes = users.get(userId);
    if (passes === undefined) {
      return start(userId);
    }
    passes.next ??= once(userId, passes);
    return passes.next;
  };
  return Object.freeze({
    async now(userId: string): Promise<void> {
      const beside = users.has(userId);
      const pass = start(userId);
      await (beside ? Promise.all([pass, after(userId)]) : pass);
    },
    after,
  });
}

/** What applying users' grants on one node works with. */
export interface NodeGrants {
  readonly io: QuickdrawIo;
  readonly load: ServerAuth["loadServiceAccess"];
  readonly logger: Logger;
  readonly reads: GrantReads;
  readonly handshakes: Handshakes;
  readonly passes: Passes;
}

/** The state of one server's grants, which its `refreshGrants`, `listenForGrants` and `followHandshakes` share. */
export function nodeGrants(
  settings: Pick<NodeGrants, "io" | "load" | "logger"> & { readonly live: LiveData | undefined },
): NodeGrants {
  const { io, load, logger, live } = settings;
  return Object.freeze({
    io,
    load,
    logger,
    reads: createGrantReads(),
    handshakes: createHandshakes(),
    passes: createPasses((userId) => live?.regranted(userId) ?? Promise.resolve()),
  });
}
