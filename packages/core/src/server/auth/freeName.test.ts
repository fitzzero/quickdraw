// A name for somebody new when somebody else has it already (`freeName.ts`),
// on a database. The tests of the five names were in the quickdraw template
// (`apps/api/src/__tests__/services/auth.int.test.ts`).

import { describe, expect, it, vi } from "vitest";
import { createHarness } from "../../prisma/__tests__/harness";
import { withSchemaText } from "../../prisma/__tests__/withSchemaText";
import { people, profileOf } from "./__tests__/people";
import { withFreeName } from "./freeName";
import { upsertOAuthUser } from "./users";

const at = people();

const TAGGED = /^Alex#[1-9]\d{3}$/u;

async function createUser(name: string, email = `${name}@example.com`): Promise<string> {
  await at.h().prisma.user.create({ data: { name, email } });
  return name;
}

/** The names that are tried when somebody else takes the first `taken` of them a moment before. */
async function tryNames(requested: string, taken: number) {
  const tried: string[] = [];
  const result = await withFreeName(at.h().prisma, requested, async (name) => {
    tried.push(name);
    if (tried.length <= taken) {
      await createUser(name, `${name}@elsewhere.example.com`);
    }
    return await createUser(name);
  }).catch((error: unknown) => error);
  return { tried, result };
}

describe("withFreeName", () => {
  it("takes the name as it's asked for while nobody has it", async () => {
    expect(await tryNames("Alex", 0)).toEqual({ tried: ["Alex"], result: "Alex" });
  });

  it("puts four digits behind it when somebody has it", async () => {
    const { tried, result } = await tryNames("Alex", 1);
    expect(tried).toEqual(["Alex", expect.stringMatching(TAGGED)]);
    expect(result).toBe(tried[1]);
  });

  it("tries five names in all, and then says that they are taken", async () => {
    const fifth = await tryNames("Alex", 4);
    expect(fifth.tried).toHaveLength(5);
    expect(fifth.result).toBe(fifth.tried[4]);

    const none = await tryNames("Kim", 5);
    expect(none.tried).toHaveLength(5);
    expect(new Set(none.tried).size).toBe(5);
    expect(none.result).toMatchObject({ code: "CONFLICT", message: "name_taken" });
  });

  it("throws what else is taken as it is, after one try", async () => {
    await createUser("Somebody", "alex@example.com");
    const create = vi.fn((name: string) => createUser(name, "alex@example.com"));
    const { prisma } = at.h();
    await expect(withFreeName(prisma, "Alex", create)).rejects.toMatchObject({ code: "P2002" });
    expect(create).toHaveBeenCalledOnce();
  });

  it("throws whatever else goes wrong as it is, after one try", async () => {
    await createUser("Alex");
    const create = vi.fn(() => {
      throw new Error("the line broke");
    });
    await expect(withFreeName(at.h().prisma, "Alex", create)).rejects.toThrow("the line broke");
    expect(create).toHaveBeenCalledOnce();
  });

  it("takes names to be unique when the client has no schema to read", async () => {
    await createUser("Alex");
    const blank = withSchemaText(at.h().prisma, () => "");
    expect(await withFreeName(blank, "Alex", createUser)).toMatch(TAGGED);
  });
});

describe("in an app whose names aren't unique", () => {
  const namesRepeat = (text: string): string => {
    const changed = text.replace(/(name\s+String\?)\s+@unique/, "$1");
    expect(changed).not.toBe(text);
    return changed;
  };

  it("runs once, and whatever is refused isn't the name", async () => {
    await createUser("Alex");
    const client = withSchemaText(at.h().prisma, namesRepeat);
    const find = vi.spyOn(at.h().prisma.user, "findFirst");
    const create = vi.fn((name: string) => createUser(name));
    await expect(withFreeName(client, "Alex", create)).rejects.toMatchObject({ code: "P2002" });
    expect(create.mock.calls).toEqual([["Alex"]]);
    expect(find).not.toHaveBeenCalled();
    find.mockRestore();
  });

  it("two of one name sign in, both by that name", async () => {
    const h = await createHarness();
    try {
      await h.prisma.$executeRawUnsafe('DROP INDEX "User_name_key"');
      const db = withSchemaText(h.db, namesRepeat);
      for (const id of ["one", "two"]) {
        const alex = profileOf(id, `${id}@example.com`, true, { name: "Alex" });
        await h.inUnit(() => upsertOAuthUser(db, alex, "google", { logger: at.logger() }));
      }
      const names = await h.prisma.user.findMany({ select: { name: true } });
      expect(names).toEqual([{ name: "Alex" }, { name: "Alex" }]);
    } finally {
      await h.close();
    }
  }, 60_000);
});
