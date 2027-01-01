// The contracts of the tests that run a client against a server, with nothing of a server in here. The client's tests take
// them from `forPages.ts`, which gives them cut in the projects `client-core-page` and `dom-page` (`vitest.config.ts`): so
// those tests run once with whole contracts, and once with what a page gets.

import { z } from "zod";
import {
  admin,
  crud,
  defineContract,
  mutation,
  push,
  query,
  search,
  sharing,
  via,
} from "../../src/index";

const id = z.object({ id: z.string() });
const card = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  status: z.string(),
  ordinal: z.number(),
  assigneeId: z.string().nullable(),
});

const entity = card.extend({ notes: z.string().nullable() });

/** The tasks of `app.ts`. */
export const taskContract = defineContract("taskService", {
  describe: "Tasks on a project's board.",
  entity,
  projections: { card },
  fields: { notes: "Admin" },
  methods: {
    get: query({ input: id, output: "entity", describe: "Reads one task by its id." }),
    /** How many tasks a project has: watches the project's board. */
    countOnBoard: query({
      input: z.object({ projectId: z.string() }),
      output: z.number(),
      watch: { collection: "board", scope: (input) => input.projectId },
    }),
    /** `id` is one the client made, which the server keeps: a second call with it fails `CONFLICT`. */
    create: mutation({
      input: z.object({
        id: z.string().optional(),
        projectId: z.string(),
        title: z.string(),
        ordinal: z.number().optional(),
      }),
      output: "entity",
    }),
    /** Waits for the test's gate, as `create` does; the title "conflict" is refused with CONFLICT. */
    rename: mutation({ input: z.object({ id: z.string(), title: z.string() }), output: "entity" }),
    reorder: mutation({
      input: z.object({ id: z.string(), ordinal: z.number() }),
      output: "entity",
    }),
    assign: mutation({
      input: z.object({ id: z.string(), assigneeId: z.string().nullable() }),
      output: "entity",
    }),
    /** Moves a task to another project; only the owner of its project may. */
    move: mutation({
      input: z.object({ id: z.string(), projectId: z.string() }),
      output: "entity",
    }),
    setNotes: mutation({
      input: z.object({ id: z.string(), notes: z.string() }),
      output: "entity",
    }),
    remove: mutation({ input: id, output: z.null() }),
    ...crud.contract({
      entity,
      list: { item: card, filter: ["projectId", "status"], sort: ["ordinal", "title"] },
    }),
    ...search.contract({ entity, item: card, fields: ["title"] }),
  },
  collections: {
    board: {
      describe: "A project's tasks, in board order.",
      scope: "projectId",
      item: "card",
      order: [
        ["ordinal", "asc"],
        ["id", "asc"],
      ],
      index: ["status", "ordinal", "assigneeId"],
      views: { mine: (row, who) => row.assigneeId === who.userId },
    },
  },
});

/** The same tasks for a back office: the admin kit, and a search that keeps to a project's board (`test/client-core/office.ts`). */
export const officeContract = defineContract("officeService", {
  entity,
  projections: { card },
  fields: { notes: "Admin" },
  methods: {
    ...admin.contract({
      entity,
      filter: ["status"],
      sort: ["title", "ordinal"],
      editable: ["title", "notes"],
    }),
    ...search.contract({ entity, item: card, fields: ["title"], scope: "board" }),
  },
  collections: {
    board: {
      scope: "projectId",
      item: "card",
      order: [
        ["ordinal", "asc"],
        ["id", "asc"],
      ],
      index: ["ordinal"],
      limit: 1,
    },
  },
});

const projectRow = z.object({ id: z.string(), name: z.string() });

/** The projects of `src/server/emit/__tests__/live.ts`. */
export const projectContract = defineContract("projectService", {
  entity: projectRow,
  methods: {
    rename: mutation({ input: z.object({ id: z.string(), name: z.string() }), output: "entity" }),
    setRole: mutation({
      input: z.object({ projectId: z.string(), userId: z.string(), role: z.string() }),
      output: z.number(),
    }),
    removeMember: mutation({
      input: z.object({ projectId: z.string(), userId: z.string() }),
      output: z.number(),
    }),
    /** The same in a transaction, as an app does it that writes something else with it. */
    takeOut: mutation({
      input: z.object({ projectId: z.string(), userId: z.string() }),
      output: z.number(),
    }),
    setGrants: mutation({
      input: z.object({ userId: z.string(), grants: z.record(z.string(), z.string()) }),
      output: z.null(),
    }),
  },
});

/** Each user's projects, through the membership table: a chat app's list of the user's chats. */
export const myProjectsContract = defineContract("myProjectsService", {
  entity: projectRow,
  methods: {},
  collections: {
    mine: {
      scope: via({ model: "projectMember", entry: "projectId", scope: "userId" }),
      item: "entity",
      order: [["id", "asc"]],
    },
  },
});

const thing = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  ordinal: z.number(),
  pinned: z.boolean(),
  status: z.string(),
  notes: z.string().nullable(),
});
/** What somebody can change of a thing, with the sentence for whoever gets it wrong. */
const thingChanges = z
  .object({
    title: z.string().trim().min(1, "Give it a name"),
    ordinal: z.number().int("No halves").max(9, "Nine at most"),
    pinned: z.boolean(),
    status: z.enum(["open", "doing", "done"]),
    notes: z.string().nullable(),
  })
  .partial();

/** The tasks once more, as things with a field of each kind that somebody changes in a form (`things.ts`). */
export const thingContract = defineContract("thingService", {
  entity: thing,
  methods: {
    /** Changes the fields that it's given. The title "taken" is refused with a sentence at that field. */
    update: mutation({ input: thingChanges.extend({ id: z.string() }), output: "entity" }),
    /** The same, with the changes in `data`. */
    edit: mutation({ input: z.object({ id: z.string(), data: thingChanges }), output: "entity" }),
    /** Gives it a title, and answers that somebody else has it instead of an error. */
    claim: mutation({
      input: z.object({ id: z.string(), title: z.string() }),
      output: z.union([thing, z.object({ error: z.literal("taken") })]),
    }),
    /** Makes one with the `id` that the client gives: a second call with it fails `CONFLICT`. */
    create: mutation({
      input: thingChanges.extend({
        id: z.string(),
        projectId: z.string(),
        title: z.string().min(1, "Give it a name"),
      }),
      output: "entity",
    }),
  },
  collections: { board: { scope: "projectId", item: "entity", order: [["id", "asc"]] } },
});

const line = z.object({ text: z.string() });
/** A query whose answer the test gives, whatever it is. */
export const noteContract = defineContract("noteService", {
  methods: {
    read: query({
      input: z.object({ about: z.string() }),
      output: z.object({ lines: z.array(line) }),
    }),
    write: mutation({ input: z.object({ text: z.string() }), output: z.null() }),
  },
});

const roomInput = z.object({ room: z.string() });

/** Rooms with channels and an event, for `test/client-core/rooms.test.ts`. */
export const lobbyContract = defineContract("lobbyService", {
  methods: { enter: mutation({ input: roomInput, output: z.array(z.string()) }) },
  channels: {
    cursor: {
      payload: z.object({ room: z.string(), x: z.number() }),
      requires: { room: (message) => message.room },
    },
    wave: { payload: z.object({ x: z.number() }) },
  },
  events: { guests: { payload: z.array(z.string()) } },
});

/** The app room of world `worldId`. */
export const worldRoom = (worldId: string): string => `world:${worldId}`;

const worldInput = z.object({ worldId: z.string() });

export const moveSchema = z.object({
  worldId: z.string(),
  dx: z.number().int().min(-1).max(1),
  dy: z.number().int().min(-1).max(1),
});

export const snapshotSchema = z.object({ tick: z.number().int(), players: z.array(z.string()) });

/** The game of `src/server/realtime/__tests__/hostGame.ts`, whose rooms a player hosts. */
export const gameContract = defineContract("gameService", {
  methods: {
    enter: mutation({ input: worldInput, output: z.boolean() }),
    exit: mutation({ input: worldInput, output: z.boolean() }),
    /** Makes the calling socket its world's host. */
    host: mutation({ input: worldInput, output: z.boolean() }),
    unhost: mutation({ input: worldInput, output: z.null() }),
    kick: mutation({ input: worldInput.extend({ userId: z.string() }), output: z.null() }),
    hostOf: query({ input: worldInput, output: z.string().nullable() }),
  },
  channels: {
    move: {
      payload: moveSchema,
      ratePerSecond: 10,
      burst: 5,
      requires: { room: (move) => worldRoom(move.worldId) },
      serve: "host",
    },
  },
  streams: {
    world: {
      item: snapshotSchema,
      scope: "worldId",
      seed: 2,
      volatile: true,
      access: { room: (worldId) => worldRoom(worldId) },
      serve: "host",
    },
  },
});

/** The browsers of whoever wants notifications (`test/client-core/push.test.ts`). */
export const pushContract = defineContract("pushService", {
  describe: "The browsers that get notifications.",
  entity: push.entity,
  methods: { ...push.contract({ admin: true, describe: { sendTestPush: "Sends a test." } }) },
});

/**
 * Every fact that the client reads of a contract (`src/contract/facts.ts`), and every option that a page doesn't have. No
 * server serves it: it's here so that a cut that takes one of them away is noticed (`src/contract/page/definers.test.ts`).
 */
export const everyFactContract = defineContract("everyFactService", {
  describe: "Has all of it.",
  entity,
  projections: { card },
  fields: { notes: "Admin" },
  methods: {
    best: query({ input: z.undefined(), output: "entity", watch: "service" }),
    labels: query({ input: z.undefined(), output: z.number(), watch: { service: ["label"] } }),
    count: query({
      input: z.object({ projectId: z.string() }),
      output: z.number(),
      watch: { collection: "board", scope: (input) => input.projectId },
    }),
    rename: mutation({ input: id, output: "card", describe: "Renames one." }),
    ...crud.contract({
      entity,
      create: { input: card, describe: "Makes one." },
      reorder: { column: "ordinal" },
    }),
    ...sharing.contract({ mode: "acl" }),
    ...admin.contract({ entity, expose: ["adminList", "adminMeta"] }),
    ...search.contract({ entity, item: card, scope: "projectId", minLength: 3, fields: ["title"] }),
  },
  collections: {
    board: {
      describe: "The open tasks of a project.",
      access: "Read",
      scope: "projectId",
      item: "card",
      order: [["id", "asc"]],
      where: { status: "open" },
      index: ["assigneeId"],
      views: { mine: (row, who) => row.assigneeId === who.userId },
      limit: 25,
      maxLimit: 75,
    },
  },
  streams: {
    world: {
      describe: "The world.",
      item: snapshotSchema,
      scope: "worldId",
      seed: 2,
      volatile: true,
      access: { room: (worldId) => worldRoom(worldId) },
      serve: "host",
    },
  },
  channels: {
    move: {
      describe: "A step.",
      payload: moveSchema,
      ratePerSecond: 20,
      burst: 40,
      requires: { room: (move) => worldRoom(move.worldId) },
      serve: "host",
    },
  },
  events: { over: { describe: "The end.", payload: id } },
});
