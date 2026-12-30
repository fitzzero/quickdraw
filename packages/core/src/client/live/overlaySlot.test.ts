// A live store has the overlays of optimistic mutations from its first mutation on, and nobody may notice when that is
// (RFC 0003 sections 11.4 and 11.5): what was held and seen before counts as if they had always been there.

import { setImmediate as settled } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineContract } from "../../contract/defineContract";
import { mutation } from "../../contract/methods";
import { bringOverlays } from "../bringOverlays";
import { mutationOf } from "../mutationOf";
import { fakeConnection } from "./__tests__/fakeSocket";
import { holdEntity } from "./holdEntity";
import { liveStoreOf } from "./liveStore";
import { createOverlaySlot } from "./overlaySlot";

const row = { id: "m1", v: 1 };

/** An edit of `row`, sent and answered. */
function edited(slot: ReturnType<typeof createOverlaySlot>) {
  const store = slot.open(bringOverlays);
  const layer = store.add("chatService", "m1", {
    collection: undefined,
    removed: false,
    fields: { v: 2 },
  });
  store.finish({ layers: [layer], additions: [] }, { id: "m1", v: 2 });
  return () => store.applyOverlay("chatService", row);
}

describe("the overlays of a live store", () => {
  it("know the revisions that came before the first mutation", () => {
    const slot = createOverlaySlot(() => undefined);
    slot.observe("chatService", "m1", 5);
    const shown = edited(slot);
    slot.observe("chatService", "m1", 5);
    expect(shown()).toEqual({ id: "m1", v: 2 });
    slot.observe("chatService", "m1", 6);
    expect(shown()).toEqual(row);
  });

  it("remember 1,000 rows at most, the ones seen last", () => {
    const slot = createOverlaySlot(() => undefined);
    slot.observe("chatService", "m1", 5);
    for (let n = 0; n < 1000; n += 1) {
      slot.observe("chatService", `other${n}`, 1);
    }
    const shown = edited(slot);
    slot.observe("chatService", "m1", 5);
    expect(shown()).toEqual(row);
  });

  it("forget them for another user", () => {
    const slot = createOverlaySlot(() => undefined);
    slot.observe("chatService", "m1", 5);
    slot.reset();
    const shown = edited(slot);
    slot.observe("chatService", "m1", 1);
    expect(shown()).toEqual(row);
  });

  it("show in what was held before the first mutation, and nothing is called without a change", async () => {
    const chat = defineContract("chatService", {
      entity: z.object({ id: z.string(), v: z.number() }),
      methods: {
        edit: mutation({ input: z.object({ id: z.string(), v: z.number() }), output: "entity" }),
      },
    });
    const fake = fakeConnection();
    const live = liveStoreOf(fake.connection);
    const told: unknown[] = [];
    holdEntity(live, { contract: chat, id: "m1" }, (snapshot) => told.push(snapshot.data));
    await settled();
    fake.answer("qd:sub", 0, { ok: true, r: [{ ok: true, rev: 5, d: row }] });
    await settled();
    const before = told.length;
    const edit = mutationOf(live, { contract: chat, method: "edit" });
    await settled();
    expect(told.length).toBe(before);
    edit.mutate({ id: "m1", v: 2 });
    await settled();
    expect(told.at(-1)).toEqual({ id: "m1", v: 2 });
  });
});
