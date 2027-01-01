// What a push service does as its server starts, once in each: it holds the
// app's Prisma schema against what it needs, takes the server's keys, and lets
// the server send. Any of these that fails keeps the server from starting, and
// says why. Nothing of it runs as the service is defined: an app's database
// client can't be looked at before its settings are read.

import type { AnyContract } from "../../../contract/defineContract";
import type { RunContext, ServiceStop } from "../../context";
import { settingsOf } from "../../dispatcher";
import type { GivenOptions } from "./checks";
import { newcomersOf } from "./newcomers";
import { CATEGORY, openOutbox, PUSH_BODY_MAX_CHARS } from "./send";
import { pushTableOf, pushTableProblems } from "./tables";
import { createWebPushTransport } from "./transport";

/** The `onStart` of the push service of `contract`, with these options. */
export function pushStart(
  contract: AnyContract,
  options: GivenOptions,
): (start: { readonly db: unknown; readonly ctx: RunContext }) => Promise<ServiceStop> {
  return async ({ db, ctx }) => {
    const settings = settingsOf(ctx);
    if (settings === undefined) {
      throw new TypeError("push.service: only a server calls its onStart, with a ctx of its own");
    }
    const lacks = pushTableProblems(db, options.model, contract);
    if (lacks.length > 0) {
      throw new Error(lacks.join("; "));
    }
    const log = settings.logger.child({ service: contract.name });
    const newcomers = newcomersOf(ctx);
    // A transport of the app's own goes out as it's asked to: in a test nobody wants to wait
    const webPush = options.transport === undefined ? await createWebPushTransport() : undefined;
    const transport = options.transport ?? (webPush && newcomers?.patient(webPush));
    if (transport === undefined) {
      log.info(
        "Nobody gets notifications: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT aren't set",
        { category: CATEGORY },
      );
    }
    const end = openOutbox(settings, {
      table: pushTableOf(db, options.model),
      transport,
      log,
      options: {
        evenWhenOpen: options.evenWhenOpen ?? false,
        isUserOnline: options.isUserOnline ?? settings.live.realtime.presence.isOnline,
        icon: options.icon,
        badge: options.badge,
        maxBodyLength: options.maxBodyLength ?? PUSH_BODY_MAX_CHARS,
        hosts: options.hosts ?? [],
      },
    });
    return async () => {
      newcomers?.end();
      await end();
    };
  };
}
