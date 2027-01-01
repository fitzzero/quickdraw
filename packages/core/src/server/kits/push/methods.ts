// The handlers of the push kit's own methods. Each is about the caller's own
// browsers and names no row by its id, so every one of them is open to whoever
// is signed in.

import type { PushDefOf, PushMethodName } from "../../../contract/kits/push";
import { isPushServiceUrl } from "../../../contract/kits/pushHosts";
import type { PushDone } from "../../../contract/kits/pushSchemas";
import type { InferOutput } from "../../../contract/standardSchema";
import { QuickdrawError } from "../../../protocol/errors";
import { newcomersOf } from "./newcomers";
import { CATEGORY, deliver, hostOf, MAX_SUBSCRIPTIONS_PER_USER } from "./send";
import { pushTableOf, type PushTable } from "./tables";
import type { PushHandlerArgs, TestNotification } from "./types";

/** What the handlers need of a service's options. */
export interface MethodSettings {
  readonly model: string;
  readonly hosts: readonly string[];
  readonly testNotification: TestNotification | undefined;
}

/** A handler for each method of the kit, of the types that `push.contract` gives it. */
export type PushHandlers = {
  readonly [M in PushMethodName]: (
    args: PushHandlerArgs<InferOutput<PushDefOf<M>["input"]>>,
  ) => Promise<InferOutput<PushDefOf<M>["output"]>>;
};

const DONE: PushDone = Object.freeze({ success: true });

/** A page shows it to whoever pressed the switch (`whyOf`). */
const NO_PUSH_SERVICE = "This server doesn't know your browser's push service.";

const TEST: TestNotification & { readonly title: string } = Object.freeze({
  title: "Test notification",
  body: "Notifications work on this device.",
  tag: "test-push",
});

/** Forgets the oldest browsers of somebody who has too many, beside the one at `endpoint`. */
async function keepToLimit(table: PushTable, userId: string, endpoint: string): Promise<void> {
  const older = await table.findMany({
    where: { userId, endpoint: { not: endpoint } },
    select: { id: true },
    // An id that Prisma makes begins with the time, and the kit knows of no other column with one
    orderBy: { id: "desc" },
    skip: MAX_SUBSCRIPTIONS_PER_USER - 1,
    take: MAX_SUBSCRIPTIONS_PER_USER,
  });
  if (older.length > 0) {
    await table.deleteMany({ where: { id: { in: older.map(({ id }) => id) } } });
  }
}

/** The handlers of a service with these settings. */
export function pushHandlers({ model, hosts, testNotification }: MethodSettings): PushHandlers {
  return {
    async subscribePush({ input, ctx, db }) {
      const { endpoint, keys } = input;
      const { userId } = ctx.principal;
      if (!isPushServiceUrl(endpoint, hosts)) {
        // Asked here and not in the schema, so the log names the host: a browser whose push service
        // is missing from the list shows up there
        ctx.log.warn("A browser can't have notifications: its push service isn't a known one", {
          category: CATEGORY,
          host: hostOf(endpoint),
        });
        throw new QuickdrawError("VALIDATION", NO_PUSH_SERVICE, {
          issues: [{ path: ["endpoint"], message: NO_PUSH_SERVICE }],
        });
      }
      const table = pushTableOf(db, model);
      // A page with the switch names its browser at each visit. Only an address that is new here, or
      // was somebody else's, may be one that its push service has just given out
      const [known] = await table.findMany({
        where: { endpoint },
        select: { userId: true },
        take: 1,
      });
      const row = { userId, p256dh: keys.p256dh, auth: keys.auth };
      // The address is the browser. One that asks again keeps its row, and one where somebody else
      // is signed in now is theirs from here on
      await table.upsert({
        where: { endpoint },
        create: { ...row, endpoint },
        update: row,
        select: { id: true },
      });
      if (known?.userId !== userId) {
        newcomersOf(ctx)?.add(endpoint);
      }
      await keepToLimit(table, userId, endpoint);
      return DONE;
    },
    async unsubscribePush({ input, ctx, db }) {
      const { userId } = ctx.principal;
      await pushTableOf(db, model).deleteMany({ where: { endpoint: input.endpoint, userId } });
      return DONE;
    },
    async sendTestPush({ ctx }) {
      const message = { ...TEST, ...testNotification, to: ctx.principal.userId };
      // Whoever asks has the app open
      return { sent: await deliver(ctx, { ...message, evenWhenOpen: true }) };
    },
  };
}
