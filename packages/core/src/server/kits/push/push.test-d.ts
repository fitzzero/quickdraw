// What TypeScript says of a push service: the line that an app writes compiles,
// its methods have the contract's types, and a database without the kit's table,
// or with another one, doesn't compile.

import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";
import type { PrismaClient } from "../../../../test/prisma/generated/client";
import { defineContract, mutation, push as contractHalf, type PushDone } from "../../../index";
import type { Tracked } from "../../../prisma";
import {
  initQuickdraw,
  push,
  type Principal,
  type PushDatabase,
  type PushServiceOptions,
  type PushSubscriptionTable,
  type Service,
} from "../../index";

type Types = { db: Tracked<PrismaClient>; principal: Principal };
const qd = initQuickdraw<Types>();

const withAdmin = defineContract("pushService", {
  entity: contractHalf.entity,
  methods: { ...contractHalf.contract({ admin: true }) },
});
const plain = defineContract("pushService", { methods: { ...contractHalf.contract() } });

/** A client whose table has other columns. */
type With<Table> = Omit<PrismaClient, "pushSubscription"> & { readonly pushSubscription: Table };
type Rows = PrismaClient["pushSubscription"];
type Without<Name extends keyof Rows["fields"]> = Omit<Rows, "fields"> & {
  readonly fields: Omit<Rows["fields"], Name>;
};

describe("push.contract", () => {
  it("has the methods that its options name", () => {
    expectTypeOf<keyof ReturnType<typeof contractHalf.contract>>().toEqualTypeOf<
      "subscribePush" | "unsubscribePush" | "sendTestPush"
    >();
    const none = contractHalf.contract({ test: false, admin: false });
    expectTypeOf<keyof typeof none>().toEqualTypeOf<"subscribePush" | "unsubscribePush">();
    const some = contractHalf.contract({ admin: { expose: ["adminList", "adminDelete"] } });
    expectTypeOf<keyof typeof some>().toEqualTypeOf<
      "subscribePush" | "unsubscribePush" | "sendTestPush" | "adminList" | "adminDelete"
    >();
    expectTypeOf<keyof typeof withAdmin.methods>().toEqualTypeOf<
      | "subscribePush"
      | "unsubscribePush"
      | "sendTestPush"
      | "adminList"
      | "adminGet"
      | "adminDelete"
      | "adminMeta"
      | "adminSubscribers"
      | "adminReemit"
    >();
  });

  it("names the fields of its entity alone", () => {
    contractHalf.contract({ admin: { filter: ["userId", "endpoint"], sort: ["updatedAt"] } });
    // @ts-expect-error -- no such column
    contractHalf.contract({ admin: { filter: ["user"] } });
    // @ts-expect-error -- nobody but a browser makes one
    contractHalf.contract({ admin: { expose: ["adminCreate"] } });
    // @ts-expect-error -- and nobody edits it
    contractHalf.contract({ admin: { editable: ["endpoint"] } });
    const device = z.object({ id: z.string(), userId: z.string(), label: z.string() });
    contractHalf.contract({ admin: { entity: device, sort: ["label"] } });
    // @ts-expect-error -- this one has no createdAt, which the kit sorts by
    contractHalf.contract({ admin: { entity: device } });
  });
});

describe("push.service", () => {
  it("is what qd.defineService takes, in one line", () => {
    expectTypeOf(qd.defineService(withAdmin, push.service(withAdmin))).toEqualTypeOf<
      Service<Types, typeof withAdmin>
    >();
    qd.defineService(plain, push.service(plain));
    qd.defineService(plain, push.service(plain, { transport: () => Promise.resolve() }));
    const options: PushServiceOptions = { icon: null };
    qd.defineService(plain, push.service(plain, options));
  });

  it("is for people, or for whatever an app calls them", () => {
    type Member = { readonly userId: string; readonly kind: "member" | "bot" };
    const ofMembers = initQuickdraw<{ db: Tracked<PrismaClient>; principal: Member }>();
    // @ts-expect-error -- nobody is a "user" here
    ofMembers.defineService(plain, push.service(plain));
    ofMembers.defineService(plain, push.service(plain, { kinds: ["member"] }));
  });

  it("may have more methods", () => {
    const contract = defineContract("pushService", {
      methods: {
        ...contractHalf.contract(),
        quiet: mutation({ input: z.object({ hours: z.number() }), output: z.null() }),
      },
    });
    const kit = push.service(contract);
    qd.defineService(contract, {
      ...kit,
      methods: {
        ...push.handlers(contract),
        quiet: {
          access: "authenticated",
          handler: ({ input }) => {
            expectTypeOf(input).toEqualTypeOf<{ hours: number }>();
            return null;
          },
        },
      },
    });
    // @ts-expect-error -- it has a method that the kit doesn't implement
    qd.defineService(contract, push.service(contract));
    expectTypeOf(kit.methods.subscribePush.handler).returns.resolves.toEqualTypeOf<PushDone>();
    expectTypeOf(kit.methods).not.toHaveProperty("quiet");
  });

  it("takes a contract with the kit's methods", () => {
    const none = defineContract("noteService", { methods: {} });
    // @ts-expect-error -- "push.service: noteService has no methods of push.contract. ..."
    push.service(none);
  });
});

describe("the table", () => {
  it("is what Prisma generates, in a tracked client too", () => {
    expectTypeOf<PrismaClient>().toExtend<PushDatabase>();
    expectTypeOf<PrismaClient>().toExtend<PushDatabase<typeof withAdmin>>();
    expectTypeOf<Tracked<PrismaClient>>().toExtend<PushDatabase<typeof withAdmin>>();
  });

  it("has every column that the kit reads or writes, of its type", () => {
    expectTypeOf<Rows>().toExtend<PushSubscriptionTable<typeof withAdmin.entity>>();
    expectTypeOf<Without<"auth">>().not.toExtend<PushSubscriptionTable>();
    expectTypeOf<Without<"id">>().not.toExtend<PushSubscriptionTable>();
    // An admin screen shows when a browser came
    expectTypeOf<Without<"createdAt">>().toExtend<PushSubscriptionTable>();
    expectTypeOf<Without<"createdAt">>().not.toExtend<
      PushSubscriptionTable<typeof withAdmin.entity>
    >();
    expectTypeOf<PrismaClient["session"]>().not.toExtend<PushSubscriptionTable>();
  });

  it("keeps an app from compiling that lacks something of it", () => {
    const lacking = initQuickdraw<{ db: With<Without<"p256dh">> }>();
    // @ts-expect-error -- no keys to send with
    lacking.defineService(plain, push.service(plain));
    const without = initQuickdraw<{ db: Omit<PrismaClient, "pushSubscription"> }>();
    // @ts-expect-error -- no table at all
    without.defineService(plain, push.service(plain));
    const timeless = initQuickdraw<{ db: With<Without<"updatedAt">> }>();
    timeless.defineService(plain, push.service(plain));
    // @ts-expect-error -- its admin screen has nothing to show there
    timeless.defineService(withAdmin, push.service(withAdmin));
  });

  it("may have another name", () => {
    const renamed = initQuickdraw<{ db: { readonly browser: Rows } }>();
    renamed.defineService(plain, push.service(plain, { model: "browser" }));
    // @ts-expect-error -- that isn't its name there
    renamed.defineService(plain, push.service(plain));
  });
});

describe("push.send", () => {
  it("takes whatever belongs to a server, and gives nothing back", () => {
    const message = { to: ["ada"], title: "Hi" };
    qd.defineService(plain, {
      ...push.service(plain),
      onStart: ({ ctx }) => {
        expectTypeOf(push.send(ctx, message)).toEqualTypeOf<void>();
      },
    });
    const server = qd.createServer({ services: [], db: {} as Tracked<PrismaClient> });
    expectTypeOf(push.send(server, message)).toEqualTypeOf<void>();
    expectTypeOf(push.deliver(server.dispatcher, message)).toEqualTypeOf<Promise<number>>();
    expectTypeOf(push.deliver(qd, { ...message, body: "There", icon: null })).toEqualTypeOf<
      Promise<number>
    >();
    // @ts-expect-error -- a notification has a title
    push.send(qd, { to: "ada", body: "There" });
    // @ts-expect-error -- and somebody it's for
    push.send(qd, { title: "Hi" });
  });
});
