// What makes a contract in a page: it checks nothing and brings no schema, and what the client reads of the contract is
// the same (`factsOf`).

/// <reference types="vite/client" />
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as browser from "../../index.browser";
import * as root from "../../index";
import { everyFactContract } from "../../../test/fixtures/contracts";
import { FACTS, factsOf, type ContractFacts } from "../facts";
import { admin, crud, defineContract, mutation, push, query, search, sharing } from "./definers";

const contractsIn = (files: Readonly<Record<string, unknown>>): [string, ContractFacts][] =>
  Object.entries(files).flatMap(
    ([file, module]) =>
      Object.entries(module as Readonly<Record<string, unknown>>).flatMap(([name, value]) =>
        typeof value === "object" && value !== null && "methods" in value && "events" in value
          ? [
              [
                `${file.replaceAll(/^.*src\/|\.ts.*$/gu, "")} ${name}`,
                value as ContractFacts,
              ] as const,
            ]
          : [],
      ) as [string, ContractFacts][],
  );

/** The contracts of the README's app, and those of the client's tests: whole, and as `forPages` cuts them. */
const whole = contractsIn({
  ...import.meta.glob("../../../test/readme/packages/shared/src/{contracts,kits,migration}/*.ts", {
    eager: true,
  }),
  ...import.meta.glob("../../../test/fixtures/contracts.ts", { eager: true }),
});
const cut = new Map(
  contractsIn({
    ...import.meta.glob(
      "../../../test/readme/packages/shared/src/{contracts,kits,migration}/*.ts",
      {
        eager: true,
        query: "?page",
      },
    ),
    ...import.meta.glob("../../../test/fixtures/contracts.ts", { eager: true, query: "?page" }),
  }),
);

const row = z.object({ id: z.string(), title: z.string(), ordinal: z.number() });
const card = row.omit({ ordinal: true });
const real = {
  admin: root.admin,
  crud: root.crud,
  push: root.push,
  search: root.search,
  sharing: root.sharing,
};
const pages = { admin, crud, push, search, sharing };
type Kits = typeof pages;

/** The facts of a contract with one kit's methods, made by the root entry's functions, and by a page's. */
const both = (methods: (kits: Kits) => object): [unknown, unknown] => {
  const def = {
    entity: row,
    projections: { card },
    collections: { board: { scope: "title", item: "card", order: [["id", "asc"]] } },
  };
  return [
    factsOf(
      root.defineContract("rowService", {
        ...def,
        methods: methods(real as unknown as Kits),
      } as never) as unknown as ContractFacts,
    ),
    factsOf(defineContract("rowService", { ...def, methods: methods(pages) })),
  ];
};

beforeEach(() => {
  // A stand-in that is asked writes its sentence there, too
  vi.spyOn(console, "error").mockReturnValue(undefined);
  return () => vi.restoreAllMocks();
});

const SENTENCE = "Contract schemas are not sent to the browser";
/** What a form reads of a schema, and what a check calls. */
const READ =
  `_def def _zod _cached type description format minLength maxLength minValue maxValue minDate maxDate isInt isEmail
  discriminator options optionsMap items value values Values enum Enum`.split(/\s+/u);
type Asked = Readonly<Record<string, unknown>> & {
  readonly shape: Readonly<Record<string, Asked>>;
  parse(value: unknown): unknown;
};

describe("a contract in a page", () => {
  it("has the same names as the root entry", () => {
    expect(Object.keys(browser).sort()).toEqual(Object.keys(root).sort());
    const others = Object.entries(root).filter(
      ([name]) => !["defineContract", "query", "mutation", ...Object.keys(pages)].includes(name),
    );
    expect(Object.fromEntries(others)).toEqual(
      expect.objectContaining(
        Object.fromEntries(others.map(([name]) => [name, browser[name as keyof typeof browser]])),
      ),
    );
  });

  it("finds the contracts to compare", () => {
    expect(whole.length).toBeGreaterThanOrEqual(18);
    expect([...cut.keys()].sort()).toEqual(whole.map(([name]) => name).sort());
  });

  it("compares one that has every fact", () => {
    const { methods, collections, streams, channels } = everyFactContract;
    const keysOf = (defs: object): string[] =>
      Object.values(defs).flatMap((def: object) => Object.keys(def));
    expect(keysOf(methods)).toEqual(expect.arrayContaining([...FACTS.method]));
    expect(keysOf(collections)).toEqual(expect.arrayContaining([...FACTS.collection]));
    expect(keysOf(streams)).toEqual(expect.arrayContaining([...FACTS.stream]));
    expect(keysOf(channels)).toEqual(expect.arrayContaining([...FACTS.channel]));
    expect(factsOf(everyFactContract)).toMatchObject({
      methods: {
        best: { watch: "service" },
        labels: { watch: { service: ["label"] } },
        count: { watch: { collection: "board", scope: "a function" } },
        adminMeta: { admin: "adminMeta" },
        search: { search: { item: "card", scope: "projectId", minLength: 3 } },
      },
      collections: { board: { where: { status: "open" }, maxLimit: 75 } },
    });
  });

  it.each(whole)("says the same as the whole contract, cut: %s", (name, contract) => {
    const page = cut.get(name) as ContractFacts;
    // It really is another one: nothing of the server's is left
    expect(page).not.toHaveProperty("describe");
    expect(Object.values(page.methods).filter((method) => "describe" in method)).toEqual([]);
    expect(factsOf(page)).toEqual(factsOf(contract));
  });

  it.each<[string, (kits: Kits) => object]>([
    ...root.CRUD_METHODS.map((name): [string, (kits: Kits) => object] => [
      `crud ${name}`,
      (kits) =>
        kits.crud.contract({
          entity: row,
          get: name !== "getMany" && name === "get",
          [name]: {
            list: { item: card },
            create: { input: card },
            update: { input: card.partial() },
            bulkUpdate: { input: card.partial() },
            reorder: { column: "ordinal" },
            get: { describe: "Reads one." },
            getMany: true,
            delete: true,
            bulkDelete: true,
          }[name],
        }),
    ]),
    [
      "crud without one, and with undefined",
      (kits) => kits.crud.contract({ entity: row, get: true, list: undefined, delete: false }),
    ],
    ["sharing acl", (kits) => kits.sharing.contract({ mode: "acl" })],
    ["sharing members", (kits) => kits.sharing.contract({ mode: "members", methods: undefined })],
    [
      "sharing acl by name",
      (kits) => kits.sharing.contract({ mode: "acl", methods: [...root.SHARING_METHODS.acl] }),
    ],
    [
      "sharing members by name",
      (kits) =>
        kits.sharing.contract({ mode: "members", methods: [...root.SHARING_METHODS.members] }),
    ],
    ["admin", (kits) => kits.admin.contract({ entity: row, expose: undefined })],
    [
      "some of admin",
      (kits) => kits.admin.contract({ entity: row, expose: ["adminMeta", "adminDelete"] }),
    ],
    ["admin with grants", (kits) => kits.admin.contract({ entity: row, grants: true })],
    ["admin without grants", (kits) => kits.admin.contract({ entity: row, grants: false })],
    [
      "some of admin with grants",
      (kits) =>
        kits.admin.contract({ entity: row, grants: true, expose: ["adminGet", "adminSetGrants"] }),
    ],
    ["push", (kits) => kits.push.contract()],
    ["push without a test", (kits) => kits.push.contract({ test: false, admin: undefined })],
    ["push with an admin screen", (kits) => kits.push.contract({ admin: true })],
    ["push without an admin screen", (kits) => kits.push.contract({ test: true, admin: false })],
    [
      "push with some of an admin screen",
      (kits) =>
        kits.push.contract({
          admin: { entity: row, filter: ["title"], sort: ["title"], expose: ["adminDelete"] },
        }),
    ],
    [
      "push with an admin screen of its own",
      (kits) => kits.push.contract({ admin: { filter: ["endpoint"], expose: undefined } }),
    ],
    ["search", (kits) => kits.search.contract({ entity: row, fields: ["title"] })],
    [
      "search of the entity",
      (kits) =>
        kits.search.contract({ entity: row, item: row, fields: ["title"], minLength: undefined }),
    ],
    [
      "search of a projection",
      (kits) =>
        kits.search.contract({
          entity: row,
          item: card,
          scope: "board",
          minLength: 4,
          fields: ["title"],
        }),
    ],
  ])("says the same as the whole contract, for each option of a kit: %s", (_what, methods) => {
    const [ofRoot, ofPage] = both(methods);
    expect(ofPage).toEqual(ofRoot);
  });

  it("takes an option that is undefined for one that is left out", () => {
    const made = defineContract("rowService", {
      entity: undefined,
      collections: undefined,
      methods: { one: query({ input: undefined, output: undefined, watch: undefined }) },
    });
    expect(made.collections).toEqual({});
    expect(Object.keys(made.methods.one ?? {})).toEqual(["input", "output", "kind"]);
  });

  it.each<[string, (from: typeof browser) => object]>([
    [
      "a copy of an admin method",
      ({ admin: kit, query: read }) =>
        read({ ...kit.contract({ entity: row, editable: [] }).adminList, describe: "Lists." }),
    ],
    [
      "a copy of the search",
      ({ search: kit, query: read }) =>
        read({ ...kit.contract({ entity: row, fields: ["title"] }).search, describe: "Finds." }),
    ],
    [
      "a mutation out of a query",
      ({ mutation: write }) =>
        write({ input: row, output: "entity", watch: "service", describe: "Writes." } as never),
    ],
    [
      "a query",
      ({ query: read }) =>
        read({ input: row, output: "entity", watch: "service", describe: "Reads." }),
    ],
  ])("has the same members as the whole contract: %s", (_what, make) => {
    const [ofPage, ofRoot] = [make(browser), make(root as unknown as typeof browser)];
    expect(Object.keys(ofPage).sort()).toEqual(Object.keys(ofRoot).sort());
  });

  it("reads the options of a class, too, whose getters stand on its prototype", () => {
    /** What `new Definition()` is, when the class has `getters`. */
    const instanceOf = (getters: object): never => Object.create(getters) as never;
    const reads = instanceOf({
      get input() {
        return row;
      },
      get output() {
        return "entity";
      },
      get watch() {
        return "service";
      },
      get describe() {
        return "Reads one.";
      },
    });
    const options = instanceOf({
      get entity() {
        return row;
      },
      get list() {
        return { item: card };
      },
    });
    const make = (from: typeof browser): ContractFacts =>
      from.defineContract(
        "rowService",
        instanceOf({
          get entity() {
            return row;
          },
          get projections() {
            return { card };
          },
          get methods() {
            return {
              read: from.query(reads),
              write: from.mutation(reads),
              ...from.crud.contract(options),
            };
          },
          get collections() {
            return { board: { scope: "title", item: "card", order: [["id", "asc"]] } };
          },
        }),
      );
    const [ofPage, ofRoot] = [make(browser), make(root as unknown as typeof browser)];
    expect(factsOf(ofPage)).toEqual(factsOf(ofRoot));
    expect(factsOf(ofPage)).toMatchObject({
      methods: { read: { output: "entity", watch: "service" }, list: {} },
      collections: { board: { item: "card" } },
    });
    expect(ofPage.methods.read).toMatchObject({ input: row, describe: "Reads one." });
  });

  it("keeps an app's own schemas, and brings none for a kit", () => {
    const { rename } = { rename: mutation({ input: row, output: "entity" }) };
    expect(rename.input).toBe(row);
    const { create } = crud.contract({ entity: row, create: { input: row } });
    expect(() => create?.input["~standard"].validate({})).toThrow(SENTENCE);
  });

  it.each([
    ["a kit's method", crud.contract({ entity: row, list: { item: card } }).list],
    [
      "a kit's method that takes a schema of the app",
      { ...query({}), input: crud.contract({ entity: row, create: { input: row } }).create?.input },
    ],
    ["a query", query({})],
    ["a mutation", mutation({})],
  ])("says so when somebody asks a schema that isn't there: of %s", (_what, method) => {
    const { input, output } = method as unknown as {
      readonly input: Asked;
      readonly output: Asked;
    };
    for (const schema of [input, output]) {
      for (const word of READ) {
        expect(() => schema[word], word).toThrow(SENTENCE);
        expect(() => schema.shape.status?.[word], `a field's ${word}`).toThrow(SENTENCE);
      }
      expect(() => schema.parse({})).toThrow(SENTENCE);
      expect(() => Object.keys(schema.shape)).toThrow(SENTENCE);
      expect(() => "status" in schema.shape).toThrow(SENTENCE);
    }
  });
});
