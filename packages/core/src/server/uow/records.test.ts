import { describe, expect, it } from "vitest";
import { mergeInDoubt, mergeRecords } from "./records";
import { ANY_FIELD, type WriteRecord } from "./types";

const task = (
  op: WriteRecord["op"],
  fields: readonly string[] = [],
  extra: Partial<WriteRecord> = {},
): WriteRecord => ({ model: "task", id: "t1", op, fields, ...extra });

describe("mergeRecords", () => {
  it("keeps one record per row, in the order rows were first written", () => {
    const merged = mergeRecords([
      { model: "task", id: "t2", op: "update", fields: ["title"] },
      { model: "task", id: "t1", op: "update", fields: ["status"] },
      { model: "project", id: "t2", op: "update", fields: ["name"] },
      { model: "task", id: "t2", op: "update", fields: ["ordinal"] },
    ]);
    expect(merged).toEqual([
      { model: "task", id: "t2", op: "update", fields: ["title", "ordinal"] },
      { model: "task", id: "t1", op: "update", fields: ["status"] },
      { model: "project", id: "t2", op: "update", fields: ["name"] },
    ]);
  });

  it("knows a row by its model however that is spelled, as whoever looks for it does", () => {
    const writes = [task("update", ["title"]), { ...task("update", ["status"]), model: "Task" }];
    const merged = [task("update", ["title", "status"])];
    expect(mergeRecords(writes)).toEqual(merged);
    expect(mergeInDoubt(writes)).toEqual(merged);
  });

  it("unions the fields of ten updates to one row", () => {
    const updates = Array.from({ length: 10 }, (_, index) =>
      task("update", [index % 2 === 0 ? "title" : "status", `field${index % 3}`]),
    );
    const merged = mergeRecords(updates);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.op).toBe("update");
    expect([...(merged[0]?.fields ?? [])].sort()).toEqual([
      "field0",
      "field1",
      "field2",
      "status",
      "title",
    ]);
  });

  it("keeps a create created then updated, without before values", () => {
    expect(
      mergeRecords([
        task("create", ["title"], { after: { projectId: "p1" } }),
        task("update", ["projectId"], { before: { projectId: "p1" }, after: { projectId: "p2" } }),
      ]),
    ).toEqual([task("create", ["title", "projectId"], { after: { projectId: "p2" } })]);
  });

  it("drops a row created and deleted in one unit: it never existed outside it", () => {
    expect(
      mergeRecords([
        task("create", ["title"], { after: { projectId: "p1" } }),
        task("update", ["projectId"], { before: { projectId: "p1" }, after: { projectId: "p2" } }),
        task("delete", [], { before: { projectId: "p2" } }),
        { model: "task", id: "t2", op: "update", fields: ["title"] },
      ]),
    ).toEqual([{ model: "task", id: "t2", op: "update", fields: ["title"] }]);
  });

  it("keeps the delete of a row an upsert may have updated, with the values it had", () => {
    expect(
      mergeRecords([
        task("create", ["title"], { after: { projectId: "p1" }, mayHaveExisted: true }),
        task("delete", [], { before: { projectId: "p1" } }),
      ]),
    ).toEqual([task("delete", ["title"], { before: { projectId: "p1" } })]);
  });

  it("makes an updated then deleted row a delete that keeps the oldest values", () => {
    expect(
      mergeRecords([
        task("update", ["projectId"], { before: { projectId: "p1" }, after: { projectId: "p2" } }),
        task("delete", [], { before: { projectId: "p2", status: "done" } }),
      ]),
    ).toEqual([task("delete", ["projectId"], { before: { projectId: "p1", status: "done" } })]);
  });

  it("makes a row deleted and created again a create that keeps where it was before", () => {
    expect(
      mergeRecords([
        task("delete", [], { before: { projectId: "p1" } }),
        task("create", ["title", "projectId"], { after: { projectId: "p2" } }),
      ]),
    ).toEqual([
      task("create", ["title", "projectId"], {
        before: { projectId: "p1" },
        after: { projectId: "p2" },
      }),
    ]);
  });

  it("keeps the earliest before and the latest after of each column", () => {
    expect(
      mergeRecords([
        task("update", ["projectId"], { before: { projectId: "p1" }, after: { projectId: "p2" } }),
        task("update", ["projectId", "status"], {
          before: { projectId: "p2", status: "open" },
          after: { projectId: "p3", status: "done" },
        }),
      ]),
    ).toEqual([
      task("update", ["projectId", "status"], {
        before: { projectId: "p1", status: "open" },
        after: { projectId: "p3", status: "done" },
      }),
    ]);
  });

  it("reports unknown fields once when a touch is merged with a tracked write", () => {
    expect(mergeRecords([task("update", ["title"]), task("update", [ANY_FIELD])])).toEqual([
      task("update", [ANY_FIELD]),
    ]);
  });

  it("carries a delete's junction links to the merged delete, and drops them from anything else (COLL-3)", () => {
    const bug = { taskId: "t1", labelId: "bug" };
    const idea = { taskId: "t1", labelId: "idea" };
    expect(
      mergeRecords([
        task("update", ["title"]),
        task("delete", [], { links: { taskLabel: [bug] } }),
      ]),
    ).toEqual([expect.objectContaining({ op: "delete", links: { taskLabel: [bug] } })]);
    // Deleted, created again and deleted again: both deletes' links.
    expect(
      mergeRecords([
        task("delete", [], { links: { taskLabel: [bug] } }),
        task("create", ["title"]),
        task("delete", [], { links: { taskLabel: [idea] } }),
      ]),
    ).toEqual([expect.objectContaining({ op: "delete", links: { taskLabel: [bug, idea] } })]);
    // One delete that read none: the links are unknown.
    expect(
      mergeRecords([
        task("delete", [], { links: { taskLabel: [bug] } }),
        task("create", ["title"]),
        task("delete"),
      ])[0],
    ).not.toHaveProperty("links");
    // Deleted and created again: a create, which carries none.
    expect(
      mergeRecords([
        task("delete", [], { links: { taskLabel: [bug] } }),
        task("create", ["title"]),
      ])[0],
    ).not.toHaveProperty("links");
  });

  it("returns a lone record as it is, and nothing for nothing", () => {
    const only = task("update", ["title"]);
    expect(mergeRecords([only])[0]).toBe(only);
    expect(mergeRecords([])).toEqual([]);
  });
});

describe("mergeInDoubt", () => {
  const maybe = { mayHaveExisted: true } as const;
  const merged = (...records: WriteRecord[]): WriteRecord | undefined => mergeInDoubt(records)[0];

  it("says of a row that is deleted and made anew that it was there, though nobody has read it", () => {
    const anew = task("create", ["title"], { before: {} });
    expect(merged(task("delete"), task("create", ["title"]))).toEqual(anew);
    expect(merged(task("update"), task("delete"), task("create", ["title"]))).toEqual(anew);
    expect(merged(task("create", [], maybe), task("delete"), task("create", ["title"]))).toEqual(
      anew,
    );
    const before = { projectId: "p1" };
    expect(merged(task("delete", [], { before }), task("create"))).toEqual(
      task("create", [], { before }),
    );
  });

  it("says of a row that an upsert may have found that it may have been there", () => {
    expect(merged(task("create", [], maybe))).toEqual(task("create", [], maybe));
    expect(merged(task("create", [], maybe), task("update", ["title"]))).toEqual(
      task("create", ["title"], maybe),
    );
  });

  it("says nothing of the kind of a row that is new for sure, or still the same", () => {
    expect(merged(task("create"), task("delete"), task("create"))).toEqual(task("create"));
    // An upsert finds what the same writes have made.
    expect(merged(task("create"), task("create", [], maybe))).toEqual(task("create"));
    expect(merged(task("update", ["title"]))).toEqual(task("update", ["title"]));
  });
});
