// What somebody may do in each service (`grants.ts`), and who is an
// administrator on the first day. The rules about `ADMIN_EMAILS` were in the
// quickdraw template (`apps/api/src/__tests__/services/auth.int.test.ts`),
// where a review gave them their name (ADMIN-SQUAT).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceGrants } from "../types";
import { people, profileOf } from "./__tests__/people";
import { createGrantsLoader, defaultServiceAccess } from "./grants";

const at = people();

const SERVICES = ["userService", "chatService", "docService"];
const EVERYTHING = { userService: "Admin", chatService: "Admin", docService: "Admin" };
const DEFAULTS = { userService: "Read" };

beforeEach(() => {
  vi.stubEnv("SERVICE_DEFAULT_ACCESS", "userService:Read");
  vi.stubEnv("ADMIN_EMAILS", undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const grantsOf = async (userId: string, services = SERVICES): Promise<ServiceGrants> =>
  await createGrantsLoader({
    prisma: at.h().prisma,
    serviceNames: () => services,
    logger: at.logger(),
  })(userId);

/** The id of somebody who has these grants on their row. */
async function userWith(
  email: string,
  serviceAccess?: unknown,
  emailVerified = false,
): Promise<string> {
  const row = { email, emailVerified, serviceAccess: serviceAccess as object | undefined };
  const { id } = await at.h().prisma.user.create({ data: row, select: { id: true } });
  return id;
}

async function storedOf(id: string): Promise<unknown> {
  const { serviceAccess } = await at.h().prisma.user.findUniqueOrThrow({ where: { id } });
  return serviceAccess;
}

describe("defaultServiceAccess", () => {
  it("reads each service's level, and passes over what is none", () => {
    expect(
      defaultServiceAccess({
        SERVICE_DEFAULT_ACCESS: "userService:Read, chatService:Moderate,:Read,docService:read,x",
      }),
    ).toEqual({ userService: "Read", chatService: "Moderate" });
    expect(defaultServiceAccess({})).toEqual({});
  });
});

describe("somebody's grants", () => {
  it("are those on their row, over what everybody has", async () => {
    const ada = await userWith("ada@example.com", { chatService: "Moderate" });
    const bo = await userWith("bo@example.com", { userService: "Admin" });
    const cy = await userWith("cy@example.com");
    expect(await grantsOf(ada)).toEqual({ userService: "Read", chatService: "Moderate" });
    expect(await grantsOf(bo)).toEqual({ userService: "Admin" });
    expect(await grantsOf(cy)).toEqual(DEFAULTS);
    // A session can outlive its user, for a moment
    expect(await grantsOf("nobody")).toEqual(DEFAULTS);
  });

  it("pass over what is no level", async () => {
    const odd = { userService: "root", chatService: 3, docService: "admin", other: null };
    expect(await grantsOf(await userWith("odd@example.com", odd))).toEqual(DEFAULTS);
    for (const [index, stored] of [["Admin"], "Admin", 7].entries()) {
      expect(await grantsOf(await userWith(`${index}@example.com`, stored))).toEqual(DEFAULTS);
    }
  });

  it("follow the settings as they are when somebody asks", async () => {
    const id = await userWith("ada@example.com");
    const load = createGrantsLoader({ prisma: at.h().prisma, serviceNames: () => SERVICES });
    vi.stubEnv("SERVICE_DEFAULT_ACCESS", "docService:Public");
    expect(await load(id)).toEqual({ docService: "Public" });
    vi.stubEnv("SERVICE_DEFAULT_ACCESS", undefined);
    expect(await load(id)).toEqual({});
  });
});

describe("ADMIN_EMAILS", () => {
  it("gives whoever has the address Admin in every service, stored on their row", async () => {
    vi.stubEnv("ADMIN_EMAILS", " ops@example.com,, Boss@Example.com ,");
    const boss = await userWith("boss@EXAMPLE.com", { chatService: "Read" }, true);
    const other = await userWith("other@example.com", undefined, true);
    expect(await grantsOf(boss)).toEqual(EVERYTHING);
    expect(await storedOf(boss)).toEqual(EVERYTHING);
    expect(await grantsOf(other)).toEqual(DEFAULTS);
    expect(at.logger().entries).toEqual([
      {
        level: "info",
        message: "ADMIN_EMAILS: Admin in every service",
        meta: { category: "quickdraw.auth", userId: boss, services: SERVICES },
      },
    ]);
  });

  it("finds somebody whose row has the address in other letters, once it's verified", async () => {
    vi.stubEnv("ADMIN_EMAILS", "boss@example.com");
    // As the app stored it before it asked who had verified it
    const { id } = await at.h().prisma.user.create({
      data: {
        email: "Boss@Example.com",
        accounts: { create: { provider: "google", providerAccountId: "google-boss" } },
      },
    });
    expect(await grantsOf(id)).toEqual(DEFAULTS);
    await at.signIn(profileOf("google-boss", "Boss@Example.com", true), "google");
    expect(await grantsOf(id)).toEqual(EVERYTHING);
  });

  it("takes no address for another one that only looks the same", async () => {
    vi.stubEnv("ADMIN_EMAILS", "kate@example.com");
    // `toLowerCase` makes a `k` of the Kelvin sign
    const kelvin = await userWith("\u{212A}ate@example.com", undefined, true);
    expect(await grantsOf(kelvin)).toEqual(DEFAULTS);
    expect(await grantsOf(await userWith(" Kate@example.com", undefined, true))).toEqual(
      EVERYTHING,
    );
  });

  it("writes the row once, and once more for a service that the app got since", async () => {
    vi.stubEnv("ADMIN_EMAILS", "boss@example.com");
    const boss = await userWith("boss@example.com", undefined, true);
    const update = vi.spyOn(at.h().prisma.user, "update");
    await grantsOf(boss);
    await grantsOf(boss);
    expect(update).toHaveBeenCalledTimes(1);
    const more = [...SERVICES, "newService"];
    expect(await grantsOf(boss, more)).toEqual({ ...EVERYTHING, newService: "Admin" });
    expect(await storedOf(boss)).toEqual({ ...EVERYTHING, newService: "Admin" });
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("keeps a right for a service that this server doesn't have", async () => {
    vi.stubEnv("ADMIN_EMAILS", "boss@example.com");
    const stored = { retiredService: "Moderate", broken: "Owner" };
    const boss = await userWith("boss@example.com", stored, true);
    const expected = { ...EVERYTHING, retiredService: "Moderate" };
    expect(await grantsOf(boss)).toEqual(expected);
    expect(await storedOf(boss)).toEqual(expected);
  });

  it("takes nothing back when an address leaves it", async () => {
    vi.stubEnv("ADMIN_EMAILS", "boss@example.com");
    const boss = await userWith("boss@example.com", undefined, true);
    await grantsOf(boss);
    vi.stubEnv("ADMIN_EMAILS", "");
    expect(await grantsOf(boss)).toEqual(EVERYTHING);
  });

  it("gives an address that nobody has verified the defaults, and not what its row says (ADMIN-SQUAT)", async () => {
    // Somebody typed it in, at a time when the app didn't ask who had verified it
    vi.stubEnv("ADMIN_EMAILS", "boss@example.com");
    const squatter = await userWith("boss@example.com", EVERYTHING, false);
    expect(await grantsOf(squatter)).toEqual(DEFAULTS);
    expect(await storedOf(squatter)).toEqual(EVERYTHING);
    expect(at.logger().entries).toEqual([
      {
        level: "warn",
        message: "Nobody has verified this address of ADMIN_EMAILS: default grants only",
        meta: { category: "quickdraw.auth", userId: squatter },
      },
    ]);
  });

  it("makes no administrator of whoever types the address in at a provider (ADMIN-SQUAT)", async () => {
    vi.stubEnv("ADMIN_EMAILS", "boss@example.com,mallory@discord.local");
    const signedIn = async (id: string, isVerified: boolean, provider: string) =>
      await at.signedIn(profileOf(id, "boss@example.com", isVerified), provider);
    const squatter = await signedIn("mallory", false, "discord");
    // Their placeholder isn't verified either, for whoever puts one into the setting
    expect(squatter.email).toBe("mallory@discord.local");
    expect(await grantsOf(squatter.id)).toEqual(DEFAULTS);

    const boss = await signedIn("google-boss", true, "google");
    expect(boss.id).not.toBe(squatter.id);
    expect(await grantsOf(boss.id)).toEqual(EVERYTHING);
    expect(await grantsOf(squatter.id)).toEqual(DEFAULTS);
  });
});
