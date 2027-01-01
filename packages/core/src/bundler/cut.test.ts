// What `cut` takes out of a module of contracts, and what it leaves. Each module here is plain JavaScript: esbuild gives a
// hidden name another one, and would hide the first trap. `bundlers.test.ts` does it with real builds.

import { parse } from "acorn";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as page from "../page";
import * as root from "../index.browser";
import { channelRoomOf, streamRoomOf } from "../client/host/rooms";
import type { AnyContract } from "../contract/defineContract";
import { FACTS } from "../contract/facts";
import { COLLECTION_KEYS, DEFINITION_KEYS, METHOD_KEYS } from "../contract/validateContract";
import { CHANNEL_KEYS, EVENT_KEYS, STREAM_KEYS } from "../contract/validateRealtime";
import { cut as cutText, NOT_READ } from "./cut";

const CORE = "@fitzzero/quickdraw-core";
const IMPORTS = `import { z } from "zod";
import { crud, defineContract, listOf, mutation, nullable, query, search } from "${CORE}";
`;
const SENTENCE = /Contract schemas are not sent to the browser/u;

beforeEach(() => {
  // A stand-in that is asked writes its sentence there, too
  vi.spyOn(console, "error").mockReturnValue(undefined);
  return () => vi.restoreAllMocks();
});

/** `code` cut, which has to be JavaScript again: not every build looks at it before a page does. */
function cut(code: string): string | undefined {
  const made = cutText(code);
  if (made !== undefined) {
    parse(made, { ecmaVersion: "latest", sourceType: "module" });
  }
  return made;
}

/** `code` cut, on one line and without the functions around each value. */
function short(code: string): string {
  return (cut(code) ?? "")
    .replaceAll(/\s+/gu, " ")
    .replaceAll("/* @__PURE__ */ (() => (", "")
    .replaceAll("))()", "")
    .trim();
}

/** What a cut module exports, once it runs with what a page has in the place of zod and quickdraw-core. */
async function run(code: string): Promise<Record<string, unknown>> {
  const made = (cut(code) ?? "")
    .replaceAll(/import \{([^}]*)\} from "([^"]+)";/gu, (_all, names: string, from: string) => {
      const list = names.replaceAll(" as ", ": ");
      return `const {${list}} = given[${JSON.stringify(from)}];`;
    })
    .replaceAll(/export const (\w+)/gu, "const $1 = out.$1");
  // oxlint-disable-next-line typescript/no-implied-eval, no-new-func -- the module that a build would write
  const load = new Function("given", "out", `return (async () => {${made}\nreturn out;})()`) as (
    given: object,
    out: object,
  ) => Promise<Record<string, unknown>>;
  return await load({ [`${CORE}/page`]: page, [CORE]: root }, {});
}

describe("cut", () => {
  it("takes out schemas and descriptions, and keeps the names and the facts", () => {
    const code = `${IMPORTS}
const card = z.object({ id: z.string() });
export const task = defineContract("taskService", {
  describe: "Tasks.",
  entity: card.extend({ notes: z.string() }),
  projections: { card },
  fields: { notes: "Admin" },
  methods: {
    get: query({ input: z.object({ id: z.string() }), output: "entity", describe: "Reads one." }),
    count: query({ input: card, output: z.number(), watch: { collection: "board", scope: (input) => input.projectId } }),
    ...crud.contract({ entity: card, list: { item: card, filter: ["id"] }, create: { input: card } }),
  },
  collections: { board: { describe: "A board.", scope: "projectId", item: "card", order: [["id", "asc"]], limit: 5, maxLimit: 9 } },
});`;
    expect(short(code)).toMatchInlineSnapshot(
      `"import { notHere as z } from "@fitzzero/quickdraw-core/page"; import { crud, defineContract, listOf, mutation, nullable, query, search } from "@fitzzero/quickdraw-core/page"; const card = z(); export const task = defineContract("taskService", { entity: z(), projections: { card }, methods: { get: query({ output: "entity", }), count: query({ watch: { collection: "board", scope: (input) => input.projectId } }), ...crud.contract({ list: { }, create: { } }), }, collections: { board: { scope: "projectId", item: "card", order: [["id", "asc"]], limit: 5, maxLimit: 9 } }, });"`,
    );
  });

  it("takes what only the server has out of the push kit, and keeps which methods it adds", async () => {
    const code = `import { z } from "zod";
import { defineContract, push } from "${CORE}";
const device = z.object({ id: z.string() });
export const whole = defineContract("pushService", {
  describe: "Who hears of what.",
  entity: push.entity,
  methods: { ...push.contract({ admin: true, describe: { sendTestPush: "Tries it." } }) },
});
export const some = defineContract("deviceService", {
  entity: device,
  methods: {
    ...push.contract({
      test: false,
      admin: { entity: device, filter: ["id"], sort: ["id"], expose: ["adminList"], describe: {} },
    }),
  },
});`;
    expect(short(code)).toMatchInlineSnapshot(
      `"import { notHere as z } from "@fitzzero/quickdraw-core/page"; import { defineContract, push } from "@fitzzero/quickdraw-core/page"; const device = z(); export const whole = defineContract("pushService", { entity: push.entity, methods: { ...push.contract({ admin: true, }) }, }); export const some = defineContract("deviceService", { entity: device, methods: { ...push.contract({ test: false, admin: { expose: ["adminList"], }, }), }, });"`,
    );
    const { whole, some } = (await run(code)) as Record<string, AnyContract>;
    expect(Object.keys(whole?.methods ?? {})).toEqual([
      ...root.PUSH_METHODS,
      ...root.PUSH_ADMIN_METHODS,
    ]);
    expect(whole?.entity).toBe(page.push.entity);
    expect(Object.keys(some?.methods ?? {})).toEqual([
      "subscribePush",
      "unsubscribePush",
      "adminList",
    ]);
  });

  it("a view whose row has the name of a schema", () => {
    const code = `${IMPORTS}
const message = z.object({ id: z.string() });
export const chat = defineContract("chatService", {
  entity: message,
  collections: { mine: { scope: "roomId", item: "entity", order: [["id", "asc"]], index: ["readBy"],
    views: { unread: (message, who) => message.readBy.includes(who.userId) } } },
});`;
    expect(short(code)).toContain("(message, who) => message.readBy.includes(who.userId)");
  });

  it.each([
    ["a parameter", `const f = (z) => z.object({ a: 1 });`],
    ["a const of a function", `function f() { const z = make(); return z.object({ a: 1 }); }`],
    ["a caught error", `function f() { try { g(); } catch (z) { return z.object({ a: 1 }); } }`],
    ["a block of the module", `{ const z = make(); g(z.object({ a: 1 })); }`],
    ["a loop of the module", `for (const card of cards) { g(card.extend({ a: 1 })); }`],
    [
      "a pattern",
      `const f = ({ a: [z = 1], ...card }) => [z.object({ a: 1 }), card.extend({ b: 1 })];`,
    ],
  ])("leaves a name that hides zod or a schema: %s", (_what, code) => {
    expect(short(`${IMPORTS}const card = z.object({});\n${code}`)).toContain(code);
  });

  it("an output through a const that is no schema", () => {
    const code = `${IMPORTS}
const row = nullable("entity");
const rows = listOf("entity");
const count = z.number();
export const methods = { a: query({ output: row }), b: query({ output: rows }), c: query({ output: count }) };`;
    expect(short(code)).toContain(
      "{ a: query({ output: row }), b: query({ output: rows }), c: query({ }) }",
    );
  });

  it("an output beside a spread stays, or the spread's would show", () => {
    const code = `${IMPORTS}
const one = { output: "entity" };
export const count = query({ ...one, output: z.number() });`;
    expect(short(code)).toContain("query({ ...one, output: z() })");
  });

  it.each([
    ["a spread", `...hosted, requires: { room: (move) => move.room }`],
    [
      "a name that only running it tells",
      `["serve"]: "host", requires: { room: (move) => move.room }`,
    ],
    ["serve itself", `serve: "host", requires: { room: (move) => move.room }`],
  ])("a channel that gets its serve through %s keeps its requires", (_what, options) => {
    const code = `${IMPORTS}
const hosted = { serve: "host" };
export const game = defineContract("gameService", { channels: { move: { payload: z.string(), ${options} } } });`;
    expect(short(code)).toContain(`move: { ${options} }`);
  });

  it("takes requires and access from what the server serves", () => {
    const code = `${IMPORTS}
export const game = defineContract("gameService", {
  channels: { move: { payload: z.string(), requires: { room: "world" } } },
  streams: { world: { item: z.string(), scope: "worldId", access: { entry: "Read" } } },
});`;
    expect(short(code)).toContain(
      `channels: { move: { } }, streams: { world: { scope: "worldId", } }`,
    );
  });

  it("takes them too from what stands beside a channel that a peer hosts", () => {
    const code = `${IMPORTS}
export const game = defineContract("gameService", {
  methods: { ...crud.contract({ entity: z.object({}), get: true }) },
  channels: {
    move: { payload: z.string(), serve: "host", requires: { room: (move) => move } },
    chat: { payload: z.string(), requires: { room: "chat" } },
    ping: { payload: z.string(), serve: "server", requires: { room: "ping" } },
  },
});`;
    expect(short(code)).toContain(
      `move: { serve: "host", requires: { room: (move) => move } }, chat: { }, ping: { serve: "server", }`,
    );
  });

  it.each([
    [
      "a copy of the contract",
      `{ ...game, channels: { move: { ...game.channels.move, serve: "host" } }, streams: { world: { ...game.streams.world, serve: "host" } } }`,
    ],
    [
      "Object.assign",
      `(({ channels, streams }) => ({ channels: { move: Object.assign({}, channels.move, HOSTED) }, streams: { world: Object.assign({}, streams.world, HOSTED) } }))(game)`,
    ],
    [
      "names in brackets",
      `{ channels: { move: { ...game["channels"].move, ...HOSTED } }, streams: { world: { ...game["streams"].world, ...HOSTED } } }`,
    ],
  ])("a channel and a stream that a peer hosts through %s keep their room", async (_what, made) => {
    const code = `${IMPORTS}
const HOSTED = { serve: "host" };
export const game = defineContract("gameService", {
  channels: { move: { payload: z.string(), requires: { room: (move) => "room:" + move } } },
  streams: { world: { item: z.string(), scope: "worldId", access: { room: (scope) => "world:" + scope } } },
});
export const hosted = ${made};`;
    const { hosted } = await run(code);
    const { channels, streams } = hosted as AnyContract;
    expect(channelRoomOf(channels.move as never, "a", [])).toBe("room:a");
    expect(streamRoomOf(streams.world as never, "a")).toBe("world:a");
  });

  it("a method, an event and a list with the name of an option", () => {
    const code = `${IMPORTS}
export const task = defineContract("taskService", {
  entity: z.object({ id: z.string() }),
  methods: { describe: query({ output: "entity" }), input: mutation({ output: "entity" }) },
  events: { describe: { payload: z.string() }, payload: {} },
  collections: { limit: { scope: "a", item: "entity", order: [["id", "asc"]], limit: 3 } },
});`;
    const made = short(code);
    expect(made).toContain(
      `describe: query({ output: "entity" }), input: mutation({ output: "entity" })`,
    );
    expect(made).toContain("events: { describe: { }, payload: {} }");
    expect(made).toContain(
      `limit: { scope: "a", item: "entity", order: [["id", "asc"]], limit: 3 }`,
    );
  });

  it("leaves the numbers that a page may read, though the client doesn't", async () => {
    const code = `${IMPORTS}
export const game = defineContract("gameService", {
  collections: { board: { scope: "a", item: "entity", order: [["id", "asc"]], limit: 25 } },
  streams: { world: { item: z.string(), scope: "worldId", seed: 2, volatile: true } },
  channels: { move: { payload: z.string(), ratePerSecond: 20, burst: 40 } },
});`;
    const { game } = await run(code);
    expect(game).toMatchObject({
      collections: { board: { limit: 25 } },
      streams: { world: { seed: 2, volatile: true } },
      channels: { move: { ratePerSecond: 20, burst: 40 } },
    });
  });

  it.each([
    ["a query", `query({ output: "entity", describe: "Reads.", })`],
    ["a mutation", `mutation({ input: z.string(), })`],
    ["a contract", `defineContract("a", { methods: {}, fields: { notes: "Admin", }, })`],
    ["an event", `defineContract("a", { events: { over: { payload: z.string(), }, }, })`],
    [
      "a collection",
      `defineContract("a", { collections: { board: { scope: "b", access: "Read", }, }, })`,
    ],
    [
      "a stream",
      `defineContract("a", { streams: { world: { scope: "b", item: z.string(), }, }, })`,
    ],
    [
      "a channel",
      `defineContract("a", { channels: { move: { payload: z.string(), requires: { room: "b", }, }, }, })`,
    ],
    ["the crud kit", `crud.contract({ get: { describe: "Reads.", }, entity: z.object({}), })`],
    ["the search kit", `search.contract({ item: z.string(), fields: ["title",], })`],
    ["the sharing kit", `sharing.contract({ mode: "acl", describe: { listShares: "Lists.", }, })`],
    ["the admin kit", `admin.contract({ expose: ["adminList",], entity: z.object({}), })`],
    ["the push kit", `push.contract({ admin: { expose: ["adminList",], filter: ["a",], }, })`],
  ])("a comma behind the last option of %s", async (_what, made) => {
    const code = `import { z } from "zod";
import { admin, crud, defineContract, mutation, push, query, search, sharing } from "${CORE}";
export const made = ${made};`;
    expect(short(code)).not.toMatch(/,\s*,|\{\s*,/u);
    expect((await run(code)).made).toBeTypeOf("object");
  });

  it.each([
    ["a comment behind the comma", `describe: "Reads.", // one, two`],
    ["a comment with a comma, and none behind the option", `describe: "Reads." // one, two`],
    ["comments between the option and its comma", `describe: "Reads." /* one, */ // two,\n  ,`],
    ["a line of slashes", `describe: "Reads."\n  ${"/".repeat(80)}`],
  ])("%s", async (_what, last) => {
    const code = `${IMPORTS}\nexport const get = query({\n  output: "entity",\n  ${last}\n});`;
    expect((await run(code)).get).toMatchObject({ output: "entity", kind: "query" });
    expect(cut(code)?.split("\n").length).toBe(code.split("\n").length);
  });

  it.each([
    [".options", `export const asked = z.enum(["a"]).options;`],
    [
      ".options of a const",
      `const levels = z.enum(["a"]);\nexport const asked = levels.options.map(String);`,
    ],
    [
      ".options through a named import",
      `import { enum as one } from "zod";\nexport const asked = one(["a"]).options.map(String);`,
    ],
    [".parse", `export const asked = z.string().parse("a");`],
    [
      "a field's .options",
      `const row = z.object({});\nexport const asked = row.shape.level.options;`,
    ],
    [
      "whether it has a field",
      `const row = z.object({});\nexport const asked = row.shape.hasOwnProperty("level");`,
    ],
    [
      "what a registry knows",
      `const labels = z.registry();\nexport const asked = labels.get(z.string());`,
    ],
    ["regexes", `export const asked = z.regexes.email.test("a");`],
    [
      "regexes by name",
      `import { regexes } from "zod";\nexport const asked = regexes.email.test("a");`,
    ],
    ["implement", `export const asked = z.function().implement(() => 1);`],
    [
      "parse of zod/mini",
      `import { parse, string } from "zod/mini";\nexport const asked = parse(string(), "a");`,
    ],
  ])("a schema that is asked: %s", async (_what, code) => {
    const made = `import * as z from "zod";\n${code}`;
    await expect(run(made)).rejects.toThrow(SENTENCE);
    // Only once a page uses it: until then a bundler may drop it
    expect(cut(made)).toMatch(/export const asked = \/\* @__PURE__ \*\/ \(\(\) => \(/u);
  });

  it("leaves a function that asks a schema, and it says so when it's called", async () => {
    const code = `${IMPORTS}
const board = z.object({ level: z.string() });
export const parseBoard = (text) => board.parse(JSON.parse(text));
export const isBoard = (value) => z.object({}).safeParse(value).success;
export const BOARD_LEVELS = ["a", "b"];`;
    const made = await run(code);
    expect(made.BOARD_LEVELS).toEqual(["a", "b"]);
    expect(() => (made.parseBoard as (text: string) => unknown)("{}")).toThrow(SENTENCE);
    expect(() => (made.isBoard as (value: unknown) => unknown)({})).toThrow(SENTENCE);
  });

  it("a contract with an await in it", async () => {
    const code = `${IMPORTS}
export const task = defineContract("taskService", { methods: { get: query({ input: await z.string(), output: await Promise.resolve("entity") }) } });`;
    const { task } = await run(code);
    expect((task as AnyContract).methods.get?.output).toBe("entity");
    expect(cut(code)).not.toContain("(() => (defineContract");
  });

  it("other names for our functions", () => {
    const code = `import { string as text } from "zod/mini";
import { defineContract as define, query as read, QuickdrawError as Problem } from "${CORE}";
export const task = define("taskService", { describe: "Tasks.", methods: { get: read({ input: text(), output: "entity" }) } });
export const isProblem = (value) => value instanceof Problem;`;
    expect(short(code)).toMatchInlineSnapshot(
      `"import { notHere as text } from "@fitzzero/quickdraw-core/page"; import { defineContract as define, query as read } from "@fitzzero/quickdraw-core/page"; import { QuickdrawError as Problem } from "@fitzzero/quickdraw-core"; export const task = define("taskService", { methods: { get: read({ output: "entity" }) } }); export const isProblem = (value) => value instanceof Problem;"`,
    );
  });

  it("sends on what another module of the folder takes from it", () => {
    const code = `export { z, parse, ZodError as Failed } from "zod";
export { defineContract, todoSchema as todo } from "${CORE}";`;
    expect(short(code)).toMatchInlineSnapshot(
      `"export { notHere as z, refuse as parse, notHere as Failed } from "@fitzzero/quickdraw-core/page"; export { defineContract } from "@fitzzero/quickdraw-core/page"; export { todoSchema as todo } from "@fitzzero/quickdraw-core";"`,
    );
  });

  it("leaves a module that takes all of quickdraw-core under one name", () => {
    expect(cut(`import * as qd from "${CORE}";\nexport const a = qd.query({});`)).toBeUndefined();
  });

  it("a file with no contract", () => {
    const code = `import { z } from "zod";
export const LEVELS = ["a", "b"];
export const level = z.enum(LEVELS);
export class Board { level = LEVELS[0]; schema = z.string(); }
export default class Game {}
export const parseLevel = (value) => (LEVELS.includes(value) ? value : "a");`;
    const made = cut(code);
    expect(made).toContain(`export const LEVELS = ["a", "b"];`);
    expect(made).toContain("export class Board { level = LEVELS[0]; schema = z(); }");
    expect(made).toContain("export default class Game {}");
    expect(made).toContain(
      `export const parseLevel = (value) => (LEVELS.includes(value) ? value : "a");`,
    );
  });

  it.each([
    ["its own function around a contract", `add(defineContract("a", { methods: {} }))`],
    ["its own function in a contract", `defineContract("a", { methods: add({}) })`],
    ["a class of its own", `new Listed(query({}))`],
    ["a template", "listed`${query({})}`"],
    ["a function that is called at once", `(() => query({}))()`],
    ["a member that is set", `(all.first = query({}))`],
    ["a loop over ours", `Object.values(crud.contract({})).map(add)`],
  ])("doesn't tell a bundler to drop what may do more: %s", (_what, made) => {
    const code = `${IMPORTS}
const all = [];
const add = (one) => { all.push(one); return one; };
export const made = ${made};`;
    expect(cut(code)).not.toMatch(/export const made = \/\* @__PURE__/u);
  });

  it("keeps a list that fills itself", async () => {
    const code = `${IMPORTS}
export const all = [];
const add = (one) => { all.push(one); return one; };
export const task = add(defineContract("taskService", { describe: "Tasks.", methods: {} }));`;
    const { all, task } = await run(code);
    expect(all).toEqual([task]);
    expect(cut(code)).not.toContain("Tasks.");
  });

  it.each([
    ["a contract", `defineContract("a", { methods: { get: query({ output: "entity" }) } })`],
    ["a kit's methods", `crud.contract({ get: true })`],
    ["a frozen one", `Object.freeze(defineContract("a", {}))`],
    ["a function in one, that isn't called yet", `query({ watch: { scope: (one) => add(one) } })`],
    [
      "one whose own functions only make what is taken out",
      `query({ input: z.object({ id: add("id") }), describe: words("a") })`,
    ],
  ])("tells a bundler of %s", (_what, made) => {
    expect(cut(`${IMPORTS}export const made = ${made};`)).toContain(
      "export const made = /* @__PURE__ */ (() => (",
    );
  });

  it("a brand gives the same schema back", async () => {
    const code = `${IMPORTS}
export const task = z.object({ owner: z.object({}) });
export const branded = task.brand("Task");
export const twice = (task).brand("Task").brand();
export const owner = task.shape.owner;
export const brandedOwner = task.shape.owner.brand("Owner");
export const other = task.partial().brand("Other");
export const fresh = z.string().brand("Fresh");`;
    const made = await run(code);
    expect(made.branded).toBe(made.task);
    expect(made.twice).toBe(made.task);
    expect(made.brandedOwner).toBe(made.owner);
    expect(made.owner).not.toBe(made.task);
    expect(made.other).not.toBe(made.task);
    expect(short(code)).toContain(`other = z(); export const fresh = z();`);
  });

  it("tells a bundler only of values that use ours, not of a member with the same name", () => {
    const code = `${IMPORTS}
export const rows = database.query("all");
export const kept = { search: open() };`;
    expect(cut(code)).toContain(`export const rows = database.query("all");`);
    expect(cut(code)).toContain("export const kept = { search: open() };");
  });

  it("each line stays where it was", () => {
    const code = `${IMPORTS}
export const task = defineContract("taskService", {
  entity: z.object({
    id: z.string(),
  }),
  methods: {
    get: query({
      input: z.object({
        id: z.string(),
      }),
      output: "entity",
      describe: "Reads one.",
    }),
  },
});
export const last = 1;`;
    const lines = (text = ""): string[] => text.split("\n");
    expect(lines(cut(code)).length).toBe(lines(code).length);
    for (const line of ["get: query(", `output: "entity"`, "export const last = 1;"]) {
      const at = (text = ""): number => lines(text).findIndex((one) => one.includes(line));
      expect(at(cut(code)), line).toBe(at(code));
    }
  });

  it("every option is a fact, a number that only a page may read, or it's cut", () => {
    const { defineContract: contract, query: method } = NOT_READ;
    const cutOf = (rules: object): string[] => Object.keys(rules);
    // A new option stays red here until somebody has decided what a page does with it (`contract/facts.ts`, `cut.ts`)
    const parts: {
      readonly options: ReadonlySet<string>;
      readonly facts: readonly string[];
      /** The client doesn't read it, but the page of an app can, and a wrong number there is worse than a few bytes. */
      readonly numbers: readonly string[];
      readonly cuts: readonly string[];
    }[] = [
      { options: METHOD_KEYS, facts: FACTS.method, numbers: [], cuts: cutOf(method) },
      {
        // A collection's `access` goes, and a stream's is a fact
        options: COLLECTION_KEYS,
        facts: FACTS.collection,
        numbers: ["limit"],
        cuts: cutOf(contract.collections["*"]),
      },
      {
        options: STREAM_KEYS,
        facts: FACTS.stream,
        numbers: ["seed", "volatile"],
        cuts: cutOf(contract.streams["*"]),
      },
      {
        options: CHANNEL_KEYS,
        facts: FACTS.channel,
        numbers: ["ratePerSecond", "burst"],
        cuts: cutOf(contract.channels["*"]),
      },
      { options: EVENT_KEYS, facts: [], numbers: [], cuts: cutOf(contract.events["*"]) },
      {
        options: DEFINITION_KEYS,
        facts: ["entity", "projections", "methods", "collections", "streams", "channels", "events"],
        numbers: [],
        cuts: ["describe", "fields"],
      },
    ];
    for (const { options, facts, numbers, cuts } of parts) {
      expect([...new Set([...facts, ...numbers, ...cuts])].sort()).toEqual([...options].sort());
      expect(numbers.filter((one) => cuts.includes(one) || facts.includes(one))).toEqual([]);
      // Only what is cut on a condition stands on both sides
      const both = facts.filter((one) => cuts.includes(one));
      expect(["output", "access", "requires"]).toEqual(expect.arrayContaining(both));
    }
    expect(cutOf(contract)).toEqual(expect.arrayContaining(["describe", "fields"]));
  });
});
