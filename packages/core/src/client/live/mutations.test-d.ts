// Type tests for a client's calls without React (RFC 0003 sections 11.2 and
// 11.4): `callMethod` and `mutationOf` take their types from the contract, as
// the typed client's members do, so a misspelled method, a wrong or missing
// input, a query where a mutation belongs, and an item or an output that the
// contract does not have are compile errors. `bun run typecheck` checks this
// file, and vitest's typecheck mode reports each block as a test; nothing
// here runs.

import { describe, expectTypeOf, test } from "vitest";
import { z } from "zod";
import { defineContract, listOf, mutation, query, type EntityOf } from "../../index";
import type { QuickdrawError } from "../../protocol/errors";
import {
  callMethod,
  holdCollection,
  mutationOf,
  type LiveMutation,
  type LiveStore,
  type MethodRequest,
  type MutationName,
  type OptimisticCache,
  type OptimisticCacheOf,
  type OptimisticUpdate,
  type QuickdrawConnection,
  type RefusedItem,
} from "../core";

declare const live: LiveStore;
declare const connection: QuickdrawConnection;

const message = z.object({
  id: z.string(),
  chatId: z.string(),
  content: z.string(),
  createdAt: z.string(),
  seenBy: z.array(z.string()),
});

const chat = defineContract("chatService", {
  entity: message,
  projections: { line: message.pick({ id: true, chatId: true, content: true, createdAt: true }) },
  methods: {
    list: query({
      input: z.object({
        chatId: z.string(),
        sort: z
          .object({ field: z.enum(["createdAt"]), direction: z.enum(["asc", "desc"]) })
          .optional(),
      }),
      output: listOf("line"),
    }),
    unread: query({ input: z.undefined(), output: z.number() }),
    post: mutation({
      input: z.object({ id: z.string().optional(), chatId: z.string(), content: z.string() }),
      output: "entity",
    }),
    edit: mutation({ input: z.object({ id: z.string(), content: z.string() }), output: "entity" }),
    markRead: mutation({ input: z.undefined(), output: z.null() }),
  },
  collections: {
    byChat: {
      scope: "chatId",
      item: "line",
      order: [
        ["createdAt", "asc"],
        ["id", "asc"],
      ],
    },
  },
});

type Chat = typeof chat;
type Message = EntityOf<Chat>;

describe("callMethod", () => {
  test("takes a method's input, and resolves with its output", () => {
    const listed = callMethod(connection, {
      contract: chat,
      method: "list",
      input: { chatId: "c1", sort: { field: "createdAt", direction: "desc" } },
      signal: AbortSignal.timeout(100),
      timeoutMs: 100,
    });
    expectTypeOf(listed).toEqualTypeOf<
      Promise<{ id: string; chatId: string; content: string; createdAt: string }[]>
    >();
    const posted = callMethod(connection, {
      contract: chat,
      method: "post",
      input: { chatId: "c1", content: "x" },
    });
    expectTypeOf(posted).toEqualTypeOf<Promise<Message>>();
    // An input the method accepts `undefined` for may be left out.
    expectTypeOf(callMethod(connection, { contract: chat, method: "unread" })).toEqualTypeOf<
      Promise<number>
    >();
    expectTypeOf<MethodRequest<Chat, "edit">["input"]>().toEqualTypeOf<{
      id: string;
      content: string;
    }>();
  });

  test("refuses what the contract does not have", () => {
    // @ts-expect-error a misspelled method
    void callMethod(connection, { contract: chat, method: "lsit", input: { chatId: "c1" } });
    // @ts-expect-error a missing input
    void callMethod(connection, { contract: chat, method: "post" });
    void callMethod(connection, {
      contract: chat,
      method: "post",
      // @ts-expect-error a misspelled field, and so a missing one
      input: { chatID: "c1", content: "x" },
    });
    void callMethod(connection, {
      contract: chat,
      method: "edit",
      // @ts-expect-error a field the input does not have
      input: { id: "m1", content: "x", at: 1 },
    });
    void callMethod(connection, {
      contract: chat,
      method: "edit",
      // @ts-expect-error a value of another type
      input: { id: 1, content: "x" },
    });
    void callMethod(connection, {
      contract: chat,
      method: "list",
      // @ts-expect-error not a field to sort by
      input: { chatId: "c1", sort: { field: "created", direction: "desc" } },
    });
    void callMethod(connection, {
      contract: chat,
      method: "markRead",
      // @ts-expect-error a mutation is not cancelled
      signal: AbortSignal.abort(),
    });
    const unread = callMethod(connection, { contract: chat, method: "unread" });
    // @ts-expect-error not what the method answers
    const wrong: Promise<{ banana: number }> = unread;
    void wrong;
  });
});

describe("mutationOf", () => {
  test("takes the mutation's input, and mutateAsync resolves with its output", () => {
    const post = mutationOf(live, { contract: chat, method: "post" });
    expectTypeOf(post).toEqualTypeOf<LiveMutation<Chat, "post">>();
    expectTypeOf(post.mutate).returns.toEqualTypeOf<void>();
    expectTypeOf(post.mutate)
      .parameter(0)
      .toEqualTypeOf<{ id?: string | undefined; chatId: string; content: string }>();
    expectTypeOf(post.mutateAsync({ chatId: "c1", content: "x" })).toEqualTypeOf<
      Promise<Message>
    >();
    // An input the method accepts `undefined` for may be left out.
    const markRead = mutationOf(live, { contract: chat, method: "markRead", optimistic: false });
    markRead.mutate();
    expectTypeOf(markRead.mutateAsync()).toEqualTypeOf<Promise<null>>();
    expectTypeOf<MutationName<Chat>>().toEqualTypeOf<"post" | "edit" | "markRead">();
  });

  test("types the update by the contract, and the refused items by the collection", () => {
    mutationOf(live, {
      contract: chat,
      method: "post",
      optimistic: (input, cache) => {
        expectTypeOf(input).toEqualTypeOf<{
          id?: string | undefined;
          chatId: string;
          content: string;
        }>();
        expectTypeOf(cache).toEqualTypeOf<OptimisticCacheOf<Chat>>();
        cache.addItem(
          "byChat",
          input.chatId,
          { ...input, createdAt: "now" },
          { onRefused: "keep" },
        );
        cache.patchEntity("m1", { content: "x" });
        cache.patchItem("byChat", "m1", { content: "x" });
        cache.removeEntity("m1");
      },
    });
    expectTypeOf<OptimisticUpdate<string>>().toEqualTypeOf<
      (input: string, cache: OptimisticCache) => void
    >();
    holdCollection(live, { contract: chat, collection: "byChat", scope: "c1" }, (scope) => {
      type Line = (typeof scope.items)[number];
      expectTypeOf(scope.pending).toEqualTypeOf<ReadonlySet<string>>();
      expectTypeOf(scope.checking).toEqualTypeOf<ReadonlySet<string>>();
      expectTypeOf(scope.refused).toEqualTypeOf<readonly RefusedItem<Line>[]>();
      const [refused] = scope.refused;
      expectTypeOf(refused?.item.content).toEqualTypeOf<string | undefined>();
      expectTypeOf(refused?.error).toEqualTypeOf<QuickdrawError | undefined>();
      expectTypeOf<RefusedItem<Line>["retry"]>().toEqualTypeOf<() => Promise<void>>();
    });
  });

  test("refuses what the contract does not have", () => {
    // @ts-expect-error a misspelled method
    mutationOf(live, { contract: chat, method: "psot" });
    // @ts-expect-error a query where a mutation belongs
    mutationOf(live, { contract: chat, method: "list" });
    const post = mutationOf(live, { contract: chat, method: "post" });
    // @ts-expect-error a missing field
    post.mutate({ chatId: "c1" });
    // @ts-expect-error a missing input
    post.mutate();
    // @ts-expect-error a field the input does not have
    void post.mutateAsync({ chatId: "c1", content: "x", at: 1 });
    // @ts-expect-error not what the method answers
    const wrong: Promise<{ banana: number }> = post.mutateAsync({ chatId: "c1", content: "x" });
    void wrong;
    mutationOf(live, {
      contract: chat,
      method: "post",
      optimistic: (input, cache) => {
        // @ts-expect-error an item without the collection's fields
        cache.addItem("byChat", input.chatId, { content: input.content });
        // @ts-expect-error a field the collection's items do not have
        cache.addItem("byChat", "c1", { chatId: "c1", content: "x", createdAt: "now", at: 1 });
        // @ts-expect-error not a collection of the contract
        cache.addItem("byRoom", "c1", { chatId: "c1", content: "x", createdAt: "now" });
        // @ts-expect-error a field the entity does not have
        cache.patchEntity("m1", { at: 1 });
        // @ts-expect-error a refused item is kept or dropped
        cache.addEntity({ ...input, createdAt: "now", seenBy: [] }, { onRefused: "retry" });
      },
    });
    // @ts-expect-error false, or a function
    mutationOf(live, { contract: chat, method: "post", optimistic: true });
  });
});
