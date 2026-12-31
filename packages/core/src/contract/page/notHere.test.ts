// The stand-in for a schema, against the zod that is installed: it has to know every word of it, or a page that asks a
// schema gets something that looks like an answer.

import { inspect } from "node:util";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import * as z from "zod";
import * as mini from "zod/mini";
import * as z3 from "zod3";
import { channelRoomOf, streamRoomOf } from "../../client/host/rooms";
import { topicOf } from "../../client/watching";
import { isStandardSchema } from "../standardSchema";
import { noSchema, notHere, refuse } from "./notHere";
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

let logged: Mock<typeof console.error>;
beforeEach(() => {
  logged = vi.spyOn(console, "error").mockReturnValue(undefined);
  return () => vi.restoreAllMocks();
});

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
    ["whether an object has a field", () => "title" in page.object({}).shape],
    ["the same of a function's name", () => Object.hasOwn(page.object({}).shape, "name")],
    ["the same of another field", () => Object.hasOwn(page.object({}).shape, "title")],
    // oxlint-disable-next-line no-prototype-builtins -- an app does it, too
    ["the same by the field's own", () => page.object({}).shape.hasOwnProperty("title")],
    ["whether a schema has options", () => "options" in page.enum(["a"])],
    ["whether it has a shape of its own", () => Object.hasOwn(page.object({}), "shape")],
    ["what a registry knows of it", () => page.registry().get(page.string())?.label],
    ["whether a registry knows it", () => page.registry().has(page.string())],
    ["zod's own registry", () => page.globalRegistry.get(page.string())?.title],
    ["a member that an app gave it", () => Object.assign(page.object({}), { label: "Task" }).label],
  ])("says so when somebody asks it: %s", (_what, ask) => {
    expect(ask).toThrow(SENTENCE);
    expect(logged.mock.calls).toEqual([[expect.stringMatching(SENTENCE)]]);
  });

  it.each<[string, (value: string) => unknown, unknown]>([
    [
      "the scope that a query watches",
      (value) =>
        topicOf(
          {
            service: "taskService",
            method: "count",
            kind: "query",
            watch: { collection: "board", scope: (input) => page.object({}).parse(input).boardId },
          },
          value,
        ),
      undefined,
    ],
    [
      "the room of a hosted channel",
      (value) =>
        channelRoomOf(
          { serve: "host", requires: { room: (move) => page.string().parse(move) } },
          value,
          [],
        ),
      undefined,
    ],
    [
      "the room of a hosted stream",
      (value) =>
        streamRoomOf(
          {
            scope: "worldId",
            serve: "host",
            access: { room: (scope) => (page.string().safeParse(scope).success ? scope : "") },
          },
          value,
        ),
      undefined,
    ],
    [
      "an app's own try",
      (value) => {
        try {
          return page.object({}).parse(value);
        } catch {
          return "the defaults";
        }
      },
      "the defaults",
    ],
  ])("is heard once when somebody catches it: %s", (_what, ask, gives) => {
    expect(ask("a")).toBe(gives);
    expect(logged.mock.calls).toEqual([[expect.stringMatching(SENTENCE)]]);
  });

  it("lets an app give zod's classes a method, as some libraries do", () => {
    page.ZodType.prototype.openapi = () => "a value";
    expect(isStandardSchema(page.string().openapi({}))).toBe(true);
  });

  it("is the same schema where zod gives the same back", () => {
    const task = page.object({ one: page.string(), two: page.string() });
    expect(task.brand("Task")).toBe(task);
    expect(task.shape).toBe(task.shape);
    expect(task.shape.one).toBe(task.shape.one);
    expect(task.shape.one.brand()).toBe(task.shape.one);
    expect(task.shape.one).not.toBe(task.shape.two);
    expect(task.partial()).not.toBe(task);
    expect(task.shape.brand).not.toBe(task.shape);
    const real = z.object({ one: z.string() });
    expect(real.brand("Task")).toBe(real);
    expect(real.shape.one).toBe(real.shape.one);
  });

  it("stays as it was when somebody freezes another one", () => {
    const [one, two] = [page.object({}), page.object({})];
    for (const value of [one, one.shape, page, refuse]) {
      expect(() => Object.freeze(value)).toThrow(SENTENCE);
      expect(() => Object.preventExtensions(value)).toThrow(SENTENCE);
    }
    for (const value of [one, one.shape, refuse]) {
      expect(() => Object.defineProperty(value, "label", { value: "Task" })).toThrow(SENTENCE);
    }
    expect(Object.hasOwn(two, "length")).toBe(false);
    expect(Object.isFrozen(two)).toBe(false);
    expect(() => Object.hasOwn(two.shape, "title")).toThrow(SENTENCE);
    expect(() => Object.keys(two)).toThrow(SENTENCE);
  });

  it("lets a library define a method on zod's classes", () => {
    Object.defineProperty(page.ZodType.prototype, "openapi", { value: () => "a value" });
    expect(isStandardSchema(page.string().openapi({}))).toBe(true);
  });

  it("breaks nobody who only prints it or compares it", () => {
    const task = page.object({ title: page.string() });
    for (const value of [page, task, task.shape, task.shape.title]) {
      expect(inspect(value)).toContain("Function");
      expect(inspect({ value }, { showProxy: true })).toContain("Proxy");
      expect(JSON.stringify({ value })).toBe("{}");
      expect(value).toEqual(value);
      expect({ value }).not.toEqual({ value: z.string() });
      expect(() => expect({ value }).toEqual({ value: 1 })).toThrow(/to deeply equal/u);
      expect(Object.isFrozen(value)).toBe(false);
    }
    // React's Fast Refresh asks each function that a module exports. Zod's own stand-in keeps its `prototype`, see above
    expect(() => page.prototype.isReactComponent).not.toThrow();
    // oxlint-disable-next-line typescript/no-explicit-any -- it stands for a function of zod/mini, and for a record
    for (const value of [task, task.shape, task.shape.title, noSchema as any, refuse as any]) {
      expect(value.prototype?.isReactComponent).toBeUndefined();
      expect(typeof (value.name || value.displayName)).not.toBe("string");
      expect(JSON.stringify({ value })).toBe("{}");
    }
    expect(logged).not.toHaveBeenCalled();
  });

  it("can come out of a promise", async () => {
    expect(isStandardSchema(await Promise.resolve(page.string()))).toBe(true);
    // An import() resolves with a module, and reads `then` of what it exports by default
    expect(await Promise.resolve(refuse)).toBe(refuse);
  });
});
