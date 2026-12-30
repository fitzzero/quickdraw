// `isTaken` on a database: Prisma's own error for a value that another row
// has, the `CONFLICT` that a call through `ctx.services` makes of it, and
// what is neither.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { PrismaClient } from "../../test/prisma/setup";
import { defineContract, mutation, QuickdrawError } from "../index";
import { initQuickdraw, type Principal } from "../server/index";
import { createHarness, type Harness } from "./__tests__/harness";
import { isTaken } from "./index";

const input = z.object({ email: z.string() });
const users = defineContract("userService", {
  methods: {
    add: mutation({ input, output: z.null() }),
    refuse: mutation({ input, output: z.null() }),
  },
});
const invites = defineContract("inviteService", {
  methods: {
    invite: mutation({
      input: input.extend({ through: z.enum(["add", "refuse"]) }),
      output: z.object({ taken: z.boolean(), code: z.string() }).nullable(),
    }),
  },
});

const contracts = { userService: users, inviteService: invites };
const qd = initQuickdraw<{
  db: PrismaClient;
  principal: Principal;
  contracts: typeof contracts;
}>();

const userService = qd.defineService(users, {
  model: "user",
  methods: {
    add: {
      access: "authenticated",
      handler: async ({ input: { email }, db }) => {
        await db.user.create({ data: { email, name: "Ada" } });
        return null;
      },
    },
    refuse: {
      access: "authenticated",
      handler: () => {
        throw new QuickdrawError("CONFLICT", "Not now");
      },
    },
  },
});
const inviteService = qd.defineService(invites, {
  methods: {
    invite: {
      access: "authenticated",
      handler: async ({ input: { email, through }, ctx }) => {
        try {
          await ctx.services.userService[through]({ email });
          return null;
        } catch (error) {
          return { taken: isTaken(error), code: (error as QuickdrawError).code };
        }
      },
    },
  },
});

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
}, 60_000);

afterAll(async () => {
  await h.close();
});

beforeEach(async () => {
  await h.database.reset();
});

const failureOf = async (work: Promise<unknown>): Promise<unknown> =>
  await work.then(
    () => undefined,
    (error: unknown) => error,
  );

describe("isTaken", () => {
  it("is true for a value that another row has, with the tracked client and without", async () => {
    const data = { email: "ada@example.com", name: "Ada" };
    await h.prisma.user.create({ data });
    expect(isTaken(await failureOf(h.prisma.user.create({ data })))).toBe(true);
    expect(isTaken(await failureOf(h.inUnit(() => h.db.user.create({ data }))))).toBe(true);
  });

  it("is false for a row that isn't there, and for anything else", async () => {
    const missing = await failureOf(
      h.prisma.user.update({ where: { id: "missing" }, data: { name: "Bo" } }),
    );
    expect(missing).toMatchObject({ code: "P2025" });
    expect(isTaken(missing)).toBe(false);
    for (const other of [undefined, null, "P2002", { code: "P2002" }, new Error("P2002")]) {
      expect(isTaken(other)).toBe(false);
    }
    expect(isTaken(new QuickdrawError("CONFLICT", "Not now"))).toBe(false);
  });

  it("knows it from another service's method, and not a CONFLICT that this one throws itself", async () => {
    const { inviteService: caller } = qd
      .createDispatcher({ services: [userService, inviteService], db: h.db, logger: h.logger })
      .caller({ userId: "alice" });
    const email = "ada@example.com";
    expect(await caller.invite({ email, through: "add" })).toBeNull();
    expect(await caller.invite({ email, through: "add" })).toEqual({
      taken: true,
      code: "CONFLICT",
    });
    expect(await caller.invite({ email, through: "refuse" })).toEqual({
      taken: false,
      code: "CONFLICT",
    });
  });
});
