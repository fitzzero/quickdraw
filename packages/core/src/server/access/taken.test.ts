// Who loses something by a write (`taken.ts`): from the write's own old and new
// values, without a statement. One case for each line of the table at the top
// of that file.

import { describe, expect, it } from "vitest";
import { defineContract } from "../../index";
import { initQuickdraw } from "../init";
import { createRegistry } from "../registry";
import type { StorageAdapter } from "../storage";
import { nameOfKey } from "../uow/keys";
import { mergeInDoubt, mergeRecords } from "../uow/records";
import { ANY_FIELD, type WriteRecord } from "../uow/types";
import { untrackedUnitOfWork } from "../uow/untracked";
import { bindPolicies } from "./bindings";
import { createAccessCache } from "./cache";
import { anyOf } from "./policies/anyOf";
import { everyone } from "./policies/everyone";
import { inherit } from "./policies/inherit";
import { jsonAcl } from "./policies/jsonAcl";
import { members } from "./policies/members";
import { owner } from "./policies/owner";
import { resolver } from "./policies/resolver";
import { definePolicy } from "./policy";
import { createFindTaken } from "./taken";

const qd = initQuickdraw();
const plain = (name: string) => defineContract(name, { methods: {} });

const chat = plain("chatService");
const chatMembers = members({
  model: "chatMember",
  entry: "chatId",
  user: "userId",
  level: "role",
  levels: { host: "Admin", writer: "Moderate", reader: "Read" },
});

const hosted = owner("hostId");
/** A game is its host's, and only for as long as it's open. */
const hostOfOpen = definePolicy({
  ...hosted,
  reads: { ...hosted.reads, columns: ["hostId", "isOpen"] },
  names: ({ hostId, isOpen }) =>
    new Map(isOpen === true && typeof hostId === "string" ? [[hostId, "Admin"]] : []),
});

const crew = { model: "crew", entry: "showId", user: "userId", level: "role" } as const;
const band = { ...crew, model: "band" } as const;

/** Chats with members and an owner, documents with a list, users who own themselves, and what can't name anybody. */
const services = [
  qd.defineService(chat, {
    model: "chat",
    access: anyOf(owner("ownerId"), chatMembers),
    methods: {},
  }),
  qd.defineService(plain("messageService"), {
    model: "message",
    access: inherit({ from: chat, via: "chatId" }),
    methods: {},
  }),
  qd.defineService(plain("documentService"), {
    model: "document",
    access: anyOf(
      jsonAcl("acl", { owner: "ownerId" }),
      resolver({ levelsFor: () => ({}), reads: { columns: ["visibility"] } }),
    ),
    methods: {},
  }),
  qd.defineService(plain("gameService"), { model: "game", access: hostOfOpen, methods: {} }),
  // Only the app knows what the roles in a crew or a band mean, whatever `levels` says of them.
  qd.defineService(plain("stageService"), {
    model: "stage",
    // Beside a table whose roles are levels
    access: anyOf(
      members({ ...crew, model: "staff" }),
      resolver({ levelsFor: () => ({}), reads: { memberships: [crew] } }),
    ),
    methods: {},
  }),
  qd.defineService(plain("tourService"), {
    model: "tour",
    access: resolver({
      levelsFor: () => ({}),
      reads: { memberships: [{ ...band, levels: { guest: "Read", player: "Moderate" } }] },
    }),
    methods: {},
  }),
  // Nothing in a room itself says who may read it, so nobody reads a value of it before a write.
  qd.defineService(plain("roomService"), {
    model: "room",
    access: members({ model: "roomMember", entry: "roomId", user: "userId", level: "role" }),
    methods: {},
  }),
  qd.defineService(plain("userService"), {
    model: "user",
    access: anyOf(owner("id"), everyone("Read")),
    methods: {},
  }),
];

const unused = (): never => {
  throw new Error("what a write takes is known without the database");
};
const storage: StorageAdapter = {
  findMany: unused,
  count: unused,
  onWrite: unused,
  countStatements: unused,
  registerInterest: () => undefined,
  interestOf: () => [],
  unitOfWork: untrackedUnitOfWork,
};
const bindings = bindPolicies(createRegistry(services), storage);
// The grants are in a table that no policy reads.
const findTaken = createFindTaken(bindings, undefined, { model: "Account", column: "grants" });

/** Who is named, how many of the writes the server looks for, and what their flush would report. */
function taken(...writes: WriteRecord[]) {
  const { writes: taking, changes, users } = findTaken(mergeRecords(writes));
  return { users: [...users], looksFor: taking.length, changes };
}
const NOTHING = { users: [], looksFor: 0, changes: [] };

const member = (id: string, change: Partial<WriteRecord>): WriteRecord => ({
  model: "chatMember",
  id,
  op: "update",
  fields: [],
  ...change,
});
const row = (model: string, change: Partial<WriteRecord>): WriteRecord => ({
  model,
  id: `${model}-1`,
  op: "update",
  fields: Object.keys(change.before ?? {}),
  ...change,
});
const ben = { chatId: "chat-1", userId: "ben", role: "writer" };
const benInChat = { service: "chatService", id: "chat-1", userId: "ben" };

describe("a membership row", () => {
  it("that is deleted names its user", () => {
    expect(taken(member("m1", { op: "delete", before: ben }))).toEqual({
      users: ["ben"],
      looksFor: 1,
      changes: [benInChat],
    });
  });

  it("that is deleted by its key names its user, though nobody knows its id", () => {
    const key = { chatId: "chat-1", userId: "ben" };
    expect(taken(member(nameOfKey(key) ?? "", { op: "delete", before: key }))).toEqual({
      users: ["ben"],
      looksFor: 1,
      changes: [benInChat],
    });
  });

  it("that is deleted by nothing but its id names nobody, and is looked for", () => {
    expect(taken(member("m1", { op: "delete" }))).toEqual({
      users: [],
      looksFor: 1,
      changes: [{ service: "chatService" }],
    });
  });

  it.each([
    ["another chat", { chatId: "chat-2" }],
    ["another user", { userId: "cyd" }],
  ])("that moves to %s names the user it had before", (_name, to) => {
    const { users, looksFor, changes } = taken(
      member("m1", {
        fields: Object.keys(to),
        before: Object.fromEntries(
          Object.keys(to).map((column) => [column, ben[column as keyof typeof ben]]),
        ),
        after: { ...ben, ...to },
      }),
    );
    expect({ users, looksFor }).toEqual({ users: ["ben"], looksFor: 1 });
    expect(changes).toEqual([
      benInChat,
      { service: "chatService", id: { ...ben, ...to }.chatId, userId: { ...ben, ...to }.userId },
    ]);
  });

  it("that moves to where only the database knows names the user it had before", () => {
    const moved = member("m1", { fields: ["user", "userId"], before: ben, after: {} });
    expect(taken(moved).users).toEqual(["ben"]);
  });

  const role = (from: string, after: object): WriteRecord =>
    member("m1", {
      fields: ["role"],
      before: { role: from },
      after: { chatId: "chat-1", userId: "ben", ...after },
    });

  it("whose role gives less names its user", () => {
    expect(taken(role("writer", { role: "reader" }))).toEqual({
      users: ["ben"],
      looksFor: 1,
      changes: [benInChat],
    });
  });

  it.each([
    ["maps to no level", { role: "muted" }],
    ["only the database knows", {}],
  ])("whose new role %s counts as less", (_name, after) => {
    expect(taken(role("reader", after)).users).toEqual(["ben"]);
  });

  it.each([
    ["more", "reader", "host"],
    ["as much", "writer", "writer"],
    ["something, where the old one gave nothing", "muted", "reader"],
  ])("whose role gives %s names nobody, and isn't looked for", (_name, from, to) => {
    expect(taken(role(from, { role: to }))).toEqual(NOTHING);
  });

  it("whose other columns change isn't looked for", () => {
    expect(taken(member("m1", { fields: ["nickname"], after: ben }))).toEqual(NOTHING);
  });

  it.each([
    ["crew", "stageService", "speaker", "listener"],
    ["crew", "stageService", "listener", "speaker"],
    // More by the table's own `levels`, which a resolver may read in another way.
    ["band", "tourService", "guest", "player"],
  ])(
    "whose role a resolver reads names its user, whatever the roles are: %s of %s",
    (model, service, from, to) => {
      const at = { showId: "show-1", userId: "ben" };
      const change = row(model, { before: { role: from }, after: { ...at, role: to } });
      expect(taken(change)).toEqual({
        users: ["ben"],
        looksFor: 1,
        changes: [{ service, id: "show-1", userId: "ben" }],
      });
      expect(taken(row(model, { fields: ["nickname"], after: { ...at, role: to } }))).toEqual(
        NOTHING,
      );
    },
  );

  it("whose role changes in the same writes as the app touches it counts as less", () => {
    const touched = member("m1", { fields: [ANY_FIELD] });
    const { users } = taken(role("reader", { role: "host" }), touched);
    expect(users).toEqual([]);
    // Without the old role nobody knows whether it was more.
    const renamed = member("m1", {
      fields: ["chatId"],
      before: { chatId: "chat-1" },
      after: { chatId: "chat-1", userId: "ben" },
    });
    expect(taken(renamed, touched).users).toEqual(["ben"]);
  });

  it("that is new names nobody, and isn't looked for", () => {
    expect(taken(member("m1", { op: "create", fields: ["userId"], after: ben }))).toEqual(NOTHING);
  });
});

describe("a chat that is deleted with its 5,000 members", () => {
  const all = Array.from({ length: 5_000 }, (_, k) =>
    member(`m${k}`, {
      op: "delete",
      before: { chatId: "chat-1", userId: `user-${k}`, role: "reader" },
    }),
  );
  const gone = row("chat", { op: "delete", before: { ownerId: "ada" } });

  it("names nobody, and is looked for by the chat alone", () => {
    expect(taken(...all, gone)).toEqual({
      users: [],
      looksFor: 1,
      changes: [{ service: "chatService", id: "chat-1" }],
    });
  });

  it("names all of them when the chat stays", () => {
    const { users, looksFor } = taken(...all);
    expect(users).toHaveLength(5_000);
    expect(looksFor).toBe(5_000);
  });
});

describe("a chat that stays", () => {
  it("still has all of its members when something else changes in it", () => {
    // A list is filtered by it, so the old value was read.
    const archived = row("chat", { before: { archived: false }, after: { archived: true } });
    expect(taken(archived)).toEqual(NOTHING);
  });

  it("has none of them when the same writes have deleted it and made it anew", () => {
    const anew = [row("room", { op: "delete" }), row("room", { op: "create", fields: ["title"] })];
    expect(findTaken(mergeInDoubt(anew)).changes).toEqual([
      { service: "roomService", id: "room-1" },
    ]);
    // One that is new had none before, and one that an upsert has found keeps them.
    expect(findTaken(mergeInDoubt(anew.slice(1))).writes).toEqual([]);
    expect(taken(row("room", { op: "create", mayHaveExisted: true }))).toEqual(NOTHING);
  });
});

describe("a row whose own columns give access", () => {
  const acl = (...entries: [string, string][]) => ({
    acl: entries.map(([userId, level]) => ({ userId, level })),
  });

  it("that gets another owner names the one before", () => {
    const moved = row("chat", { before: { ownerId: "ada" }, after: { ownerId: "ben" } });
    expect(taken(moved)).toEqual({
      users: ["ada"],
      looksFor: 1,
      changes: [{ service: "chatService", id: "chat-1" }],
    });
  });

  it("whose list says less names whoever has less by it", () => {
    const { users } = taken(
      row("document", {
        before: acl(["ben", "Read"], ["cyd", "Moderate"], ["dan", "Read"], ["eve", "Read"]),
        after: {
          ...acl(["cyd", "Read"], ["dan", "Moderate"], ["eve", "Read"]),
          ownerId: "ada",
        },
      }),
    );
    expect(users).toEqual(["ben", "cyd"]);
  });

  it("whose list loses somebody who owns the row names nobody, and isn't looked for", () => {
    const own = row("document", {
      before: acl(["ada", "Read"]),
      after: { ...acl(), ownerId: "ada" },
    });
    expect(taken(own)).toEqual(NOTHING);
  });

  it("whose list says more names nobody, and isn't looked for", () => {
    const more = row("document", {
      before: acl(["ben", "Read"]),
      after: { ...acl(["ben", "Admin"], ["cyd", "Read"]), ownerId: "ada" },
    });
    expect(taken(more)).toEqual(NOTHING);
  });

  it("whose policy needs a column that stays as it is, too, names whom both say", () => {
    const closed = row("game", {
      before: { isOpen: true },
      after: { isOpen: false, hostId: "ada" },
    });
    expect(taken(closed).users).toEqual(["ada"]);
  });

  it("whose new owner only the database knows names the old one", () => {
    const connected = row("chat", {
      fields: ["owner", "ownerId"],
      before: { ownerId: "ada" },
      after: {},
    });
    expect(taken(connected).users).toEqual(["ada"]);
  });

  it("that is deleted names nobody, and is looked for", () => {
    const gone = row("document", {
      op: "delete",
      before: { ...acl(["ben", "Read"]), ownerId: "ada" },
    });
    expect(taken(gone)).toEqual({
      users: [],
      looksFor: 1,
      changes: [{ service: "documentService", id: "document-1" }],
    });
  });

  it("that is deleted and made anew by the same writes names whoever has less by the new one", () => {
    const { users, looksFor } = taken(
      row("document", {
        op: "delete",
        before: { ...acl(["ben", "Read"]), ownerId: "ada" },
      }),
      row("document", { op: "create", fields: ["ownerId"], after: { ...acl(), ownerId: "ada" } }),
    );
    expect({ users, looksFor }).toEqual({ users: ["ben"], looksFor: 1 });
  });
});

describe("a user's own row", () => {
  it("that is deleted names that user, though its policy reads nothing but the id", () => {
    expect(taken({ model: "user", id: "ben", op: "delete", fields: [] })).toEqual({
      users: ["ben"],
      looksFor: 1,
      changes: [{ service: "userService", id: "ben" }],
    });
  });

  it("that is deleted by its address names nobody, and is looked for", () => {
    const id = nameOfKey({ email: "ben@example.com" }) ?? "";
    expect(taken({ model: "user", id, op: "delete", fields: [] })).toEqual({
      users: [],
      looksFor: 1,
      changes: [{ service: "userService" }],
    });
  });

  it.each([
    ["changed", { op: "update", fields: ["name"] }],
    ["touched", { op: "update", fields: [ANY_FIELD] }],
    ["written by an upsert that read nothing", { op: "create", mayHaveExisted: true }],
    ["deleted and made anew", { op: "create", before: {} }],
  ] as const)(
    "that is %s names nobody, and isn't looked for: it's still there",
    (_name, change) => {
      expect(taken(row("user", { id: "ben", ...change }))).toEqual(NOTHING);
    },
  );
});

describe("a user's service-wide grants", () => {
  const account = (change: Partial<WriteRecord>): WriteRecord =>
    row("account", { id: "ben", fields: ["grants"], ...change });

  it.each([
    ["written", account({ fields: ["name", "grants"] })],
    ["touched", account({ fields: [ANY_FIELD] })],
    ["written by an upsert that read nothing", account({ op: "create", mayHaveExisted: true })],
    ["gone with the user", account({ op: "delete", fields: [] })],
    ["gone, since the user is made anew", account({ op: "create", fields: ["name"], before: {} })],
  ])("name that user when they are %s", (_name, write) => {
    expect(taken(write)).toEqual({ users: ["ben"], looksFor: 1, changes: [] });
  });

  it.each([
    ["another column is written", account({ fields: ["name"] })],
    ["the user is new", account({ op: "create", after: {} })],
    [
      "the user is deleted by a key that doesn't say who it is",
      account({ id: nameOfKey({ email: "ben@example.com" }), op: "delete", fields: [] }),
    ],
  ])("name nobody, and aren't looked for, when %s", (_name, write) => {
    expect(taken(write)).toEqual(NOTHING);
  });
});

describe("a user's grants that are written by another key than the id", () => {
  it("name nobody, and are looked for, since nobody knows yet whose they are", () => {
    const write = row("account", {
      id: nameOfKey({ email: "ben@example.com" }),
      fields: ["grants"],
    });
    expect(taken(write)).toEqual({ users: [], looksFor: 1, changes: [] });
  });
});

describe("the columns that a look reads", () => {
  it("are those that access hangs on, for every reason at once", () => {
    const touched = [
      member("m1", { fields: [ANY_FIELD] }),
      row("chat", { fields: [ANY_FIELD] }),
      row("document", { fields: [ANY_FIELD] }),
      row("account", { fields: [ANY_FIELD] }),
      row("user", { op: "delete" }),
    ];
    const columns = findTaken(touched).writes.map((one) => [
      one.write.model,
      [...one.columns].sort(),
    ]);
    expect(columns).toEqual([
      ["chatMember", ["chatId", "role", "userId"]],
      ["chat", ["ownerId"]],
      ["document", ["acl", "ownerId", "visibility"]],
      ["account", ["grants"]],
      ["user", []],
    ]);
  });
});

describe("a change of which nobody can say whom it concerns", () => {
  it("may be about any row when one is deleted by another key, so its flush checks them all", () => {
    const id = nameOfKey({ slug: "general" });
    expect(taken(row("chat", { id, op: "delete" }))).toEqual({
      users: [],
      looksFor: 1,
      changes: [{ service: "chatService" }],
    });
    expect(taken(row("message", { id, op: "delete" }))).toEqual({
      users: [],
      looksFor: 1,
      changes: [{ service: "messageService" }],
    });
  });

  it.each([
    [
      "a column that inherit reads",
      row("message", { before: { chatId: "chat-1" }, after: { chatId: "chat-2" } }),
      { service: "messageService", id: "message-1" },
    ],
    [
      "a column that a resolver reads, beside a list",
      row("document", { before: { visibility: "all" }, after: { visibility: "none" } }),
      { service: "documentService", id: "document-1" },
    ],
    [
      "a touch",
      row("message", { fields: [ANY_FIELD] }),
      { service: "messageService", id: "message-1" },
    ],
    [
      "a touch of a row that is gone",
      row("message", { op: "delete" }),
      { service: "messageService", id: "message-1" },
    ],
    [
      "an upsert that read nothing",
      row("message", { op: "create", fields: ["text"], mayHaveExisted: true }),
      { service: "messageService", id: "message-1" },
    ],
  ])("names nobody, and is looked for: %s", (_name, write, change) => {
    expect(taken(write)).toEqual({ users: [], looksFor: 1, changes: [change] });
  });

  it("isn't one that no policy reads", () => {
    expect(taken(row("message", { fields: ["text"] }))).toEqual(NOTHING);
    expect(taken(row("invoice", { op: "delete" }))).toEqual(NOTHING);
  });
});

describe("what the server has kept of it", () => {
  it("is dropped at once, for what a write takes and for nothing else", () => {
    const cache = createAccessCache({ ttlMs: 60_000 });
    const binding = bindings.get("chatService");
    const [levels] = [...(binding?.memberships.values() ?? [])];
    if (levels === undefined) {
      throw new Error("the chats have a membership table");
    }
    for (const user of ["ben", "cyd", "dan"]) {
      cache.set(levels, user, "chat-1", "Moderate");
    }
    createFindTaken(
      bindings,
      cache,
    )([
      member("m1", { op: "delete", before: ben }),
      member("m2", {
        fields: ["role"],
        before: { role: "reader" },
        after: { chatId: "chat-1", userId: "cyd", role: "host" },
      }),
    ]);
    expect(cache.get(levels, "ben", "chat-1")).toBeUndefined();
    expect(cache.get(levels, "cyd", "chat-1")).toBeDefined();
    expect(cache.get(levels, "dan", "chat-1")).toBeDefined();
  });

  it("is dropped for a user whose own row is gone, or their page could be let in from memory", () => {
    const cache = createAccessCache({ ttlMs: 60_000 });
    const users = bindings.get("userService");
    if (users === undefined) {
      throw new Error("the users have a policy");
    }
    cache.set(users.rows, "", "ben", { id: "ben" });
    cache.set(users.rows, "", "cyd", { id: "cyd" });
    createFindTaken(bindings, cache)([row("user", { id: "ben", op: "delete" })]);
    expect(cache.get(users.rows, "", "ben")).toBeUndefined();
    expect(cache.get(users.rows, "", "cyd")).toBeDefined();
  });

  it("is dropped for every row when nobody knows which one is gone", () => {
    const cache = createAccessCache({ ttlMs: 60_000 });
    const chats = bindings.get("chatService");
    const games = bindings.get("gameService");
    const [levels] = [...(chats?.memberships.values() ?? [])];
    if (chats === undefined || games === undefined || levels === undefined) {
      throw new Error("both services have a policy, and the chats have a membership table");
    }
    cache.set(levels, "ben", "chat-1", "Moderate");
    cache.set(chats.rows, "", "chat-2", { ownerId: "cyd" });
    cache.set(games.rows, "", "game-1", { hostId: "ben" });
    createFindTaken(
      bindings,
      cache,
    )([row("chat", { id: nameOfKey({ slug: "general" }), op: "delete" })]);
    expect(cache.get(levels, "ben", "chat-1")).toBeUndefined();
    expect(cache.get(chats.rows, "", "chat-2")).toBeUndefined();
    expect(cache.get(games.rows, "", "game-1")).toBeDefined();
  });
});
