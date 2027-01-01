// What `pushOf` and `usePush` take: a contract with the push kit's methods, whatever else it has, or the typed client's
// service of one. Nobody leaves the key out without a word.

import { describe, expectTypeOf, test } from "vitest";
import { defineContract, push } from "../index";
import type { QuickdrawConnection } from "./connection";
import { createQuickdrawClient } from "./createClient";
import { pushOf, type LivePush, type PushSnapshot } from "./pushOf";
import { usePush } from "./usePush";

const whole = defineContract("pushService", {
  entity: push.entity,
  methods: { ...push.contract({ admin: true }) },
});
const withoutTest = defineContract("pushService", {
  methods: { ...push.contract({ test: false }) },
});
const other = defineContract("otherService", { methods: {} });

declare const connection: QuickdrawConnection;
declare const qd: ReturnType<
  typeof createQuickdrawClient<{
    whole: typeof whole;
    withoutTest: typeof withoutTest;
    other: typeof other;
  }>
>;

describe("pushOf", () => {
  test("takes a contract of the kit", () => {
    expectTypeOf(pushOf(connection, { contract: whole, key: "B" })).toEqualTypeOf<LivePush>();
    pushOf(connection, { contract: withoutTest, key: undefined, apiUrl: "/", workerUrl: "/w.js" });
    // @ts-expect-error -- it has none of the kit's methods
    pushOf(connection, { contract: other, key: "B" });
    // @ts-expect-error -- an app that was built without the key says so
    pushOf(connection, { contract: whole });
  });
});

describe("usePush", () => {
  test("takes the typed client's service of one", () => {
    expectTypeOf(usePush(qd.whole, { key: "B" })).toEqualTypeOf<PushSnapshot>();
    usePush(qd.withoutTest, { key: undefined, onTest: (sent) => sent.toFixed() });
    // @ts-expect-error -- it has none of the kit's methods
    usePush(qd.other, { key: "B" });
    // @ts-expect-error -- an app that was built without the key says so
    usePush(qd.whole, {});
  });
});
