// The README lists the columns that a sign-in needs, for whoever writes the
// schema by hand. This holds its table to the lists that the types and the
// check before a server starts go by.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACCOUNT, SESSION, USER } from "./tables";

/** The rows of the README's table under "Who signs in", as `{ User: { id: "String" } }`. */
function listed(): Record<string, Record<string, string>> {
  const text = readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
  const section = text.split("\n### Who signs in\n")[1]?.split(/\n#{2,3} /u)[0] ?? "";
  const tables: Record<string, Record<string, string>> = {};
  let table = "";
  for (const row of section.split("\n").filter((line) => line.startsWith("|"))) {
    const [, model = "", columns = "", type = ""] = row
      .split("|")
      .map((cell) => [...cell.matchAll(/`([^`]+)`/gu)].map(([, code]) => code ?? "").join(" "));
    table = model === "" ? table : model;
    for (const column of columns.split(" ").filter((name) => name !== "")) {
      tables[table] = { ...tables[table], [column]: type.split(" ")[0] ?? "" };
    }
  }
  return tables;
}

describe("the README's table of columns", () => {
  it("has each column that a sign-in reads or writes, with its type", () => {
    // Quickdraw writes no null into `serviceAccess`, so it may have a default instead
    const user = { ...USER, serviceAccess: "Json?" };
    expect(listed()).toEqual({ User: user, Account: ACCOUNT, Session: SESSION });
  });
});
