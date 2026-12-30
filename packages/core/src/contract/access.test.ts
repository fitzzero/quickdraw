// The levels of rights, as an app takes them from the root entry.

import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { ACCESS_LEVELS, isAccessLevel, type AccessLevel } from "../index";

describe("the access levels", () => {
  it("are four, lowest first, and nobody changes the list", () => {
    expect(ACCESS_LEVELS).toEqual(["Public", "Read", "Moderate", "Admin"]);
    expect(Object.isFrozen(ACCESS_LEVELS)).toBe(true);
  });

  it("make an enum that knows its words", () => {
    const level = z.enum(ACCESS_LEVELS);
    expectTypeOf<z.infer<typeof level>>().toEqualTypeOf<AccessLevel>();
    expectTypeOf<AccessLevel>().toEqualTypeOf<"Public" | "Read" | "Moderate" | "Admin">();
    expect(level.safeParse("Read").success).toBe(true);
    expect(level.safeParse("Owner").success).toBe(false);
  });

  it("isAccessLevel knows them from anything else", () => {
    expect(ACCESS_LEVELS.every(isAccessLevel)).toBe(true);
    for (const other of ["read", "", "Owner", null, undefined, 1, ["Read"]]) {
      expect(isAccessLevel(other)).toBe(false);
    }
  });
});
