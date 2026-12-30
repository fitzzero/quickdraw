// ../dist/chunk-6PPQZLGV.js
var CALLED = /^(?:_?(?:safe)?(?:[Pp]arse|[Vv]alidate|[Ee]ncode|[Dd]ecode).*|spa|is[A-Z].*|(?:strictI|i)mplement(?:Async)?|meta\(\)|toJSONSchema|(?:prettify|treeify|flatten|format)Error|getErrorMap|getParsedType|quotelessJson|datetimeRegex|makeIssue)$/u;
var READ = /^(?:_?def|_zod|_cached|type|description|format|(?:min|max)(?:Length|Value|Date)|is[A-Z].*|discriminator|options(?:Map)?|items|[Vv]alues?|[Ee]num)$/u;
var READ_OF_ZOD = /^(?:regexes|util|objectUtil)$/u;
var isAsked = (word) => CALLED.test(word);
var tells = (word, of) => (of === "zod" ? READ_OF_ZOD : READ).test(word);

// ../dist/chunk-7KWKYV7B.js
var PAGE_VENDOR = "quickdraw-browser";

// ../dist/chunk-SUIGS5VB.js
function listOf(projection) {
  return Object.freeze({ kind: "list", projection });
}
var CRUD_METHODS = /* @__PURE__ */ Object.freeze([
  "get",
  "getMany",
  "list",
  "create",
  "update",
  "delete",
  "reorder",
  "bulkUpdate",
  "bulkDelete"
]);
var ADMIN_METHODS = /* @__PURE__ */ Object.freeze([
  "adminList",
  "adminGet",
  "adminCreate",
  "adminUpdate",
  "adminDelete",
  "adminMeta",
  "adminSubscribers",
  "adminReemit"
]);
var SEARCH_DEFAULT_MIN_LENGTH = 2;

// ../dist/chunk-2IARIEE6.js
var fail = () => {
  throw new Error(
    "Contract schemas are not sent to the browser; check browser values with a plain guard instead."
  );
};
var standard = /* @__PURE__ */ Object.freeze({
  version: 1,
  vendor: PAGE_VENDOR,
  validate: fail,
  jsonSchema: /* @__PURE__ */ Object.freeze({ input: fail, output: fail })
});
var isNothing = (name) => typeof name === "symbol" || name === "then";
function standIn(is) {
  return new Proxy(fail, {
    has: (_, name) => name === "~standard",
    ownKeys: fail,
    apply: () => standIn("schema"),
    get: (_, name) => {
      if (name === "~standard") {
        return standard;
      }
      if (isNothing(name)) {
        return void 0;
      }
      if (is === "fields") {
        return standIn("schema");
      }
      if (tells(name, is)) {
        return fail();
      }
      if (is === "schema" && name === "shape") {
        return standIn("fields");
      }
      if (name === "meta") {
        return (...given2) => given2.length === 0 ? fail() : standIn("schema");
      }
      return isAsked(name) ? fail : standIn(is);
    }
  });
}
var notHere = /* @__PURE__ */ standIn("zod");
var given = (options) => Object.fromEntries(Object.entries(options).filter(([, value]) => value !== void 0));
var method = (kind, def) => ({ input: notHere, output: notHere, ...given(def), kind });
var query = (def) => method("query", def);
var mutation = (def) => method("mutation", def);
var defineContract = (name, def) => ({
  entity: void 0,
  projections: {},
  fields: {},
  methods: {},
  collections: {},
  streams: {},
  channels: {},
  events: {},
  ...given(def),
  name
});
var ROWS = {
  get: "entity",
  create: "entity",
  update: "entity",
  reorder: "entity"
};
var QUERIES = [
  "get",
  "getMany",
  "list",
  "listShares",
  "listMembers",
  "adminList",
  "adminGet",
  "adminMeta",
  "adminSubscribers"
];
var methodsOf = (names, more) => Object.fromEntries(
  names.map((name) => [name, method(QUERIES.includes(name) ? "query" : "mutation", more(name))])
);
var crud = {
  contract: (options) => methodsOf(
    CRUD_METHODS.filter((name) => options[name] !== void 0 && options[name] !== false),
    (name) => ({ output: name === "getMany" ? listOf("entity") : ROWS[name] })
  )
};
var admin = {
  contract: ({ expose = ADMIN_METHODS }) => methodsOf(expose, (name) => ({ "~admin": name }))
};
var search = {
  contract: ({ item, scope, minLength = SEARCH_DEFAULT_MIN_LENGTH }) => ({
    search: query({ "~search": { item, scope, minLength } })
  })
};

// src/a.ts
var board = /* @__PURE__ */ (() => notHere())();
var viaShape = /* @__PURE__ */ (() => defineContract("viaShape", {
  entity: board,
  projections: { card: board.shape.card },
  methods: { ...search.contract({ item: board.shape.card }) },
  collections: { cards: { scope: "projectId", item: "card", order: [["id", "asc"]] } }
}))();
var row = /* @__PURE__ */ (() => notHere())();
var summary = /* @__PURE__ */ (() => notHere())();
var outputs = /* @__PURE__ */ (() => ({ a: notHere(), b: "entity" }))();
var Level = /* @__PURE__ */ ((Level2) => {
  Level2["A"] = "a";
  Level2["B"] = "b";
  return Level2;
})(Level || {});
var normal = /* @__PURE__ */ (() => defineContract("normal", {
  entity: row,
  projections: { summary },
  methods: {
    ...search.contract({ item: summary, scope: "all" }),
    ...admin.contract({}),
    ...crud.contract({ get: true, getMany: false, list: {}, delete: {}, reorder: {} }),
    x: query({ output: outputs.b, watch: { collection: "all", scope: (i) => i.projectId } }),
    y: mutation({ output: outputs.a }),
    z: query({})
  },
  collections: { all: { scope: "projectId", item: "summary", order: [["id", "asc"]], index: ["n"], views: { big: (r) => r.n > 3 } } }
}))();
var paged = (item) => notHere();
var generic = /* @__PURE__ */ (() => defineContract("generic", { methods: { p: query({ output: paged(row) }) } }))();
export {
  Level,
  generic,
  normal,
  viaShape
};
