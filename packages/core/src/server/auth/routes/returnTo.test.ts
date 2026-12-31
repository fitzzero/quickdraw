// The page a sign-in returns to: what of an address is kept, and what is refused.

import { describe, expect, it } from "vitest";
import { originAllowlist } from "./origins";
import { parseReturnTo, safeReturnPath } from "./returnTo";

const WEB = "http://localhost:3000";
const origins = originAllowlist([WEB, /^https:\/\/[a-z]+\.preview\.test$/], "test");

describe("parseReturnTo", () => {
  it("keeps a page's path, query and hash", () => {
    expect(parseReturnTo(`${WEB}/chats/abc?tab=files#msg-4`, origins)).toEqual({
      origin: WEB,
      returnPath: "/chats/abc?tab=files#msg-4",
    });
    expect(parseReturnTo(`${WEB}/`, origins)).toEqual({ origin: WEB, returnPath: "/" });
    expect(parseReturnTo("https://pr.preview.test/a", origins)).toEqual({
      origin: "https://pr.preview.test",
      returnPath: "/a",
    });
  });

  it("has no page for an origin alone, nor for one that is too long", () => {
    expect(parseReturnTo(WEB, origins)).toEqual({ origin: WEB });
    expect(parseReturnTo("HTTP://LOCALHOST:3000", origins)).toEqual({ origin: WEB });
    expect(parseReturnTo(`${WEB}/${"a".repeat(2048)}`, origins)).toEqual({ origin: WEB });
    // What is not ASCII gets longer in an address
    expect(parseReturnTo(`${WEB}/${"é".repeat(400)}`, origins)).toEqual({ origin: WEB });
  });

  it.each([
    "",
    "/chats",
    "//evil.test",
    "/\\evil.test",
    "https://evil.test/chats",
    "javascript:alert(1)",
    "data:text/html,hello",
    "blob:http://localhost:3000/1",
    "ftp://localhost:3000/chats",
    "http://evil@localhost:3000/chats",
    "http://localhost:3000@evil.test/chats",
    `${WEB}//evil.test`,
    `${WEB}/..//evil.test`,
    `${WEB}/\\evil.test`,
    `${WEB}/a\\b`,
    `${WEB}/a\rb`,
    `${WEB}/a?b=\n`,
    `${WEB}/a#\0`,
    `${WEB}/\t/evil.test`,
    `${WEB}/${"a".repeat(65_536)}`,
  ])("refuses %j", (raw) => {
    expect(parseReturnTo(raw, origins)).toBeNull();
  });
});

describe("safeReturnPath", () => {
  it.each(["/", "/chats/abc?tab=files#msg-4", "/a?next=https://evil.test", "/a//b"])(
    "lets %j through",
    (path) => {
      expect(safeReturnPath(path, WEB)).toBe(path);
    },
  );

  it.each([
    undefined,
    7,
    "",
    "chats",
    "?tab=files",
    "https://evil.test",
    "//evil.test",
    "/\\evil.test",
    "\\\\evil.test",
    "/a?b=\\",
    "/\t/evil.test",
    "/a\r\nb",
    "/a\u007f",
    `/${"a".repeat(2048)}`,
  ])("refuses %j", (path) => {
    expect(safeReturnPath(path, WEB)).toBeUndefined();
  });
});
