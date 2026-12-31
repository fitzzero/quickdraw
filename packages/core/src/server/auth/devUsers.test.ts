// The sign-ins for development over the table `User` (`devUsers.ts`).

import { describe, expect, it, vi } from "vitest";
import { withSchemaText } from "../../prisma/__tests__/withSchemaText";
import { people } from "./__tests__/people";
import { listDemoUsers, prismaDevCredentials } from "./devUsers";

const at = people();

describe("listDemoUsers", () => {
  it("offers the first twenty users, as they came", async () => {
    // Backwards by their ids, so it's the time that says who was first
    await at.h().prisma.user.createMany({
      data: Array.from({ length: 21 }, (_, index) => ({
        id: `id-${String(99 - index)}`,
        email: `${index}@example.com`,
        name: index === 0 ? null : `User ${index}`,
        image: index === 1 ? "https://example.com/1.png" : null,
        createdAt: new Date(1_700_000_000_000 + index * 1000),
      })),
    });
    const users = await listDemoUsers(at.h().prisma);
    expect(users).toHaveLength(20);
    expect(users.slice(0, 2)).toEqual([
      // Whoever has no name is shown by their address
      { id: "id-99", email: "0@example.com", name: "0@example.com", picture: null },
      { id: "id-98", email: "1@example.com", name: "User 1", picture: "https://example.com/1.png" },
    ]);
    expect(users[19]).toMatchObject({ name: "User 19" });
  });

  it("goes by the id where `User` has no `createdAt`", async () => {
    await at.h().prisma.user.createMany({
      data: ["b", "a", "c"].map((id, index) => ({
        id,
        email: `${id}@example.com`,
        createdAt: new Date(1_700_000_000_000 + index * 1000),
      })),
    });
    const undated = withSchemaText(at.h().prisma, (text) =>
      text.replaceAll(/^\s*createdAt\s.*$/gmu, ""),
    );
    expect((await listDemoUsers(undated)).map(({ id }) => id)).toEqual(["a", "b", "c"]);
    expect((await listDemoUsers(at.h().prisma)).map(({ id }) => id)).toEqual(["b", "a", "c"]);
  });

  it("leaves out whoever has no address, by which the demo signs them in", async () => {
    const rows = [
      { id: "1", email: null, name: "No address", image: null },
      { id: "2", email: "bo@example.com", name: "Bo", image: null },
    ];
    const prisma = { user: { findMany: async () => rows } } as never;
    expect(await listDemoUsers(prisma)).toEqual([
      { id: "2", email: "bo@example.com", name: "Bo", picture: null },
    ]);
  });
});

describe("prismaDevCredentials", () => {
  it("lets a socket be a user there is, and nobody else", async () => {
    const { prisma } = at.h();
    const { id } = await prisma.user.create({ data: { email: "ada@example.com" } });
    const loadPrincipal = vi.fn((userId: string) => ({ userId, kind: "user", team: "red" }));
    const own = prismaDevCredentials(prisma, loadPrincipal);
    expect(await prismaDevCredentials(prisma)(id)).toEqual({ userId: id, kind: "user" });
    expect(await own(id)).toEqual({ userId: id, kind: "user", team: "red" });
    loadPrincipal.mockClear();
    expect(await prismaDevCredentials(prisma)("nobody")).toBeNull();
    expect(await own("nobody")).toBeNull();
    expect(loadPrincipal).not.toHaveBeenCalled();
  });
});
