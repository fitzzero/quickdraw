// By which key a deleted row is known when the database's answer to its delete
// got lost (`tried.ts`). Prisma takes one unique key, and whatever else the row
// has to be like to be deleted. The same with a real client is in
// `lostAnswers.test.ts`.

import { describe, expect, it } from "vitest";
import { nameOfKey } from "../server/uow/keys";
import { parsePrismaSchema } from "./schemaText";
import { namesOfRow, triedDelete, triedUpdate, type Change } from "./tried";

const { keys } = parsePrismaSchema(`
  model Member {
    id     String @id
    token  String @unique
    chatId String
    userId String
    role   String
    seat   Int
    chat   Chat   @relation(fields: [chatId], references: [id])

    @@unique([chatId, userId])
    @@unique([chatId, seat], name: "place")
  }
`);
const known = keys("member");

const member = { model: "member", interest: ["chatId", "userId", "role"] };
const pair = { chatId: "chat-1", userId: "ben" };
const place = { chatId: "chat-1", seat: 7 };

/** The key that a `where` names the row by, and what it says of it. */
function named(where: unknown, uniques = known) {
  const [write] = triedDelete({ ...member, keys: uniques }, where, undefined);
  return write === undefined ? undefined : { id: write.id, before: write.before };
}
const by = (key: Record<string, unknown>, before?: Record<string, unknown>) => ({
  id: nameOfKey(key),
  before,
});

describe("a row that a delete names by a unique key", () => {
  it.each([
    ["of two columns", { chatId_userId: pair }, by(pair, pair)],
    ["with a name of its own", { place }, by(place, { chatId: "chat-1" })],
    ["of one column", { token: "t-1" }, by({ token: "t-1" })],
    [
      "of one column, among others",
      { role: "Read", token: "t-1" },
      by({ token: "t-1" }, { role: "Read" }),
    ],
    ["and another one", { token: "t-1", chatId_userId: pair }, by(pair, pair)],
    [
      "that the schema doesn't show",
      { chatId_role: { chatId: "chat-1", role: "Read" } },
      by({ chatId: "chat-1", role: "Read" }, { chatId: "chat-1", role: "Read" }),
    ],
  ])("is known by that key: %s", (_name, where, expected) => {
    expect(named(where)).toEqual(expected);
  });

  it.each([
    ["a value it must have", { role: "Read" }, { role: "Read" }],
    ["a value, as a filter", { role: { equals: "Read" } }, { role: "Read" }],
    ["one it must not have", { role: { not: "Admin" } }, {}],
    ["any of several", { role: { in: ["Read", "Moderate"] } }, {}],
    ["no matter how it's written", { role: { equals: "read", mode: "insensitive" } }, {}],
    ["a chat that is like this", { chat: { ownerId: "ada", isOpen: true } }, {}],
    ["either of two things", { OR: [{ role: "Read" }, { seat: 7 }] }, {}],
    ["nothing at all", { role: undefined }, {}],
  ])("isn't known by what else is asked of it: %s", (_name, guard, values) => {
    expect(named({ chatId_userId: pair, ...guard })).toEqual(by(pair, { ...pair, ...values }));
    expect(named({ place, ...guard })).toEqual(by(place, { chatId: "chat-1", ...values }));
    const alone = Object.keys(values).length === 0 ? undefined : values;
    expect(named({ token: "t-1", ...guard })).toEqual(by({ token: "t-1" }, alone));
  });

  it("is known by its id, whatever else is there, also as a filter", () => {
    expect(named({ id: "m-1", chatId_userId: pair })).toEqual({ id: "m-1", before: pair });
    expect(named({ id: { equals: "m-1" } })).toEqual({ id: "m-1", before: undefined });
    // As a read has found it
    expect(triedDelete({ ...member, keys: known }, { token: "t-1" }, "m-1")).toMatchObject([
      { id: "m-1" },
    ]);
  });
});

describe("a key that is null", () => {
  // Without a value it finds no row, or any number of them.
  const target = { ...member, keys: known };
  const guess = { ...member, keys: undefined };
  const change = (data: Record<string, unknown>): Change => ({
    data,
    fields: Object.keys(data),
    touched: [],
    nested: false,
  });

  it.each([
    ["to null", { token: null }],
    ["by set", { token: { set: null } }],
  ])("is no name for the row of an update that clears it: %s", (_name, data) => {
    for (const one of [target, guess]) {
      const cleared = change({ ...data, seat: 7 });
      expect(triedUpdate(one, { token: "t-1" }, cleared, undefined, { unique: true })).toEqual([]);
    }
  });

  it("is none when one of two columns is cleared", () => {
    expect(namesOfRow(target, { chatId_userId: pair }, { userId: null })).toEqual([]);
    expect(namesOfRow(target, { chatId_userId: { ...pair, userId: null } }, {})).toEqual([]);
  });

  it("isn't taken for the key among others, and stays what a guard says of the row", () => {
    const where = { token: "t-1", role: null };
    for (const one of [target, guess]) {
      expect(triedDelete(one, where, undefined)).toMatchObject([
        { id: nameOfKey({ token: "t-1" }), before: { role: null } },
      ]);
      expect(namesOfRow(one, { token: null }, {})).toEqual([]);
    }
    expect(triedDelete(target, { token: null, chatId_userId: pair }, undefined)).toMatchObject([
      { id: nameOfKey(pair) },
    ]);
  });

  it("doesn't matter when the row is known by its id", () => {
    const cleared = change({ token: null });
    expect(triedUpdate(target, { id: "m-1" }, cleared, undefined, { unique: true })).toMatchObject([
      { id: "m-1" },
    ]);
  });
});

describe("a column that the schema doesn't call unique", () => {
  const target = { ...member, keys: known };

  it.each([
    ["beside a key that is null", { token: null, role: "Read" }],
    ["beside one that the schema doesn't show", { token: null, secondUnique: "x" }],
    ["beside a list of conditions", { AND: [{ token: "t-1" }], role: "Read" }],
    ["alone", { role: "Read" }],
  ])("is no name for a row: %s", (_name, where) => {
    expect(triedDelete(target, where, undefined)).toEqual([]);
    expect(namesOfRow(target, where, {})).toEqual([]);
  });

  it("leaves it to one that is", () => {
    const two = parsePrismaSchema(`
      model Member {
        id           String  @id
        token        String? @unique
        secondUnique String? @unique
      }
    `).keys("member");
    const where = { token: null, secondUnique: "x" };
    const name = nameOfKey({ secondUnique: "x" });
    expect(namesOfRow({ ...member, keys: two }, where, {})).toEqual([name]);
    expect(triedDelete({ ...member, keys: two }, where, undefined)).toMatchObject([{ id: name }]);
  });
});

describe("without the schema", () => {
  const guess = (where: unknown) => {
    const [write] = triedDelete({ ...member, keys: undefined }, where, undefined);
    return write?.id;
  };

  it("a key is known by its name, or by being all there is", () => {
    expect(guess({ chatId_userId: pair })).toBe(nameOfKey(pair));
    expect(guess({ chatId_userId: pair, role: "Read" })).toBe(nameOfKey(pair));
    expect(guess({ chatId_userId: pair, chat: { ownerId: "ada", isOpen: true } })).toBe(
      nameOfKey(pair),
    );
    expect(guess({ place })).toBe(nameOfKey(place));
  });

  it("one of the columns is the key when nothing else can be", () => {
    expect(guess({ token: "t-1" })).toBe(nameOfKey({ token: "t-1" }));
    expect(guess({ token: "t-1", role: { not: "Admin" } })).toBe(nameOfKey({ token: "t-1" }));
    expect(guess({ token: "t-1", role: "Read" })).toBe(nameOfKey({ token: "t-1", role: "Read" }));
  });

  it("no key is made up of a filter, nor when it could be either of two", () => {
    expect(guess({ token: { contains: "t" } })).toBeUndefined();
    expect(guess({ place, role: "Read" })).toBeUndefined();
    expect(guess({ token: "t-1", chat: { ownerId: "ada", isOpen: true } })).toBeUndefined();
    expect(guess({ AND: [{ token: "t-1" }], role: "Read" })).toBeUndefined();
    expect(guess("nonsense")).toBeUndefined();
  });
});
