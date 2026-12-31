// The one spelling of an address (`addresses.ts`). Whom it leads to is in
// `users.test.ts`, on a database, and in `grants.test.ts`.

import { describe, expect, it } from "vitest";
import { plainAddress, verifiedAddress } from "./addresses";

describe("plainAddress", () => {
  it("has small letters, and no spaces around it", () => {
    expect(plainAddress("  Ada.Lovelace@Example.COM\n")).toBe("ada.lovelace@example.com");
    expect(plainAddress("ada@BÜCHER.example")).toBe("ada@bücher.example");
    expect(plainAddress("ada@example.com")).toBe("ada@example.com");
    expect(plainAddress(" \t\n")).toBe("");
  });

  it("makes a plain letter of no other character", () => {
    // `toLowerCase` does: the small letter of the Kelvin sign is a `k`
    expect("\u{212A}ate".toLowerCase()).toBe("kate");
    const plain: string[] = [];
    for (let code = 0x80; code <= 0x10_ffff; code += 1) {
      if (/^[ -~]+$/u.test(plainAddress(String.fromCodePoint(code)))) {
        plain.push(code.toString(16));
      }
    }
    expect(plain).toEqual([]);
    expect(plainAddress("\u{212A}ATE@Example.com")).toBe("\u{212A}ate@example.com");
  });
});

describe("verifiedAddress", () => {
  const of = (email: unknown, emailVerified: unknown) =>
    verifiedAddress({ email, emailVerified } as Parameters<typeof verifiedAddress>[0]);

  it("is the address that a provider has verified, as it's stored", () => {
    expect(of("ada@example.com", true)).toBe("ada@example.com");
    expect(of(" Ada@Example.com ", true)).toBe("ada@example.com");
  });

  it("is none without an address, whatever the provider says of it", () => {
    for (const nothing of [undefined, null, "", "  ", "\n", 7, { not: "" }, ["ada@example.com"]]) {
      expect(of(nothing, true)).toBeNull();
    }
  });

  it("is none when the provider says anything but `true`", () => {
    for (const said of [false, "true", "false", 1, null, undefined]) {
      expect(of("ada@example.com", said)).toBeNull();
    }
  });
});
