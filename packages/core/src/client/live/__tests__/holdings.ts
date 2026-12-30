// What a script holds, each kind once, for the tests that all of them have to
// pass: how it is held, what asks the server for it, an answer, and what it
// shows then and before.

import { z } from "zod";
import { defineContract } from "../../../contract/defineContract";
import { query } from "../../../contract/methods";
import { holdCollection } from "../holdCollection";
import { holdEntities } from "../holdEntities";
import { holdEntity } from "../holdEntity";
import { holdQuery } from "../holdQuery";
import { holdStream } from "../holdStream";
import type { LiveStore } from "../liveStore";

const chat = defineContract("chatService", {
  entity: z.object({ id: z.string(), chatId: z.string() }),
  methods: { count: query({ input: z.object({ of: z.string() }), output: z.number() }) },
  collections: { byChat: { scope: "chatId", item: "entity", order: [["id", "asc"]] } },
  streams: { logs: { item: z.string(), access: "authenticated" } },
});

const nothing = (): void => undefined;
const mine = { id: "m1", chatId: "c1" };

/** What `refresh()` asks for again. */
export const REFRESHED = [
  {
    name: "a row",
    hold: (live: LiveStore) => holdEntity(live, { contract: chat, id: "m1" }, nothing),
    event: "qd:sub",
    answer: { ok: true, r: [{ ok: true, rev: 1, d: mine }] },
    shown: { data: mine },
    nothing: { data: undefined, isLoading: true },
  },
  {
    name: "several rows",
    hold: (live: LiveStore) => holdEntities(live, { contract: chat, ids: ["m1"] }, nothing),
    event: "qd:sub",
    answer: { ok: true, r: [{ ok: true, rev: 1, d: mine }] },
    shown: { data: [mine] },
    nothing: { data: [undefined], isLoading: true },
  },
  {
    name: "a scope",
    hold: (live: LiveStore) =>
      holdCollection(live, { contract: chat, collection: "byChat", scope: "c1" }, nothing),
    event: "qd:col:sub",
    answer: { ok: true, rev: 1, items: [mine], total: 1, cursor: null, limit: 100 },
    shown: { items: [mine] },
    nothing: { items: [], isLoading: true },
  },
  {
    name: "a query",
    hold: (live: LiveStore) =>
      holdQuery(live, { contract: chat, method: "count", input: { of: "c1" } }, nothing),
    event: "qd:call",
    answer: { ok: true, d: 1 },
    shown: { data: 1 },
    nothing: { data: undefined, isLoading: true },
  },
] as const;

/** Everything that is held. */
export const HELD = [
  ...REFRESHED,
  {
    name: "a feed",
    hold: (live: LiveStore) => holdStream(live, { contract: chat, stream: "logs" }, nothing),
    event: "qd:stream:sub",
    answer: { ok: true, seed: ["for u1"] },
    shown: { items: ["for u1"] },
    nothing: { items: [], isLoading: true },
  },
] as const;
