// The push kit's tests: a real server over a test database, whose push service
// keeps what it would have sent. `tell` is a service of the app's own, which
// sends from a handler, and from its start.
//
// Ada and Bo have a browser each once a test says so (`browserOf`), at an
// address of a real push service that nobody ever asks: a transport of the
// test's own stands in its place.

import { afterAll, afterEach, beforeAll, beforeEach } from "vitest";
import { z } from "zod";
import type { PrismaClient } from "../../../../../test/prisma/setup";
import { defineContract, mutation, push as pushContractHalf } from "../../../../index";
import type { Tracked } from "../../../../prisma";
import { createHarness, type Harness } from "../../../../prisma/__tests__/harness";
import { createTestApp, type TestApp } from "../../../../testing/index";
import { captureLogger, type CapturingLogger } from "../../../__tests__/fixtures";
import { initQuickdraw, push, type Principal, type PushServiceOptions } from "../../../index";
import type { PushMessage, PushNotificationPayload } from "../send";

export interface Types {
  readonly db: Tracked<PrismaClient>;
  readonly principal: Principal;
}

export const qd = initQuickdraw<Types>();

export const pushContract = defineContract("pushService", {
  describe: "The browsers of whoever wants notifications.",
  entity: pushContractHalf.entity,
  methods: { ...pushContractHalf.contract({ admin: true }) },
});

/** Somebody who is signed in, as quickdraw's own sign-in says it. */
export const person = (userId: string, more: Partial<Principal> = {}): Principal => ({
  userId,
  kind: "user",
  ...more,
});

export const tellContract = defineContract("tellService", {
  methods: {
    tell: mutation({ input: z.unknown(), output: z.null() }),
    /** Within a transaction that fails. */
    regret: mutation({ input: z.unknown(), output: z.null() }),
  },
});

/** What a browser's push service was asked to bring. */
export interface Sent {
  readonly endpoint: string;
  readonly keys: { readonly p256dh: string; readonly auth: string };
  readonly payload: PushNotificationPayload;
}

/** An address of Google's push service, for the browser `name`. */
export const addressOf = (name: string): string => `https://fcm.googleapis.com/fcm/send/${name}`;

/** What the browser `name` says of its subscription. */
export const subscriptionOf = (name: string) => ({
  endpoint: addressOf(name),
  keys: { p256dh: `public-${name}`, auth: `auth-${name}` },
});

/** A refusal, as a transport throws it. */
export const refusal = (statusCode: number): Error =>
  Object.assign(new Error(`The push service answered ${statusCode}`), { statusCode });

export interface PushApp {
  readonly app: TestApp<readonly ReturnType<typeof qd.defineService>[]>;
  readonly logger: CapturingLogger;
}

/** Sets up the database for a file, and gives each test what it starts a server with. */
export function pushTests() {
  let harness: Harness;
  const sent: Sent[] = [];
  const ends: (() => Promise<unknown>)[] = [];
  /** What becomes of a push to an address, when it isn't taken. */
  const answers = new Map<string, () => unknown>();

  beforeAll(async () => {
    harness = await createHarness();
  });
  beforeEach(async () => {
    await harness.database.reset();
    for (const id of ["ada", "bo", "cy"]) {
      await harness.prisma.user.create({ data: { id, email: `${id}@example.com` } });
    }
  });
  afterEach(async () => {
    for (const end of ends.splice(0).reverse()) {
      await end();
    }
    sent.length = 0;
    answers.clear();
  });
  afterAll(async () => {
    await harness.close();
  });

  const transport: NonNullable<PushServiceOptions["transport"]> = async (browser, payload) => {
    await answers.get(browser.endpoint)?.();
    sent.push({ ...browser, payload: JSON.parse(payload) as PushNotificationPayload });
  };

  return {
    sent,
    answers,
    transport,
    h: () => harness,
    /** Ends with the test. */
    end: (fn: () => Promise<unknown>) => ends.push(fn),
    /** Stores a browser of somebody, as `subscribePush` does. */
    browserOf: async (userId: string, name: string, endpoint = addressOf(name)) =>
      await harness.prisma.pushSubscription.create({
        data: { userId, ...subscriptionOf(name).keys, endpoint },
      }),
    /** The addresses that are stored, in the order of their names. */
    stored: async () => {
      const rows = await harness.prisma.pushSubscription.findMany({
        orderBy: { endpoint: "asc" },
      });
      return rows.map(({ endpoint }) => endpoint);
    },
    /** A server with the push service and `tellService`, whose start sends `first`. */
    start: async (options: PushServiceOptions = {}, first?: PushMessage) => {
      const logger = captureLogger();
      const tell = qd.defineService(tellContract, {
        writes: ["user"],
        onStart: ({ ctx }) => {
          if (first !== undefined) {
            push.send(ctx, first);
          }
        },
        methods: {
          tell: {
            access: "public",
            handler: ({ input, ctx }) => {
              push.send(ctx, input as PushMessage);
              return null;
            },
          },
          regret: {
            access: "public",
            handler: async ({ input, ctx, db }) => {
              await db.$transaction(async (tx) => {
                await tx.user.update({ where: { id: "ada" }, data: { name: "Ada" } });
                push.send(ctx, input as PushMessage);
                throw new Error("never mind");
              });
              return null;
            },
          },
        },
      });
      const service = qd.defineService(
        pushContract,
        push.service(pushContract, { transport, ...options }),
      );
      const app = await createTestApp({
        // The one that sends as it starts comes first
        services: [tell, service],
        db: harness.db,
        logger,
      });
      ends.push(() => app.close());
      return { app, logger };
    },
  };
}
