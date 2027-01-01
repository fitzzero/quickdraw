// The push kit on `./server`: notifications for whoever doesn't have the app
// open (Web Push). `service.ts` is the service that keeps people's browsers,
// `send.ts` what tells them something, and `routes.ts` what their service
// workers ask for. The contract half is in `../../../contract/kits/push.ts`, and
// a page's half in `../../../client/pushOf.ts`.

import { push as contractHalf } from "../../../contract/kits/push";
import { pushRoutes } from "./routes";
import { deliver, send } from "./send";
import { pushMethods, pushService } from "./service";
import { pushWorkerScript } from "./worker";

/**
 * The push kit. `push.service(contract)` is a whole service for
 * `qd.defineService`: it keeps the browsers of people who want notifications.
 * `push.send(ctx, { to, title, body, url, tag })` tells them something, and
 * whoever has the app open gets none; `push.deliver` also says how many browsers
 * took it. `push.routes` are the service worker's addresses, which `defineApp`
 * mounts itself. `push.contract` and `push.entity` are here too, for server
 * code; a shared package imports them from the root export.
 *
 * @example
 * export const pushService = qd.defineService(pushContract, push.service(pushContract));
 *
 * // in the handler that posts a message, once it's stored
 * push.send(ctx, { to: memberIds, title: chat.title, body: message.text, url: `/chats/${chat.id}` });
 */
export const push = Object.freeze({
  ...contractHalf,
  service: pushService,
  handlers: pushMethods,
  send,
  deliver,
  routes: pushRoutes,
  workerScript: pushWorkerScript,
});
