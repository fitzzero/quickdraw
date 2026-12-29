// The socket listeners of collection subscriptions (RFC 0003 sections 7.3,
// 7.4 and 8.2): `qd:col:sub`, answered with a page (`{ ok: true, rev, items,
// total, cursor, limit, clamped?, index? | indexTruncated? }`), with the
// deltas since `since` (`{ ok: true, resumed: true, rev, deltas }`), or
// `{ ok: false, e }`; `qd:col:items`, answered `{ ok: true, rev, items }` or
// `{ ok: false, e }`; and `qd:col:unsub`, optionally acknowledged. One
// listener per event on every v5 socket, routed by the frame, never one per
// service or scope. None of them counts against the socket rate limiter
// (`transports/middleware.ts`), like `qd:sub`.
//
// A request fails with `VALIDATION` for a malformed frame, `NOT_FOUND` for an
// unknown service or collection, `UNAUTHENTICATED` for an anonymous socket,
// `FORBIDDEN` for a principal of a kind the service does not admit
// (`../access/kinds.ts`), for a scope the principal may not subscribe to (4.1
// answered an unknown collection and a denied scope alike) or, for
// `qd:col:items`, one the socket has not subscribed to, which a refused kind
// never has; `CONFLICT` for a `qd:col:sub` of a new scope on a socket that
// holds `MAX_SCOPES_PER_SOCKET` (`subscribe.ts`); and `INTERNAL`, logged,
// for a lookup or read that failed. No listener throws (`emit/answer.ts`).
// When the dispatcher has `onCollectionReadStart`, `onCollectionRead` or
// `tracing`, `qd:col:sub` and `qd:col:items` are measured and handed to them
// (`reads.ts`); without any, nothing is measured.

import { CLIENT_EVENTS } from "../../contract/names";
import { checkKind } from "../access/kinds";
import { answerEvent, answerNow, onDisconnect, takeAsk, type Ask } from "../emit/answer";
import type { CollectionReadRecorder } from "../pipeline/metrics";
import type { QuickdrawServerSocket, SocketContext } from "../transports/types";
import type { CollectionHub } from "./bind";
import { answerCollectionRead } from "./reads";
import {
  loadItems,
  readItemsRequest,
  readSubscribe,
  servedCollection,
  unsubscribeScope,
} from "./requests";
import { roomOf } from "./scopes";
import { subscribeScope } from "./subscribe";

/**
 * The socket extension (`transports/socketio.ts`) that serves `qd:col:sub`,
 * `qd:col:items` and `qd:col:unsub` for one dispatcher's collections,
 * handing `qd:col:sub` and `qd:col:items` to `recorder` when given.
 */
export function collectionSubscriptions(
  hub: CollectionHub,
  recorder?: CollectionReadRecorder,
): (socket: QuickdrawServerSocket, context: SocketContext) => void {
  return (socket, context) => {
    const answer = (event: string, read: "sub" | "items", take: (frame: unknown) => Ask): void => {
      if (recorder === undefined) {
        answerEvent(socket, context, event, take);
      } else {
        answerCollectionRead(hub, recorder, socket, context, event, read, take);
      }
    };
    const { scopes } = hub.collections;
    answer(CLIENT_EVENTS.collectionSub, "sub", (frame) =>
      takeAsk(
        () => readSubscribe(frame),
        {
          begin: (request) => scopes.begin(socket, roomOf(request)),
          end: (request) => {
            scopes.end(socket, roomOf(request));
          },
        },
        async (request, unsubscribes) => {
          const { collection } = servedCollection(hub, socket, request);
          checkKind(collection.service.kinds, socket.data.principal, collection.service.name);
          return await subscribeScope(hub, socket, collection, { ...request, unsubscribes });
        },
      ),
    );
    answer(CLIENT_EVENTS.collectionItems, "items", (frame) => ({
      work: async () => await loadItems(hub, socket, readItemsRequest(frame)),
      end: () => undefined,
    }));
    socket.on(CLIENT_EVENTS.collectionUnsub, (frame: unknown, ack: unknown) => {
      answerNow(socket, context, CLIENT_EVENTS.collectionUnsub, ack, () =>
        unsubscribeScope(hub, socket, frame),
      );
    });
    onDisconnect(socket, context, () => {
      hub.collections.scopes.drop(socket);
    });
  };
}
