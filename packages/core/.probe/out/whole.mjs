// src/a.ts
import { z } from "zod";
import { crud, search, admin, defineContract, query, mutation } from "@fitzzero/quickdraw-core";
var board = z.object({ id: z.string(), card: z.object({ id: z.string(), title: z.string(), projectId: z.string() }) });
var viaShape = defineContract("viaShape", {
  entity: board,
  projections: { card: board.shape.card },
  methods: { ...search.contract({ entity: board, fields: ["id"], item: board.shape.card }) },
  collections: { cards: { scope: "projectId", item: "card", order: [["id", "asc"]] } }
});
var row = z.object({ id: z.string(), projectId: z.string(), n: z.number() });
var summary = row.pick({ id: true, projectId: true });
var outputs = { a: z.number(), b: "entity" };
var Level = /* @__PURE__ */ ((Level2) => {
  Level2["A"] = "a";
  Level2["B"] = "b";
  return Level2;
})(Level || {});
var normal = defineContract("normal", {
  entity: row,
  projections: { summary },
  methods: {
    ...search.contract({ entity: row, fields: ["id"], item: summary, scope: "all" }),
    ...admin.contract({ entity: row }),
    ...crud.contract({ entity: row, get: true, getMany: false, list: { item: summary }, delete: { describe: "x" }, reorder: { column: "n" } }),
    x: query({ input: z.object({ l: z.nativeEnum(Level) }), output: outputs.b, watch: { collection: "all", scope: (i) => i.projectId } }),
    y: mutation({ input: z.object({}), output: outputs.a }),
    z: query({ input: z.object({}), output: z.array(row).nullable() })
  },
  collections: { all: { scope: "projectId", item: "summary", order: [["id", "asc"]], index: ["n"], views: { big: (r) => r.n > 3 } } }
});
var paged = (item) => z.object({ items: z.array(item), next: z.string().nullable() });
var generic = defineContract("generic", { methods: { p: query({ input: z.object({}), output: paged(row) }) } });
export {
  Level,
  generic,
  normal,
  viaShape
};
