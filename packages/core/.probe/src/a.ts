import { z } from "zod";
import { crud, search, admin, defineContract, listOf, query, mutation } from "@fitzzero/quickdraw-core";
const board = z.object({ id: z.string(), card: z.object({ id: z.string(), title: z.string(), projectId: z.string() }) });
export const viaShape = defineContract("viaShape", {
  entity: board,
  projections: { card: board.shape.card },
  methods: { ...search.contract({ entity: board, fields: ["id"], item: board.shape.card }) },
  collections: { cards: { scope: "projectId", item: "card", order: [["id", "asc"]] } },
} as any);
const row = z.object({ id: z.string(), projectId: z.string(), n: z.number() });
const summary = row.pick({ id: true, projectId: true });
const outputs = { a: z.number(), b: "entity" } as const;
enum Level { A = "a", B = "b" }
export const normal = defineContract("normal", {
  entity: row,
  projections: { summary },
  methods: {
    ...search.contract({ entity: row, fields: ["id"], item: summary, scope: "all" } as any),
    ...admin.contract({ entity: row } as any),
    ...crud.contract({ entity: row, get: true, getMany: false, list: { item: summary }, delete: { describe: "x" }, reorder: { column: "n" } } as any),
    x: query({ input: z.object({ l: z.nativeEnum(Level) }), output: outputs.b, watch: { collection: "all", scope: (i: any) => i.projectId } }),
    y: mutation({ input: z.object({}), output: outputs.a }),
    z: query({ input: z.object({}), output: z.array(row).nullable() }),
  },
  collections: { all: { scope: "projectId", item: "summary", order: [["id", "asc"]], index: ["n"], views: { big: (r: any) => r.n > 3 } } },
} as any);
const paged = <T extends z.ZodTypeAny>(item: T) => z.object({ items: z.array(item), next: z.string().nullable() });
export const generic = defineContract("generic", { methods: { p: query({ input: z.object({}), output: paged(row) }) } });
export { Level };
