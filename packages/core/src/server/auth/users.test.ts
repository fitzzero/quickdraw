// Whom a sign-in leads to, on a database: `upsertOAuthUser` through the tracked
// client, in a unit of work, as the auth routes call it. The rules that keep
// the wrong person out were in the quickdraw template
// (`apps/api/src/__tests__/services/auth.int.test.ts`), and have their names
// from the review that asked for them (PRE-HIJACK, ADMIN-SQUAT).

import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decrypt, isEncrypted } from "../utils/encryption";
import { people, profileOf, type Profile } from "./__tests__/people";
import { upsertOAuthUser } from "./users";

const at = people();

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("an address that nobody has verified", () => {
  it("is never stored: whoever typed it in gets a placeholder", async () => {
    const signedIn = await at.signedIn(
      profileOf("discord-42", "victim@example.com", false),
      "discord",
    );
    expect(signedIn).toMatchObject({ email: "discord-42@discord.local", emailVerified: false });
    const nameless = await at.signedIn(profileOf("7", null, false), "github");
    expect(nameless).toMatchObject({ email: "7@github.local", emailVerified: false });
  });

  it("keeps no place for its owner, who signs in as themselves later (PRE-HIJACK)", async () => {
    const attacker = await at.signedIn(
      profileOf("discord-mallory", "victim@example.com", false),
      "discord",
    );
    const victim = await at.signedIn(
      profileOf("google-victim", "victim@example.com", true),
      "google",
    );
    expect(victim.id).not.toBe(attacker.id);
    expect(victim).toMatchObject({ email: "victim@example.com", emailVerified: true });
    expect(victim.providers).toEqual(["google"]);
    expect((await at.person(attacker.id)).providers).toEqual(["discord"]);
  });

  it("leads to nobody who has it", async () => {
    const { id } = await at.h().prisma.user.create({ data: { email: "taken@example.com" } });
    const signedIn = await at.signedIn(
      profileOf("discord-42", "taken@example.com", false),
      "discord",
    );
    expect(signedIn).toMatchObject({ email: "discord-42@discord.local" });
    expect(signedIn.id).not.toBe(id);
    expect((await at.person(id)).providers).toEqual([]);
  });

  it("stays unverified when a provider says anything but `true`", async () => {
    // AWS Cognito, for one, writes "false", which is no empty text
    for (const [index, emailVerified] of ["false", "true", 1, undefined, null].entries()) {
      const profile = profileOf(`odd-${index}`, "odd@example.com", emailVerified as never);
      expect(await at.signedIn(profile, "cognito")).toMatchObject({
        email: `odd-${index}@cognito.local`,
        emailVerified: false,
      });
    }
  });
});

describe("a provider that calls an address verified and has none", () => {
  it("has verified nothing, at the first sign-in and at each one after it", async () => {
    for (const [index, email] of [undefined, null, "", { not: "" }].entries()) {
      const nobodys = profileOf(`none-${index}`, email as string | null, true);
      const first = await at.signedIn(nobodys, "custom");
      expect(first).toMatchObject({ email: `none-${index}@custom.local`, emailVerified: false });
      expect(await at.signedIn(nobodys, "custom")).toEqual(first);
    }
  });
});

describe("a verified address", () => {
  it("is refused the user of somebody who may only have typed it in (PRE-HIJACK)", async () => {
    // The row as an app may have it from a time when any address was stored
    const { id } = await at.h().prisma.user.create({
      data: {
        email: "victim@example.com",
        accounts: { create: { provider: "discord", providerAccountId: "discord-mallory" } },
      },
    });
    const before = await at.person(id);
    const profile = profileOf("google-victim", "victim@example.com", true);
    expect(await at.signInTold(profile, "google")).toEqual({ id: null, writes: [] });
    expect(await at.person(id)).toEqual(before);
    expect(await at.counts()).toMatchObject({ users: 1, accounts: 1 });
    expect(at.logger().at("warn")).toEqual([
      expect.objectContaining({
        message: expect.stringMatching(/^Refused a sign-in: another account signs in/),
        meta: { category: "quickdraw.auth", provider: "google", userId: id },
      }),
    ]);
  });

  it("leads to somebody who was there before, with no account yet (seeded, or invited)", async () => {
    const { id } = await at.h().prisma.user.create({
      data: { email: "invited@example.com", name: "Ivy" },
    });
    const profile = profileOf("google-ivy", "invited@example.com", true, { name: "Ivy Chen" });
    const { id: signedIn, writes } = await at.signInTold(profile, "google");
    expect(signedIn).toBe(id);
    expect(await at.person(id)).toMatchObject({
      emailVerified: true,
      name: "Ivy",
      providers: ["google"],
    });
    // Pages that show her hear of it
    expect(writes).toContainEqual(
      expect.objectContaining({
        model: "user",
        id,
        op: "update",
        fields: ["email", "emailVerified"],
      }),
    );
  });

  it("leads to the same user from a second provider that has verified it too", async () => {
    const first = await at.signedIn(profileOf("google-ada", "ada@example.com", true), "google");
    const second = await at.signedIn(profileOf("github-ada", "ada@example.com", true), "github");
    expect(second).toEqual({ ...first, providers: ["github", "google"] });
  });

  it("stores the account and the verification together, or neither", async () => {
    const { prisma, db } = at.h();
    const { id } = await prisma.user.create({ data: { email: "invited@example.com" } });
    const broken = new Proxy(db, {
      get: (target, name) =>
        name === "$transaction"
          ? (work: (tx: unknown) => Promise<unknown>) =>
              db.$transaction(async (tx) => {
                await work(tx);
                throw new Error("the line broke before the COMMIT");
              })
          : Reflect.get(target, name),
    });
    const profile = profileOf("google-ivy", "invited@example.com", true);
    await expect(upsertOAuthUser(broken, profile, "google")).rejects.toThrow("the line broke");
    expect(await at.person(id)).toMatchObject({ emailVerified: false, providers: [] });
  });
});

describe("somebody who has signed in before", () => {
  it("is the same user, whatever their address and their name are by now", async () => {
    const first = await at.signedIn(
      profileOf("google-ada", "ada@example.com", true, {
        name: "Ada",
        image: "https://example.com/1.png",
      }),
      "google",
    );
    const again = await at.signedIn(
      profileOf("google-ada", "ada@married.example.com", true, {
        name: "Ada Lovelace",
        image: "https://example.com/2.png",
      }),
      "google",
    );
    expect(again).toEqual(first);
    expect(await at.counts()).toMatchObject({ users: 1, accounts: 1 });
  });

  it("has their address verified once their provider verifies it", async () => {
    const { id } = await at.h().prisma.user.create({
      data: {
        email: "known@example.com",
        accounts: { create: { provider: "google", providerAccountId: "google-known" } },
      },
    });
    const signIn = (isVerified: boolean) =>
      at.signInTold(profileOf("google-known", "known@example.com", isVerified), "google");
    const updates = async (isVerified: boolean) =>
      (await signIn(isVerified)).writes.filter(({ model }) => model === "user");
    expect(await updates(false)).toEqual([]);
    expect(await at.person(id)).toMatchObject({ emailVerified: false });
    expect(await updates(true)).toEqual([
      expect.objectContaining({ id, op: "update", fields: ["email", "emailVerified"] }),
    ]);
    expect(await at.person(id)).toMatchObject({ emailVerified: true, email: "known@example.com" });
    // Once is enough
    expect(await updates(true)).toEqual([]);
    // And nothing makes it unverified again
    expect(await updates(false)).toEqual([]);
    expect(await at.person(id)).toMatchObject({ emailVerified: true });
  });

  it("gets their verified address in the place of the placeholder", async () => {
    const before = await at.signedIn(profileOf("later", "later@example.com", false), "discord");
    const after = await at.signedIn(profileOf("later", "later@example.com", true), "discord");
    expect(after).toEqual({ ...before, email: "later@example.com", emailVerified: true });
  });

  it("keeps the placeholder when somebody else has that address", async () => {
    const before = await at.signedIn(profileOf("later", null, false), "discord");
    const holder = await at.signedIn(profileOf("google-1", "later@example.com", true), "google");
    const after = await at.signedIn(profileOf("later", "later@example.com", true), "discord");
    expect(after).toEqual(before);
    expect(await at.person(holder.id)).toEqual(holder);
  });
});

describe("the tokens of a provider", () => {
  const accountOf = (providerAccountId: string) =>
    at.h().prisma.account.findUniqueOrThrow({
      where: { provider_providerAccountId: { provider: "discord", providerAccountId } },
    });
  const signInWith = (tokens: Profile["tokens"], providerAccountId = "first") =>
    at.signIn(profileOf(providerAccountId, null, false, { tokens }), "discord");

  it("are stored on the account they came from, not on another one of the user's", async () => {
    const second = {
      provider: "discord",
      providerAccountId: "second",
      accessToken: "second-access",
      refreshToken: "second-refresh",
      expiresAt: 1_700_000_000,
      tokenType: "Bearer",
      scope: "identify",
    };
    const first = {
      ...second,
      providerAccountId: "first",
      accessToken: "first-access",
      refreshToken: "first-refresh",
      tokenType: "old",
    };
    const { id } = await at.h().prisma.user.create({
      data: { email: "two@example.com", accounts: { create: [first, second] } },
    });

    // Without a refresh token and a scope: those that are stored stay
    expect(await signInWith({ access_token: "new-access", token_type: "Bearer" })).toBe(id);
    expect(await accountOf("first")).toMatchObject({
      accessToken: "new-access",
      refreshToken: "first-refresh",
      expiresAt: null,
      tokenType: "Bearer",
      scope: "identify",
    });
    await signInWith({
      access_token: "newer-access",
      refresh_token: "newer-refresh",
      token_type: "Bearer",
      scope: "identify email",
    });
    expect(await accountOf("first")).toMatchObject({
      accessToken: "newer-access",
      refreshToken: "newer-refresh",
      scope: "identify email",
    });
    expect(await accountOf("second")).toMatchObject(second);
  });

  it("are encrypted with ENCRYPTION_KEY, at the first sign-in and at each one after it", async () => {
    vi.stubEnv("ENCRYPTION_KEY", randomBytes(32).toString("hex"));
    for (const turn of ["first", "second"]) {
      await signInWith({
        access_token: `${turn}-access`,
        refresh_token: `${turn}-refresh`,
        token_type: "Bearer",
      });
      const { accessToken, refreshToken } = await accountOf("first");
      const stored = [accessToken ?? "", refreshToken ?? ""];
      expect(stored.every(isEncrypted)).toBe(true);
      expect(stored.map(decrypt)).toEqual([`${turn}-access`, `${turn}-refresh`]);
    }
  });

  it.each(["development", "test"])("are stored as they are without a key in %s", async (env) => {
    vi.stubEnv("ENCRYPTION_KEY", "");
    vi.stubEnv("NODE_ENV", env);
    await signInWith({ access_token: "plain", refresh_token: "", token_type: "Bearer" });
    expect(await accountOf("first")).toMatchObject({ accessToken: "plain", refreshToken: null });
  });

  it.each(["production", "staging", undefined])(
    "sign nobody in without a key under NODE_ENV=%s",
    async (env) => {
      vi.stubEnv("ENCRYPTION_KEY", undefined);
      vi.stubEnv("NODE_ENV", env);
      const tokens = { access_token: "secret", token_type: "Bearer" };
      await expect(signInWith(tokens)).rejects.toThrow("ENCRYPTION_KEY must be set");
      expect(await at.counts()).toMatchObject({ users: 0, accounts: 0 });
    },
  );

  it("end when the provider says so, which some do in a text", async () => {
    vi.useFakeTimers({ now: new Date("2027-01-01T00:00:00Z"), toFake: ["Date"] });
    const now = Date.parse("2027-01-01T00:00:00Z") / 1000;
    const endOf = async (expires_in: unknown): Promise<number | null> => {
      const tokens = { access_token: "a", token_type: "Bearer", expires_in } as Profile["tokens"];
      await signInWith(tokens);
      return (await accountOf("first")).expiresAt;
    };
    expect(await endOf(3600)).toBe(now + 3600);
    expect(await endOf("3599")).toBe(now + 3599);
    // Twenty years are more than the column holds
    expect(await endOf(20 * 365 * 24 * 3600)).toBe(2_147_483_647);
    for (const nothing of [undefined, null, 0, "", "soon", -1]) {
      expect(await endOf(nothing)).toBeNull();
    }
  });
});

describe("the name and the picture of somebody new", () => {
  const alex = (providerAccountId: string, isVerified = true): Profile =>
    profileOf(providerAccountId, `${providerAccountId}@example.com`, isVerified, { name: "Alex" });

  it("is Alex#1234 for the second Alex, who is the same user from then on", async () => {
    const first = await at.signedIn(alex("google-alex"), "google");
    const second = await at.signedIn(alex("github-alex"), "github");
    const third = await at.signedIn(alex("discord-alex", false), "discord");
    expect(first.name).toBe("Alex");
    expect(second.name).toMatch(/^Alex#\d{4}$/u);
    expect(third.name).toMatch(/^Alex#\d{4}$/u);
    expect(new Set([first.id, second.id, third.id]).size).toBe(3);

    expect(await at.signedIn(alex("google-alex"), "google")).toEqual(first);
    expect(await at.signedIn(alex("github-alex"), "github")).toEqual(second);
    expect(await at.signedIn(alex("discord-alex", false), "discord")).toEqual(third);
  });

  it("is none when the provider has none", async () => {
    for (const [index, name] of [null, "", "  ", undefined].entries()) {
      const profile = profileOf(`${index}`, null, false, { name: name as string | null });
      expect((await at.signedIn(profile, "custom")).name).toBeNull();
    }
  });

  it("has a picture only over https", async () => {
    const pictureOf = async (id: string, image: string) =>
      (await at.signedIn(profileOf(id, null, false, { image }), "custom")).image;
    expect(await pictureOf("1", "https://example.com/a.png")).toBe("https://example.com/a.png");
    expect(await pictureOf("2", "javascript:alert(1)")).toBeNull();
    expect(await pictureOf("3", "http://example.com/a.png")).toBeNull();
  });
});

describe("two sign-ins in one moment", () => {
  const twice = async (one: [Profile, string], other: [Profile, string] = one) =>
    await Promise.all([at.signIn(...one), at.signIn(...other)]);

  it.each([
    ["verified", true],
    ["unverified", false],
  ])("of somebody new make one user (%s address)", async (_, isVerified) => {
    const alex = profileOf("google-alex", "alex@example.com", isVerified, { name: "Alex" });
    const [one, other] = await twice([alex, "google"]);
    expect(one).not.toBeNull();
    expect(other).toBe(one);
    expect(await at.counts()).toMatchObject({ users: 1, accounts: 1 });
    // Nobody had the name but they themselves
    expect((await at.person(one ?? "")).name).toBe("Alex");
  });

  it("with two providers make one user when both have verified the address", async () => {
    const [one, other] = await twice(
      [profileOf("google-alex", "alex@example.com", true, { name: "Alex" }), "google"],
      [profileOf("github-alex", "alex@example.com", true, { name: "Alex" }), "github"],
    );
    expect(other).toBe(one);
    expect((await at.person(one ?? "")).providers).toEqual(["github", "google"]);
  });

  it("of somebody who was invited lead to them both", async () => {
    const { id } = await at.h().prisma.user.create({ data: { email: "invited@example.com" } });
    const ivy = profileOf("google-ivy", "invited@example.com", true);
    expect(await twice([ivy, "google"])).toEqual([id, id]);
    expect(await at.counts()).toMatchObject({ users: 1, accounts: 1 });
  });
});

describe("what happens to a row while somebody signs in", () => {
  /** The tracked client, where `first` happens right before each call that `isIt` picks. */
  function interrupted(
    isIt: (call: string, args: unknown) => boolean,
    first: () => Promise<unknown>,
  ): ReturnType<typeof at.h>["db"] {
    const wrap = <T extends object>(target: T, path: string): T =>
      new Proxy(target, {
        get: (_, name) => {
          const value = Reflect.get(target, name) as unknown;
          const call = `${path}${String(name)}`;
          if (["user", "account"].includes(call)) {
            return wrap(value as object, `${call}.`);
          }
          return async (...args: unknown[]) => {
            if (isIt(call, args[0])) {
              await first();
            }
            return (await Reflect.apply(value as () => unknown, target, args)) as unknown;
          };
        },
      });
    return wrap(at.h().db, "");
  }

  const ivy = profileOf("google-ivy", "ivy@example.com", true);
  const signInOn = (db: ReturnType<typeof at.h>["db"]) =>
    upsertOAuthUser(db, ivy, "google", { logger: at.logger() });

  it("doesn't make a stranger of somebody whose other sign-in was faster", async () => {
    const { id } = await at.h().prisma.user.create({ data: { email: "ivy@example.com" } });
    // Both have read that nobody has verified the address. Then the other one stores its account
    const db = interrupted(
      (call, args) => call === "account.findFirst" && "userId" in (args as { where: object }).where,
      () => at.signIn(profileOf("github-ivy", "ivy@example.com", true), "github"),
    );
    expect(await signInOn(db)).toBe(id);
    expect(await at.person(id)).toMatchObject({
      emailVerified: true,
      providers: ["github", "google"],
    });
    expect(at.logger().at("warn")).toEqual([]);
  });

  it("is found at the third try, when the address was taken first and then the account", async () => {
    const faster = [
      () => at.signIn(profileOf("github-ivy", "ivy@example.com", true), "github"),
      () => at.signIn(ivy, "google"),
    ];
    const db = interrupted(
      (call) => call === "$transaction",
      async () => await faster.shift()?.(),
    );
    const id = await signInOn(db);
    expect(faster).toEqual([]);
    expect(await at.counts()).toMatchObject({ users: 1, accounts: 2 });
    expect((await at.person(id ?? "")).providers).toEqual(["github", "google"]);
  });

  /** Somebody gives themselves another address, as an app may let them. */
  const takeAddress = (id: string) => async () =>
    await at.h().prisma.user.update({
      where: { id },
      data: { email: "boss@example.com", emailVerified: false },
    });

  it("never verifies an address that they took in between", async () => {
    const { id } = await at.h().prisma.user.create({
      data: {
        email: "ivy@example.com",
        accounts: { create: { provider: "google", providerAccountId: "google-ivy" } },
      },
    });
    expect(await signInOn(interrupted((call) => call === "user.update", takeAddress(id)))).toBe(id);
    expect(await at.person(id)).toMatchObject({ email: "ivy@example.com", emailVerified: true });
  });

  it("never does so at their first sign-in either", async () => {
    const { id } = await at.h().prisma.user.create({ data: { email: "ivy@example.com" } });
    const db = interrupted((call) => call === "$transaction", takeAddress(id));
    expect(await signInOn(db)).toBe(id);
    expect(await at.person(id)).toMatchObject({ email: "ivy@example.com", emailVerified: true });
  });
});

describe("onNewUser", () => {
  const ada = profileOf("google-ada", "ada@example.com", true, { name: "Ada" });

  it("gives somebody new what they start with, and the pages hear of it", async () => {
    const seen: unknown[] = [];
    const { id, writes } = await at.signInTold(ada, "google", {
      onNewUser: async (user, tx) => {
        seen.push(user);
        // In the transaction that makes them, their account is there as well
        expect(await tx.account.count({ where: { userId: user.id } })).toBe(1);
        await tx.project.create({ data: { name: "My first list", ownerId: user.id } });
      },
    });
    expect(seen).toEqual([{ id }]);
    const lists = await at.h().prisma.project.findMany({ select: { name: true, ownerId: true } });
    expect(lists).toEqual([{ name: "My first list", ownerId: id }]);
    expect(writes.map(({ model, op }) => `${op} ${model}`)).toEqual(
      expect.arrayContaining(["create user", "create account", "create project"]),
    );
  });

  it("stores nothing of them when it fails", async () => {
    const onNewUser = vi.fn(async ({ id }: { id: string }, tx: ReturnType<typeof at.h>["db"]) => {
      await tx.project.create({ data: { name: "My first list", ownerId: id } });
      throw new Error("no such template");
    });
    await expect(at.signIn(ada, "google", { onNewUser })).rejects.toThrow("no such template");
    expect(onNewUser).toHaveBeenCalledOnce();
    expect(await at.counts()).toMatchObject({ users: 0, accounts: 0 });
    expect(await at.h().prisma.project.count()).toBe(0);
    // Once it's mended, they are somebody new still
    expect(await at.signedIn(ada, "google")).toMatchObject({ name: "Ada" });
  });

  it("isn't asked for somebody who was there before", async () => {
    const onNewUser = vi.fn();
    await at.h().prisma.user.create({ data: { email: "ada@example.com" } });
    await at.signIn(ada, "google", { onNewUser });
    await at.signIn(ada, "google", { onNewUser });
    await at.signIn(profileOf("github-ada", "ada@example.com", true), "github", { onNewUser });
    expect(onNewUser).not.toHaveBeenCalled();
  });

  it("runs once more for a name that was taken, and leaves nothing of the first try", async () => {
    await at.signIn(
      profileOf("google-other", "other@example.com", true, { name: "Ada" }),
      "google",
    );
    // It counts who gets a name, and the row of the first try never got that far
    const names: (string | null)[] = [];
    const { id } = await at.signedIn(ada, "google", {
      onNewUser: async (user, tx) => {
        const row = await tx.user.findUniqueOrThrow({ where: { id: user.id } });
        names.push(row.name);
      },
    });
    expect(names).toEqual([(await at.person(id)).name]);
    expect(names[0]).toMatch(/^Ada#\d{4}$/u);
  });
});

describe("whatever else goes wrong", () => {
  it("is thrown as it is, and stores nothing", async () => {
    // PostgreSQL stores no NUL: the account is refused after its user was written
    const tokens = { access_token: "nul\0", token_type: "Bearer" };
    const profile = profileOf("google-alex", "alex@example.com", true, { name: "Alex", tokens });
    const failed: unknown = await at.signIn(profile, "google").catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(Error);
    expect(failed).not.toMatchObject({ code: "P2002" });
    expect(await at.counts()).toMatchObject({ users: 0, accounts: 0 });
  });

  it("isn't somebody else: a profile without an id signs nobody in", async () => {
    // For Prisma, a filter by `undefined` is none, and finds the first one there is
    const first = await at.signedIn(profileOf("1", "ada@example.com", true), "custom");
    const tokens = { access_token: "stolen", token_type: "Bearer" };
    for (const id of [undefined, null, "", 1, {}]) {
      const profile = profileOf(id as string, "eve@example.com", true, { tokens });
      await expect(at.signIn(profile, "custom")).rejects.toThrow(TypeError);
      await expect(at.signIn(profileOf("1", null, false), id as string)).rejects.toThrow(TypeError);
    }
    expect(await at.person(first.id)).toEqual(first);
    const stored = await at.h().prisma.account.findMany({ select: { accessToken: true } });
    expect(stored).toEqual([{ accessToken: "access" }]);
  });

  it("logs no address, no name and no token", async () => {
    const tokens = { access_token: "secret-token", token_type: "Bearer" };
    const more = { name: "Ada Lovelace", tokens };
    await at.signIn(profileOf("g-1", "ada@example.com", true, more), "google");
    await at.signIn(profileOf("h-1", "ada@example.com", true, more), "github");
    await at.h().prisma.user.create({
      data: {
        email: "bo@example.com",
        accounts: { create: { provider: "discord", providerAccountId: "d-1" } },
      },
    });
    await at.signIn(profileOf("g-2", "bo@example.com", true, more), "google");
    const said = JSON.stringify(at.logger().entries);
    expect(at.logger().entries).toHaveLength(3);
    expect(said).not.toMatch(/example\.com|Lovelace|secret/);
  });
});
