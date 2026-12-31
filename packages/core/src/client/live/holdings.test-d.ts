// Type tests for what a script holds (RFC 0003 section 11.5): each function
// takes its types from the contract, as the typed client's hook does
// (`holdCollection` as `useCollection`, `channelOf` as `useChannel`, and so on).
// `bun run typecheck` checks this file, and vitest's typecheck mode reports
// each block as a test; nothing here runs.

import { describe, expectTypeOf, test } from "vitest";
import { z } from "zod";
import {
  admin,
  defineContract,
  listOf,
  mutation,
  query,
  search,
  type EntityOf,
  type ItemOf,
} from "../../index";
import type { QuickdrawError } from "../../protocol/errors";
import { taskContract } from "../../server/collections/__tests__/fixture";
import {
  adminScreenOf,
  channelOf,
  holdAdminServices,
  holdCollection,
  holdEntities,
  holdEntity,
  holdJoin,
  holdPresence,
  holdQuery,
  holdSearch,
  holdStream,
  editsOf,
  mutationOf,
  onEvent,
  type AdminRow,
  type AdminServicesHolding,
  type AdminServicesSnapshot,
  type CollectionHolding,
  type CollectionSnapshot,
  type EntitiesHolding,
  type EntitiesSnapshot,
  type EntityHolding,
  type EntitySnapshot,
  type Holding,
  type JoinHolding,
  type JoinSnapshot,
  type LiveChannel,
  type LiveData,
  type LiveStore,
  type QueryHolding,
  type QuerySnapshot,
  type Releasable,
  type SearchHolding,
  type SearchSnapshot,
  type StreamHolding,
  type StreamSnapshot,
} from "../core";
import type { QuickdrawStatus } from "../provider";

declare const live: LiveStore;

const lobby = defineContract("lobbyService", {
  methods: {
    enter: mutation({ input: z.object({ room: z.string() }), output: z.boolean() }),
    /** As a script gives the time in, and as the handler gets it. */
    guests: query({ input: z.object({ since: z.coerce.date() }), output: z.array(z.string()) }),
    open: query({ input: z.object({ at: z.number() }).optional(), output: z.boolean() }),
  },
  channels: { wave: { payload: z.object({ at: z.string().transform(Number) }) } },
  events: { waved: { payload: z.object({ by: z.string() }) } },
  streams: {
    logs: { item: z.object({ line: z.string() }), scope: "room", access: "authenticated" },
    load: { item: z.number(), access: "public" },
  },
});

type Entity = EntityOf<typeof taskContract>;
type Tile = ItemOf<typeof taskContract, "board">;
type TileRow = Pick<Tile, "id" | "status" | "ordinal" | "assigneeId">;

const nothing = (): void => undefined;

describe("a script's holdings", () => {
  test("holdCollection is typed by the scope, the item, the index fields and the views", () => {
    const board = holdCollection(
      live,
      { contract: taskContract, collection: "board", scope: "p1", view: "mine", load: "all" },
      (scope) => {
        expectTypeOf(scope).toEqualTypeOf<CollectionSnapshot<Tile, TileRow>>();
        expectTypeOf(scope.items).toEqualTypeOf<readonly Tile[]>();
        expectTypeOf(scope.index).toEqualTypeOf<readonly TileRow[] | undefined>();
        expectTypeOf(scope.byId).toEqualTypeOf<ReadonlyMap<string, Tile>>();
        expectTypeOf(scope.error).toEqualTypeOf<QuickdrawError | null>();
      },
    );
    expectTypeOf(board).toEqualTypeOf<CollectionHolding<Tile, TileRow>>();
    expectTypeOf(board.current()).toEqualTypeOf<CollectionSnapshot<Tile, TileRow>>();
    expectTypeOf(board.loadItems).toEqualTypeOf<(ids: readonly string[]) => Promise<void>>();
    expectTypeOf(board.release).toEqualTypeOf<() => void>();
    const view = { contract: taskContract, collection: "board", scope: "p1" } as const;
    // @ts-expect-error not a view of the board
    holdCollection(live, { ...view, view: "theirs" }, nothing);
    // @ts-expect-error byProject declares no views
    holdCollection(live, { ...view, collection: "byProject", view: "mine" }, nothing);
    // @ts-expect-error not a collection of the contract
    holdCollection(live, { ...view, collection: "nope" }, nothing);
    // @ts-expect-error only "all" may be asked for
    holdCollection(live, { ...view, load: "some" }, nothing);
    // @ts-expect-error a scope is the scope column's value, a string
    holdCollection(live, { ...view, scope: 1 }, nothing);
  });

  test("holdEntity is typed by the contract's entity, and takes only a contract that has one", () => {
    const row = holdEntity(live, { contract: taskContract, id: "t1" }, (shown) => {
      expectTypeOf(shown).toEqualTypeOf<EntitySnapshot<Entity>>();
      expectTypeOf(shown.data).toEqualTypeOf<Entity | undefined>();
    });
    expectTypeOf(row).toEqualTypeOf<EntityHolding<Entity>>();
    expectTypeOf(row.refresh).toEqualTypeOf<() => Promise<void>>();
    // @ts-expect-error the lobby has no entity
    holdEntity(live, { contract: lobby, id: "t1" }, nothing);
    // @ts-expect-error an id is a string
    holdEntity(live, { contract: taskContract, id: 1 }, nothing);
  });

  test("holdEntities is typed by the contract's entity, and takes only a contract that has one", () => {
    const rows = holdEntities(live, { contract: taskContract, ids: ["t1"] }, (shown) => {
      expectTypeOf(shown).toEqualTypeOf<EntitiesSnapshot<Entity>>();
      expectTypeOf(shown.data).toEqualTypeOf<readonly (Entity | undefined)[]>();
      expectTypeOf(shown.byId).toEqualTypeOf<ReadonlyMap<string, Entity>>();
    });
    expectTypeOf(rows).toEqualTypeOf<EntitiesHolding<Entity>>();
    expectTypeOf(rows.hold).toEqualTypeOf<(ids: readonly string[]) => void>();
    // @ts-expect-error the lobby has no entity
    holdEntities(live, { contract: lobby, ids: ["t1"] }, nothing);
    // @ts-expect-error an id is a string
    holdEntities(live, { contract: taskContract, ids: [1] }, nothing);
  });

  test("holdStream takes a scoped stream's scope, and none for a global stream", () => {
    const logs = holdStream(live, { contract: lobby, stream: "logs", scope: "r1" }, (feed) => {
      expectTypeOf(feed).toEqualTypeOf<StreamSnapshot<{ line: string }>>();
      expectTypeOf(feed.items).toEqualTypeOf<readonly { line: string }[]>();
    });
    expectTypeOf(logs).toEqualTypeOf<StreamHolding<{ line: string }>>();
    expectTypeOf(logs.refresh).toEqualTypeOf<() => Promise<void>>();
    const load = holdStream(live, { contract: lobby, stream: "load", max: 10 }, (feed) => {
      expectTypeOf(feed.items).toEqualTypeOf<readonly number[]>();
    });
    expectTypeOf(load.current().items).toEqualTypeOf<readonly number[]>();
    // @ts-expect-error a scoped stream needs its scope
    holdStream(live, { contract: lobby, stream: "logs" }, nothing);
    // @ts-expect-error a global stream takes none
    holdStream(live, { contract: lobby, stream: "load", scope: "r1" }, nothing);
    // @ts-expect-error not a stream of the contract
    holdStream(live, { contract: lobby, stream: "nope" }, nothing);
  });

  test("holdQuery is typed by the query's input and output, and takes no mutation", () => {
    const target = { contract: lobby, method: "guests", input: { since: "2026-01-01" } } as const;
    const guests = holdQuery(live, target, (shown) => {
      expectTypeOf(shown).toEqualTypeOf<QuerySnapshot<string[]>>();
      expectTypeOf(shown.data).toEqualTypeOf<string[] | undefined>();
      expectTypeOf(shown.error).toEqualTypeOf<QuickdrawError | null>();
    });
    expectTypeOf(guests).toEqualTypeOf<QueryHolding<string[]>>();
    expectTypeOf(guests.refresh).toEqualTypeOf<() => Promise<void>>();
    expectTypeOf(guests.setData(["Ada"])).toEqualTypeOf<string[] | undefined>();
    guests.setData((last) => last?.slice(1));
    // @ts-expect-error the guests are names
    guests.setData([1]);
    // An input that may be undefined may be left out.
    holdQuery(live, { contract: lobby, method: "open" }, ({ data }) => {
      expectTypeOf(data).toEqualTypeOf<boolean | undefined>();
    });
    const chats = defineContract("chatService", {
      entity: z.object({ id: z.string() }),
      methods: { mine: query({ input: z.undefined(), output: listOf("entity") }) },
    });
    holdQuery(live, { contract: chats, method: "mine" }, ({ data }) => {
      expectTypeOf(data).toEqualTypeOf<{ id: string }[] | undefined>();
    });
    // @ts-expect-error a mutation answers once: it is no query to hold
    holdQuery(live, { contract: lobby, method: "enter", input: { room: "r1" } }, nothing);
    // @ts-expect-error guests needs its input
    holdQuery(live, { contract: lobby, method: "guests" }, nothing);
    // @ts-expect-error not a method of the contract
    holdQuery(live, { contract: lobby, method: "nope" }, nothing);
  });
});

describe("a search and an admin's pages", () => {
  const entity = z.object({ id: z.string(), title: z.string(), projectId: z.string() });
  const card = entity.pick({ id: true, title: true });
  const office = defineContract("officeService", {
    entity,
    projections: { card },
    methods: {
      ...admin.contract({ entity }),
      ...search.contract({ entity, item: card, fields: ["title"], scope: "board" }),
      everywhere: search.contract({ entity, fields: ["title"] }).search,
    },
    collections: { board: { scope: "projectId", item: "card", order: [["id", "asc"]] } },
  });

  test("holdSearch is typed by the search's item, and takes a scope only where there is one", () => {
    const target = { contract: office, method: "search", scope: "p1", limit: 5 } as const;
    const found = holdSearch(live, target, (shown) => {
      expectTypeOf(shown).toEqualTypeOf<SearchSnapshot<{ id: string; title: string }>>();
    });
    expectTypeOf(found).toEqualTypeOf<SearchHolding<{ id: string; title: string }>>();
    expectTypeOf(found.type).toEqualTypeOf<(text: string) => void>();
    holdSearch(live, { contract: office, method: "everywhere" }, ({ items }) => {
      expectTypeOf(items).toEqualTypeOf<readonly z.infer<typeof entity>[]>();
    });
    // @ts-expect-error this search keeps to no scope
    holdSearch(live, { contract: office, method: "everywhere", scope: "p1" }, nothing);
    // @ts-expect-error not a method the search kit made
    holdSearch(live, { contract: office, method: "adminList" }, nothing);
    // @ts-expect-error a contract without a search
    holdSearch(live, { contract: lobby, method: "guests" }, nothing);
  });

  test("holdAdminServices names the contracts with the admin kit, and adminScreenOf takes only those", () => {
    const held = holdAdminServices(live, { office, lobby }, (shown) => {
      expectTypeOf(shown).toEqualTypeOf<AdminServicesSnapshot<"office">>();
    });
    expectTypeOf(held).toEqualTypeOf<AdminServicesHolding<"office">>();
    expectTypeOf(held.current().error).toEqualTypeOf<QuickdrawError | null>();
    holdAdminServices(live, { office }, nothing, { requires: "Moderate" });
    // @ts-expect-error not an access level
    holdAdminServices(live, { office }, nothing, { requires: "Owner" });
    const screen = adminScreenOf(live, { contract: office });
    const row = screen.adminGet?.hold({ id: "t1" }, ({ data }) => {
      expectTypeOf(data).toEqualTypeOf<AdminRow | undefined>();
    });
    expectTypeOf(row).toEqualTypeOf<QueryHolding<AdminRow> | undefined>();
    // @ts-expect-error a contract without the admin kit
    adminScreenOf(live, { contract: lobby });
  });
});

describe("a script in a room", () => {
  test("holdJoin is typed by the joining method, a query or a mutation", () => {
    const target = { contract: lobby, method: "enter", input: { room: "r1" } } as const;
    const joined = holdJoin(live, target, (shown) => {
      expectTypeOf(shown).toEqualTypeOf<JoinSnapshot<boolean>>();
    });
    expectTypeOf(joined).toEqualTypeOf<JoinHolding<boolean>>();
    const onJoined = (data: boolean): void => {
      expectTypeOf(data).toEqualTypeOf<boolean>();
    };
    holdJoin(live, { ...target, onJoined }, nothing);
    // @ts-expect-error the room is a string
    holdJoin(live, { ...target, input: { room: 1 } }, nothing);
    // @ts-expect-error not a method of the contract
    holdJoin(live, { ...target, method: "leave" }, nothing);
  });

  test("channelOf takes the payload as a client sends it, and onEvent hears it as it arrives", () => {
    const wave = channelOf(live, { contract: lobby, channel: "wave" });
    // What the schema takes in, not what it makes of it for the server's handler.
    expectTypeOf(wave).toEqualTypeOf<LiveChannel<{ at: string }>>();
    // @ts-expect-error the time is a string
    wave.send({ at: 1 });
    // @ts-expect-error not a channel of the contract
    channelOf(live, { contract: lobby, channel: "nope" });
    const waves = onEvent(live, { contract: lobby, event: "waved" }, ({ by }) => {
      expectTypeOf(by).toEqualTypeOf<string>();
    });
    expectTypeOf(waves).toEqualTypeOf<Releasable>();
    // @ts-expect-error not an event of the contract
    onEvent(live, { contract: lobby, event: "nope" }, nothing);
  });

  test("holdPresence shows user ids", () => {
    const present = holdPresence(live, { room: "r1" }, (userIds) => {
      expectTypeOf(userIds).toEqualTypeOf<readonly string[]>();
    });
    expectTypeOf(present).toEqualTypeOf<Holding<readonly string[]>>();
  });
});

describe("code beside the hooks of a page", () => {
  const page = {} as QuickdrawStatus["live"];

  test("a page's live data goes to what holds no rows", () => {
    expectTypeOf(page).toEqualTypeOf<LiveData>();
    expectTypeOf(live).toExtend<LiveData>();
    channelOf(page, { contract: lobby, channel: "wave" });
    onEvent(page, { contract: lobby, event: "waved" }, nothing);
    holdStream(page, { contract: lobby, stream: "load" }, nothing);
    holdJoin(page, { contract: lobby, method: "enter", input: { room: "r1" } }, nothing);
    holdPresence(page, { room: "r1" }, nothing);
  });

  test("its rows, collections, queries and mutations are the hooks'", () => {
    // @ts-expect-error not a live store
    holdEntity(page, { contract: taskContract, id: "t1" }, nothing);
    // @ts-expect-error not a live store
    holdEntities(page, { contract: taskContract, ids: ["t1"] }, nothing);
    // @ts-expect-error not a live store
    holdCollection(page, { contract: taskContract, collection: "board", scope: "p1" }, nothing);
    // @ts-expect-error not a live store
    holdQuery(page, { contract: lobby, method: "open" }, nothing);
    // @ts-expect-error not a live store
    mutationOf(page, { contract: lobby, method: "enter" });
    // @ts-expect-error not a live store
    editsOf(page, { contract: taskContract, method: "update" });
  });
});
