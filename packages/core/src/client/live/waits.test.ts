// `refresh()` of a held row (RFC 0003 section 11.5) resolves with the answer
// to a request sent after it, over a socket the test drives: one that was on
// its way already may have read the row before what the script wants to see.
// A query's is in `queries.test.ts`, and both against a real server in
// `test/client-core/query.test.ts`.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineContract } from "../../contract/defineContract";
import { fakeConnection } from "./__tests__/fakeSocket";
import { holdEntity } from "./holdEntity";
import { liveStoreOf } from "./liveStore";

const chat = defineContract("chatService", {
  entity: z.object({ id: z.string(), title: z.string() }),
  methods: {},
});

const answerOf = (rev: number, title: string) => ({
  ok: true,
  r: [{ ok: true, rev, d: { id: "c1", title } }],
});

/** Lets the promises settle that wait for nothing else. */
const settle = async (): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
};

describe("a row's refresh()", () => {
  it("resolves with the answer to its own request, not with one that was on its way", async () => {
    const fake = fakeConnection();
    const row = holdEntity(
      liveStoreOf(fake.connection),
      { contract: chat, id: "c1" },
      () => undefined,
    );
    await settle();
    let refreshed = 0;
    const count = (): void => {
      refreshed += 1;
    };
    void row.refresh().then(count);
    await settle();
    expect(fake.sent("qd:sub")).toHaveLength(2);
    fake.answer("qd:sub", 0, answerOf(1, "Before"));
    await settle();
    expect([row.current().data?.title, refreshed]).toEqual(["Before", 0]);
    void row.refresh().then(count);
    await settle();
    fake.answer("qd:sub", 1, answerOf(2, "After"));
    await settle();
    expect([row.current().data?.title, refreshed]).toEqual(["After", 1]);
    // The connection closes before the last one is answered: nothing is on its way any more.
    fake.close();
    await settle();
    expect([row.current().data?.title, refreshed]).toEqual(["After", 2]);
  });
});
