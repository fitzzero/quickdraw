// Which addresses of a picture are taken: those over https, and nothing else.

import { describe, expect, it } from "vitest";
import { safeImageUrl } from "./safeImageUrl";

describe("safeImageUrl", () => {
  it.each([
    "https://lh3.googleusercontent.com/a/avatar=s96-c",
    "https://cdn.discordapp.com/avatars/1/2.png",
    "https://avatars.example.com/u/1?v=4&s=96",
  ])("takes %s as it is", (address) => {
    expect(safeImageUrl(address)).toBe(address);
  });

  it.each([
    "http://example.com/a.png",
    "javascript:alert(1)",
    " javascript:alert(1)",
    "java\nscript:alert(1)",
    "JavaScript:alert('https://example.com')",
    "data:image/png;base64,AAAA",
    "blob:https://example.com/1",
    "//example.com/a.png",
    "/a.png",
    "https:",
    "not a url",
    "",
    null,
    undefined,
  ])("refuses %j", (address) => {
    expect(safeImageUrl(address)).toBeNull();
  });

  it("gives the address that it has read, in which no sign ends a text or a line", () => {
    expect(safeImageUrl('https://example.com/a.png"onerror="alert(1)')).toBe(
      "https://example.com/a.png%22onerror=%22alert(1)",
    );
    expect(safeImageUrl(" https://example.com/\na.png ")).toBe("https://example.com/a.png");
    // What it gave once, it gives again
    const once = safeImageUrl("HTTPS://Example.com/ä b.png");
    expect(once).toBe("https://example.com/%C3%A4%20b.png");
    expect(safeImageUrl(once)).toBe(once);
  });
});
