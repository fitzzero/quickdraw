// The stand-in for a schema, against the zod that is installed: it has to know every word of it, or a page that asks a
// schema gets something that looks like an answer.

import { describe, expect, it } from "vitest";
import * as z from "zod";
import * as mini from "zod/mini";
import * as z3 from "zod3";
import { isStandardSchema } from "../standardSchema";
import { notHere, refuse } from "./notHere";
import { isAsked, tells } from "./words";

const SENTENCE = /Contract schemas are not sent to the browser/u;
// oxlint-disable-next-line typescript/no-explicit-any -- it stands for everything that zod has
const page = notHere as any;

/** Words after which there's another schema, or nothing that a page could take for an answer. */
const MAKES = new Set(
  `and apply args array augment base64 base64url brand catch catchall check cidr cidrv4 cidrv6 clone constructor cuid cuid2
  date datetime deepPartial default describe duration e164 element email emoji endsWith exactOptional exactPartial exclude
  extend extract finite gt gte guid in includes innerType input int ip ipv4 ipv6 jwt keySchema keyType keyof ksuid length
  loose lowercase lt lte max merge meta mime min multipleOf nanoid negative nonempty nonnegative nonoptional nonpositive
  nonstrict normalize nullable nullish omit optional or out output overwrite parameters partial passthrough pick pipe
  positive prefault promise readonly refine refinement regex register removeCatch removeDefault required rest returnType
  returns safe safeExtend schema setKey shape size slugify sourceType startsWith step strict strip superRefine time
  toLowerCase toUpperCase transform trim ulid unwrap uppercase url uuid uuidv4 uuidv6 uuidv7 valueSchema valueType with
  xid ~standard`.split(/\s+/u),
);
/** What zod 3 keeps for itself, by its name or by its comments. */
const PRIVATE =
  /^(?:_(?:addCheck|any|getCached|getInvalidInput|getOrReturnCtx|getType|processInputParams|refinement|regex|setLimit)|setLimit|~validate)$/u;

/** One schema of each kind. */
function kindsOf(from: unknown): object[] {
  // oxlint-disable-next-line typescript/no-explicit-any -- zod 3 and zod 4 have other types
  const zod = from as any;
  const row = zod.object({ a: zod.string() });
  const text = zod.string();
  const kinds = [
    row,
    text,
    zod.number(),
    zod.bigint(),
    zod.boolean(),
    zod.date(),
    zod.array(row),
    zod.tuple([row]),
    zod.record(text, row),
    zod.map(text, row),
    zod.set(row),
    zod.union([row, text]),
    zod.discriminatedUnion("a", [zod.object({ a: zod.literal("x") })]),
    zod.intersection(row, row),
    zod.enum(["a", "b"]),
    zod.nativeEnum({ A: "a" }),
    zod.literal("a"),
    row.optional(),
    row.nullable(),
    text.default("a"),
    text.catch("a"),
    row.readonly(),
    zod.lazy(() => row),
    zod.promise(row),
    zod.function(),
    text.transform((value: string) => value),
    text.pipe(text),
    text.brand("x"),
    zod.any(),
    zod.custom(() => true),
  ];
  return "codec" in zod
    ? [
        ...kinds,
        zod.codec(text, text, {
          decode: (value: string) => value,
          encode: (value: string) => value,
        }),
        zod.templateLiteral(["a"]),
        zod.file(),
        zod.stringbool(),
        zod.partialRecord(text, row),
        text.prefault("a"),
        row.optional().nonoptional(),
        zod.iso.datetime(),
      ]
    : kinds;
}

function wordsOf(schemas: readonly object[]): string[] {
  const words = new Set<string>();
  for (const schema of schemas) {
    let at: object | null = schema;
    while (at !== null && at !== Object.prototype && at !== Function.prototype) {
      Object.getOwnPropertyNames(at).forEach((word) => words.add(word));
      at = Object.getPrototypeOf(at) as object | null;
    }
  }
  return [...words].filter((word) => !PRIVATE.test(word));
}

describe("the stand-in for a schema", () => {
  it("knows every word of zod 4, and of zod 3", () => {
    const unknown = [z, z3].flatMap((zod) =>
      wordsOf(kindsOf(zod)).filter(
        (word) => !MAKES.has(word) && !isAsked(word) && !tells(word, "schema"),
      ),
    );
    expect(unknown).toEqual([]);
  });

  it("tells apart what zod itself makes and answers", () => {
    const answers = [z, mini, z3].flatMap((zod) =>
      Object.keys(zod).filter((word) => isAsked(word) || tells(word, "zod")),
    );
    expect([...new Set(answers)].sort()).toMatchInlineSnapshot(`
      [
        "ParseStatus",
        "datetimeRegex",
        "decode",
        "decodeAsync",
        "encode",
        "encodeAsync",
        "flattenError",
        "formatError",
        "getErrorMap",
        "getParsedType",
        "isAborted",
        "isAsync",
        "isDirty",
        "isValid",
        "makeIssue",
        "objectUtil",
        "parse",
        "parseAsync",
        "prettifyError",
        "quotelessJson",
        "regexes",
        "safeDecode",
        "safeDecodeAsync",
        "safeEncode",
        "safeEncodeAsync",
        "safeParse",
        "safeParseAsync",
        "toJSONSchema",
        "treeifyError",
        "util",
        "validate",
        "validateAsync",
      ]
    `);
  });

  it("gives another stand-in for whatever makes a schema", () => {
    const made = page
      .object({ level: page.enum(["a", "b"]).default("a"), at: page.iso.datetime() })
      .strict()
      .meta({ title: "A row" });
    expect(isStandardSchema(made)).toBe(true);
    expect(isStandardSchema(page.coerce.number().min(1).optional())).toBe(true);
    expect(page.string()).not.toBe(page.string());
  });

  it("tells zod, a schema and its fields apart", () => {
    const levels = page.enum(["a", "b"]);
    const task = page.object({ enum: levels, options: page.string() });
    expect(() => levels.enum).toThrow(SENTENCE);
    expect(() => levels.options).toThrow(SENTENCE);
    expect(isStandardSchema(task.shape.enum)).toBe(true);
    expect(isStandardSchema(task.shape.options.nullable())).toBe(true);
    expect(() => task.shape.enum.options).toThrow(SENTENCE);
  });

  it.each<[string, () => unknown]>([
    ["parse", () => page.string().parse("a")],
    ["safeParseAsync", () => page.string().safeParseAsync("a")],
    ["the Standard Schema's validate", () => page.string()["~standard"].validate("a")],
    ["its JSON Schema", () => page.string()["~standard"].jsonSchema.input({ target: "draft-07" })],
    ["isOptional", () => page.string().isOptional()],
    ["isInt, which zod keeps as a value", () => page.number().isInt],
    ["a description", () => page.string().description],
    ["meta without a value", () => page.string().meta()],
    ["the fields of an object", () => Object.keys(page.object({}).shape)],
    ["a function that zod checks", () => page.function().implement(() => 1)],
    ["zod's own expressions", () => page.regexes.email.test("a")],
    ["parse of zod itself", () => page.parse(page.string(), "a")],
    // oxlint-disable-next-line typescript/no-explicit-any -- what zod/mini exports is a function
    ["parse of zod/mini", () => (refuse as any)(page.string(), "a")],
    // oxlint-disable-next-line typescript/no-explicit-any -- and regexes is a record
    ["regexes of zod/mini", () => (refuse as any).email.test("a")],
  ])("says so when somebody asks it: %s", (_what, ask) => {
    expect(ask).toThrow(SENTENCE);
  });

  it("can come out of a promise", async () => {
    expect(isStandardSchema(await Promise.resolve(page.string()))).toBe(true);
    // An import() resolves with a module, and reads `then` of what it exports by default
    expect(await Promise.resolve(refuse)).toBe(refuse);
  });
});
