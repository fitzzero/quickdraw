// Which of two versions is newer, and which version an upgrade note came with
// (src/upgrade/versions.ts).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compareVersions, isVersion, noteVersions } from "../src/upgrade/versions";
import { REPO } from "./helpers";

describe("versions", () => {
  it("are ordered as semantic versioning says", () => {
    const ordered = [
      "4.1.1",
      "5.0.0-alpha",
      "5.0.0-alpha.1",
      "5.0.0-alpha.beta",
      "5.0.0-rc.2",
      "5.0.0-rc.10",
      "5.0.0",
      "5.0.1",
      "5.1.0",
      "5.1.9",
      "5.1.10",
      "5.10.0",
      "10.0.0",
    ];
    expect(ordered.toReversed().toSorted(compareVersions)).toEqual(ordered);
    expect(compareVersions("5.1.0-rc.1", "5.1.0-rc.1")).toBe(0);
  });

  it("are told from ranges and dist-tags", () => {
    expect(["5.1.6", "5.2.0-rc.1"].filter((text) => !isVersion(text))).toEqual([]);
    expect(["5.1", "^5.1.6", "latest", "v5.1.6", "5.1.x", ""].filter(isVersion)).toEqual([]);
  });
});

describe("a note's version", () => {
  it("is the heading its changelog entry stands under", () => {
    const changelog = [
      "# Changelog",
      "",
      "## [Unreleased]",
      "",
      "### Behavior changes",
      "",
      "- **One.** Text (note: not-out)",
      "",
      "### Server",
      "",
      "- The same change, with more words (note: not-out)",
      "",
      "## [5.1.4] - 2026-10-25",
      "",
      "- **Two.** Text that",
      "  ends in the next line (note:",
      "  wrapped)",
      "- Three, which no code can show (note: none, it is a log line)",
      "- Four mentions (note: inside) and goes on",
      "",
      "A paragraph is no entry (note: paragraph)",
      "",
      "```md",
      "- Five is an example (note: in-a-block)",
      "```",
      "",
      "## [5.1.3-rc.1] - 2026-10-20",
      "",
      "### Client",
      "",
      "- Six",
      "  - with a list in it (note: nested)",
    ].join("\n");
    expect(noteVersions(changelog)).toEqual({
      "not-out": "unreleased",
      wrapped: "5.1.4",
      nested: "5.1.3-rc.1",
    });
  });

  it("is one version", () => {
    const changelog = "## [5.1.4]\n\n- a (note: twice)\n\n## [5.1.3]\n\n- b (note: twice)\n";
    expect(() => noteVersions(changelog)).toThrow(
      'CHANGELOG.md:7: "(note: twice)" stands under 5.1.4 too, and a note comes with one version',
    );
  });

  it("can be read from this repository's changelog", () => {
    expect(() => noteVersions(readFileSync(join(REPO, "CHANGELOG.md"), "utf8"))).not.toThrow();
  });
});
