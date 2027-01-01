// What each upgrade note that ships finds, and what it leaves alone: the edges that
// the fixture app (test/notes.test.ts) doesn't have. The code marks the places with
// `// here` (noteApp.ts).

import { describe, expect, it } from "vitest";
import type { OpenApp } from "../src/upgrade/app";
import { detect, guessedOnce } from "../src/upgrade/edits";
import { NOTES, type UpgradeNote } from "../src/upgrade/notes";
import { adminEditable } from "../src/upgrade/notes/admin-editable";
import { adminServicesFields } from "../src/upgrade/notes/admin-services-fields";
import { callRecordStages } from "../src/upgrade/notes/call-record-stages";
import { channelRequires } from "../src/upgrade/notes/channel-requires";
import { codespacesOrigin } from "../src/upgrade/notes/codespaces-origin";
import { connectionRecovery } from "../src/upgrade/notes/connection-recovery";
import { devSignInEnv } from "../src/upgrade/notes/dev-sign-in-env";
import { hookReturnsQuery } from "../src/upgrade/notes/hook-returns-query";
import { kitShareAll } from "../src/upgrade/notes/kit-share-all";
import { liveResultFields } from "../src/upgrade/notes/live-result-fields";
import { loaderReadsPrimary } from "../src/upgrade/notes/loader-reads-primary";
import { mcpOrigins } from "../src/upgrade/notes/mcp-origins";
import { mcpTextAnswers } from "../src/upgrade/notes/mcp-text-answers";
import { mockSession } from "../src/upgrade/notes/mock-session";
import { mockSignInPath } from "../src/upgrade/notes/mock-sign-in-path";
import { ownMcpRoute } from "../src/upgrade/notes/own-mcp-route";
import { pageAsksAKit } from "../src/upgrade/notes/page-asks-a-kit";
import { pageLiveData } from "../src/upgrade/notes/page-live-data";
import { queryHoldingSetData } from "../src/upgrade/notes/query-holding-set-data";
import { redisKeyPrefix } from "../src/upgrade/notes/redis-key-prefix";
import { resolverReads } from "../src/upgrade/notes/resolver-reads";
import { returnToPage } from "../src/upgrade/notes/return-to-page";
import { rowlessMethods } from "../src/upgrade/notes/rowless-methods";
import { selfListPolicy } from "../src/upgrade/notes/self-list-policy";
import { sessionEndedScreen } from "../src/upgrade/notes/session-ended-screen";
import { socketRetries } from "../src/upgrade/notes/socket-retries";
import { trackedType } from "../src/upgrade/notes/tracked-type";
import { webSizeBudgets } from "../src/upgrade/notes/web-size-budgets";
import { FIXTURE_V5, readTree } from "./helpers";
import { edited, expectPlaces, type Files, noteApp } from "./noteApp";

const API = "apps/api/src/app.ts";
const SHARED = "packages/shared/src/index.ts";
const WEB = "apps/web/src/page.tsx";

/** The start of a file whose `qd` is surely quickdraw's, for what a note does only then. */
const QD = `import { initQuickdraw } from "@fitzzero/quickdraw-core/server";
import { createTestApp } from "@fitzzero/quickdraw-core/testing";
const qd = initQuickdraw();
`;

describe("every note", () => {
  /** Looks at `files` with each of them. One that throws stops the whole upgrade. */
  const look = (files: Files): string[] => {
    const app = noteApp(files);
    return NOTES.filter((note) => note.detect(app).length > 0).map(({ id }) => id);
  };

  it("looks at code that nobody finished, because an app may be in the middle of a change", () => {
    const fixture = [...readTree(FIXTURE_V5)].filter(([file]) => /\.tsx?$/u.test(file));
    const all = look(Object.fromEntries(fixture));
    for (let cut = 1; cut < 20; cut += 1) {
      const files = fixture.map(([file, text]) => [
        file,
        text.slice(0, Math.floor((text.length * cut) / 20)),
      ]);
      expect(all).toEqual(expect.arrayContaining(look(Object.fromEntries(files) as Files)));
    }
  });

  it("looks at an import without its module, and still finds the rest", () => {
    expect(
      look({
        [API]: `import { crud } from ;
import * as core from ;
import own from
export { resolver as custom } from ;
import { resolver } from "@fitzzero/quickdraw-core/server";
core.admin.contract({});
own(crud.handlers(task, { access }));
resolver({ levelsFor });
`,
        "apps/web/src/board.ts": "import { a } from ;\nimport { b } from\n",
        ".oxlintrc.json": '{ "extends": ["@fitzzero/quickdraw-lint/oxlint.base.jsonc"] }',
      }),
    ).toEqual(["resolver-reads"]);
  });
});

/** Modules can take their members from each other, and then no name leads anywhere. */
describe("files that take their exports from each other", () => {
  const names =
    "admin, contract, createQuickdrawConnection, createServer, defineService, kit, options, resolver, setupRedisAdapter";
  const use = `createServer(all.options);
createServer({ services, socket: options, onCall: options.onCall });
defineService(all.contract, { access: options, methods: { ...all.kit, list: options } });
resolver(all.options);
setupRedisAdapter(io, all.options);
createQuickdrawConnection({ socketOptions: options });
admin.contract(options);
`;
  const taken = (from: string): string => `import * as all from "${from}";
import "@fitzzero/quickdraw-core/server";
export const { ${names} } = all;
${use}`;
  const members = (from: string): string => `import * as all from "${from}";
import "@fitzzero/quickdraw-core/server";
${names
  .split(", ")
  .map((name) => `export const ${name} = all.${name};`)
  .join("\n")}
${use}`;

  it("end for every note", () => {
    for (const files of [
      { "apps/api/src/a.ts": taken("./a") } as Files,
      { "apps/api/src/a.ts": taken("./b"), "apps/api/src/b.ts": taken("./a") },
      { "apps/api/src/a.ts": taken("./b"), "apps/api/src/b.ts": members("./a") },
      { "apps/api/src/a.ts": members("./b"), "apps/api/src/b.ts": members("./a") },
    ]) {
      for (const note of NOTES) {
        expect(() => note.detect(noteApp(files))).not.toThrow();
        expect(() => edited(note, files, "apps/api/src/a.ts")).not.toThrow();
      }
    }
    // The call is still asked about
    expect(
      hookReturnsQuery.detect(noteApp({ "apps/api/src/a.ts": taken("./a") })).length,
    ).toBeGreaterThan(0);
  });
});

/** What a call without one of its options is found by, whatever note asks. */
describe("an option that a call doesn't have", () => {
  it("is found under every name that the function can have", () => {
    expectPlaces(
      resolverReads,
      `import { resolver, resolver as byTeam, anyOf, owner } from "@fitzzero/quickdraw-core/server";
import * as core from "@fitzzero/quickdraw-core/server";
export const a = resolver({ levelsFor }); // here: \`resolver\` without \`reads\`
export const b = byTeam({ levelsFor }); // here
export const c = core.resolver({ levelsFor }); // here
export const d = anyOf(owner("userId"), resolver({ levelsFor })); // here
export const e = resolver({ levelsFor, reads: "none" });
export const f = core.resolver({ levelsFor, reads: { columns: ["teamId"] } });
`,
    );
  });

  it("is found under a name that the app gives the function itself", () => {
    const head = `import { resolver } from "@fitzzero/quickdraw-core/server";
import * as core from "@fitzzero/quickdraw-core/server";
import { resolver as strange } from "graphql-helpers";
`;
    for (const code of [
      "const make = resolver;\nmake({ levelsFor }); // here",
      "const make = core.resolver;\nconst again = make;\nagain({ levelsFor }); // here",
      "const { resolver: make } = core;\nmake({ levelsFor }); // here",
      "const own = { make: resolver };\nown.make({ levelsFor }); // here",
      "const own = { make: resolver };\nconst { make } = own;\nmake({ levelsFor }); // here",
      "const make = resolver.bind(null);\nmake({ levelsFor }); // here",
      "core.resolver.bind(core)({ levelsFor }); // here",
      // A parameter: what the function gets, or its default
      "const start = (make) => make({ levelsFor }); // here\nstart(resolver);",
      "function start(name, make) { return make({ levelsFor }); } // here\nstart(1, core.resolver);",
      "function start(this: void, make) { return make({ levelsFor }); } // here\nstart(resolver);",
      "const own = resolver;\nconst start = (make) => make({ levelsFor }); // here\nstart(own);",
      "const { resolver: own } = core;\nconst start = (make) => make({ levelsFor }); // here\nstart(own);",
      "const own = core.resolver;\nconst again = own;\nconst start = (make) => make({ levelsFor }); // here\nstart(again);",
      "const start = (make = resolver) => make({ levelsFor }); // here",
      "const start = ({ make }) => make({ levelsFor }); // here\nstart({ make: resolver });",
      "const start = ({ make = resolver }) => make({ levelsFor }); // here",
      // A field of a class
      `class Access {
  make = resolver;
  start() { return this.make({ levelsFor }); } // here
}`,
      `class Access {
  private readonly make = core.resolver;
  start() { return this.make({ levelsFor, reads: "none" }); }
}`,
      // None of these is quickdraw's
      "const make = strange;\nmake({ levelsFor });",
      "const start = (make) => make({ levelsFor });\nstart(strange);",
      "const own = strange;\nconst start = (make) => make({ levelsFor });\nstart(own);",
      "const own = { make: strange, resolver };\nown.make({ levelsFor });",
      "const start = (make) => make({ levelsFor });\nrun(resolver, start);",
      "class Access { make = strange; start() { return this.make({ levelsFor }); } }",
      "{ const resolver = strange;\n  resolver({ levelsFor }); }",
      "const a = b;\nconst b = a;\na({ levelsFor });",
      "const own = { make: own.make };\nown.make({ levelsFor });",
      "class Access { make = this.make; start() { return this.make({ levelsFor }); } }",
      // What is bound already isn't among what the call gives
      'const make = resolver.bind(null, { levelsFor, reads: "none" });\nmake();',
    ]) {
      expectPlaces(resolverReads, `${head}${code}\n`);
    }
    expectPlaces(resolverReads, {
      "apps/api/src/start.ts":
        "export function start(make) { return make({ levelsFor }); } // here\n",
      [API]: `${head}import { start } from "./start";\nstart(resolver);\n`,
    });
    // In another file, and as a part of a kit
    expectPlaces(redisKeyPrefix, {
      "apps/api/src/redis.ts": `import { setupRedisAdapter } from "@fitzzero/quickdraw-core/server";
export const setUp = setupRedisAdapter;
export default setupRedisAdapter;
`,
      [API]: `import connect, { setUp as start } from "./redis";
start(io, { url }); // here
connect(io, { url }); // here
start(io, { url, keyPrefix: "app" });
`,
    });
    expectPlaces(adminEditable, {
      [SHARED]: `import { admin } from "@fitzzero/quickdraw-core";
const { contract } = admin;
const { contract: again } = admin;
const make = admin.contract;
const kit = admin;
contract({ entity }); // here
again({ entity }); // here
make({ entity }); // here
kit.contract({ entity }); // here
make({ entity, editable: [] });
`,
    });
  });

  it("is found through a file that hands on all of quickdraw's", () => {
    const barrel = (text: string, use: string): Files => ({
      "apps/api/src/core.ts": text,
      "apps/api/src/all.ts": 'export * from "./core";\n',
      [API]: use,
    });
    const everything = 'export * from "@fitzzero/quickdraw-core/server";\n';
    for (const [text, use] of [
      [everything, 'import { resolver } from "./core";\nresolver({ levelsFor }); // here\n'],
      [everything, 'import { resolver } from "./all";\nresolver({ levelsFor }); // here\n'],
      [
        everything,
        'import { resolver as make } from "./core";\nmake({ levelsFor }); // here\nmake({ levelsFor, reads: "none" });\n',
      ],
      [everything, 'import * as core from "./all";\ncore.resolver({ levelsFor }); // here\n'],
      [
        'export * as core from "@fitzzero/quickdraw-core/server";\n',
        'import { core } from "./core";\ncore.resolver({ levelsFor }); // here\n',
      ],
      [
        `export * from "@acme/shared";\n${everything}`,
        'import { resolver } from "./core";\nresolver({ levelsFor }); // here\n',
      ],
      [
        `${everything}import { resolver } from "@fitzzero/quickdraw-core/server";\nexport const make = resolver;\n`,
        'import * as core from "./core";\ncore.make({ levelsFor }); // here\n',
      ],
      // Something else of quickdraw's says nothing about this name
      [
        'export { owner } from "@fitzzero/quickdraw-core/server";\n',
        'import { resolver } from "./core";\nresolver({ levelsFor });\n',
      ],
      [
        `${everything}export const resolver = (options) => options;\n`,
        'import * as core from "./core";\ncore.resolver({ levelsFor });\n',
      ],
      // The app's own one counts before all that the file hands on
      [
        `${everything}export const resolver = (options) => options;\n`,
        'import { resolver } from "./core";\nresolver({ levelsFor });\n',
      ],
      [
        'export * from "graphql-helpers";\nexport * as core from "@fitzzero/quickdraw-core/server";\n',
        'import { resolver } from "./core";\nresolver({ levelsFor });\n',
      ],
    ] as const) {
      expectPlaces(resolverReads, barrel(text, use));
    }
  });

  it("is looked for through the app's own files, and not in another package's function", () => {
    expectPlaces(resolverReads, {
      "apps/api/src/access.ts": `export { resolver as custom } from "@fitzzero/quickdraw-core/server";
export const reads = { reads: "none" };
export default { levelsFor: () => [] };
`,
      "apps/api/src/graphql.ts": `import { resolver } from "graphql-helpers";
import { resolver as own } from "./own";
resolver({ levelsFor });
own({ levelsFor });
`,
      "apps/api/src/own.ts": "export function resolver(options: object) { return options; }\n",
      [API]: `import { custom, reads } from "./access";
import base from "./access.js";
const known = { levelsFor, ...reads } as const;
custom(known);
custom({ ...base, ...reads });
custom(base); // here
custom({ ...base, levelsFor }); // here
`,
    });
  });

  it("is asked for, with a word of doubt, when the code doesn't show the options", () => {
    expectPlaces(
      resolverReads,
      `import { resolver } from "@fitzzero/quickdraw-core/server";
import { shared } from "@acme/shared";
export const policy = (options: Options) => resolver(options); // here: look inside
export const spread = resolver({ levelsFor, ...shared }); // here: built outside of the call
export const either = resolver(isStrict ? { levelsFor } : { levelsFor, reads: "none" }); // here: \`reads\` can have more than one value here
let later = { levelsFor };
export const changing = resolver(later); // here: look inside
// Written out beside the spread, so it's there whatever that holds
export const sure = resolver({ ...shared, reads: "none" });
`,
    );
  });

  it("is found under a key in brackets, and asked for when that isn't shown", () => {
    expectPlaces(
      resolverReads,
      `import { resolver } from "@fitzzero/quickdraw-core/server";
import { NAMES } from "@acme/shared";
const READS = "reads";
resolver({ levelsFor, [READS]: "none" });
resolver({ levelsFor, ["reads"]: "none" });
resolver({ levelsFor, [\`reads\`]: "none" });
resolver({ ["levelsFor"]: levelsFor }); // here: \`resolver\` without \`reads\`
resolver({ levelsFor, [NAMES.reads]: "none" }); // here: look inside
resolver({ levelsFor, [NAMES.reads]: "none", reads: "none" });
`,
    );
    // For the notes that look for the option by its name, and ask who made the rest
    expectPlaces(
      connectionRecovery,
      `import { NAMES } from "@acme/shared";
const RECOVERY = "connectionStateRecovery";
qd.createServer({ services, socket: { [RECOVERY]: {} } }); // here
qd.createServer({ services, socket: { [NAMES.recovery]: {} } }); // here: look inside
qd.createServer({ services, socket: { [env.NAME]: {} } });
`,
    );
    const contract = (methods: string): string => `const POST = "post";
export const messageContract = defineContract("messageService", { methods: { ${methods} } });`;
    const access = "access: custom(isMember), handler";
    const before = 'const POST = "post";';
    for (const [methods, method, words] of [
      ["[POST]: mutation({ input: base })", `[POST]: { ${access} },`, "`post` of"],
      ["post: mutation({ input: base })", `[outside.POST]: { ${access} },`, "`post` of"],
      ['post: mutation({ input: z.object({ ["id"]: text }) })', `post: { ${access} },`, "takes an"],
      ["post: mutation({ input: z.object({ [key]: text }) })", `post: { ${access} },`, "may take"],
    ] as const) {
      const found = service(`${method} // here: ${words}`, { contract: contract(methods), before });
      expectPlaces(rowlessMethods, found);
    }
    expectPlaces(
      rowlessMethods,
      service(`[POST]: { ${access}, rowless: true },`, {
        contract: contract("[POST]: mutation({ input: base })"),
        before,
      }),
    );
  });

  it("is read out of a frozen object", () => {
    expectPlaces(
      resolverReads,
      `import { resolver } from "@fitzzero/quickdraw-core/server";
const known = Object.freeze({ levelsFor, reads: "none" });
const without = Object.freeze({ levelsFor });
resolver(known);
resolver(without); // here: \`resolver\` without \`reads\`
resolver(Object.freeze({ levelsFor, reads: "none" }));
`,
    );
  });

  it("is looked for in files that hand their exports to each other", () => {
    expectPlaces(resolverReads, {
      "apps/api/src/a.ts": 'export * from "./b";\nexport * from "./c";\n',
      "apps/api/src/b.ts": 'export * from "./a";\n',
      "apps/api/src/c.ts": 'export const known = { levelsFor, reads: "none" };\n',
      [API]: `import { resolver } from "@fitzzero/quickdraw-core/server";
import { known, nowhere } from "./b";
resolver(known);
resolver(nowhere); // here: look inside
`,
    });
  });

  it("is found in a module that is imported as a whole where it's used", () => {
    expectPlaces(
      resolverReads,
      `const core = await import("@fitzzero/quickdraw-core/server");
const other = await import("@acme/shared");
export const policy = core.resolver({ levelsFor }); // here
other.resolver({ levelsFor });
`,
    );
  });

  it("is no finding in a comment, a type or a text", () => {
    expectPlaces(
      codespacesOrigin,
      `import { validateRedirectOrigin } from "@fitzzero/quickdraw-core/server/auth";
// validateRedirectOrigin(origin, { allowCodespaces: true })
/* allowCodespaces: true */
interface Options { allowCodespaces: boolean }
const text = "allowCodespaces: true";
validateRedirectOrigin(origin, { allowedPatterns: [/^https:/u] });
`,
    );
  });
});

/** An object is shown by its literal only as far as nothing sets something on it later. */
describe("an object that the code changes after it's written out", () => {
  const HEAD = `import { setupRedisAdapter } from "@fitzzero/quickdraw-core/server";
import * as core from "@fitzzero/quickdraw-core/server";
import { applyDefaults, overrides } from "@acme/shared";
import * as helpers from "./helpers";
import { harden } from "./helpers";
`;
  const HELPERS = `export function harden(given) { given.keyPrefix ??= "app"; }
export function named(this: void, name, given) { given.keyPrefix = name; }
export const label = ({ tags }) => { tags.name = "app"; };
export const both = (given) => { harden(given); };
export const made = () => ({ url });
export const none = () => {};
export const tune = ({ options, env }) => { options.keyPrefix = env.PREFIX; };
export const start = ({ options, keyPrefix }) => { log(options.keyPrefix, keyPrefix); };
export const many = (...given) => { given.keyPrefix = "app"; };
export function other(given) { given = { ...given, keyPrefix: "app" }; return given; }
`;
  /** An app where `options`, `{ url }` at first, goes to the adapter after `change`. */
  const app = (change: string, mark: string, first = "{ url }", given = "options"): Files => ({
    [API]: `${HEAD}const options = ${first};\n${change}\nawait setupRedisAdapter(io, ${given});${mark}\n`,
    "apps/api/src/helpers.ts": HELPERS,
  });
  const HIDDEN = " // here: `keyPrefix` may be there: look inside";
  const SURE = " // here: `setupRedisAdapter` without `keyPrefix`";

  it("is hidden where the option can have been set", () => {
    for (const change of [
      'options.keyPrefix = "app";',
      'if (isCluster) { options.keyPrefix = "app"; }',
      'const set = () => { options["keyPrefix"] ??= "app"; };',
      "options[name] = value;",
      "for (const name of names) { options[name] = env[name]; }",
      "for (options.keyPrefix of prefixes) { start(); }",
      "for (options.keyPrefix in prefixes) { start(); }",
      "({ prefix: options.keyPrefix } = env);",
      "[options.url, options.keyPrefix] = urls;",
      "Object.assign(options, { keyPrefix });",
      "const more = { url, keyPrefix };\nObject.assign(options, { url }, more);",
      "Object.assign(options, { ...overrides });",
      "Object.assign(options, { [name]: value });",
      "Object.assign(options, overrides);",
      ...["defineProperty", "defineProperties", "setPrototypeOf"].map(
        (name) => `Object.${name}(options, "keyPrefix", { value });`,
      ),
      ...["set", "defineProperty", "deleteProperty"].map(
        (name) => `Reflect.${name}(options, "keyPrefix", value);`,
      ),
      'const same = options;\nsame.keyPrefix = "app";',
      'const same = options ?? {};\nsame.keyPrefix = "app";',
      'const same = isCluster ? options : {};\nsame.keyPrefix = "app";',
      "harden(options);",
      'helpers.named("app", options);',
      "helpers.both(options);",
      "helpers.harden(options);",
      'const own = { tune(given) { given.keyPrefix = "app"; } };\nown.tune(options);',
      "const own = { tune: harden };\nown.tune(options);",
      // Functions that the code doesn't show, called for what they do
      "applyDefaults(options);",
      "if (isCluster) { await applyDefaults(options); }",
      "isCluster && (applyDefaults(options), start());",
      "isCluster ? applyDefaults(options) : start();",
      "void applyDefaults(options);",
      "plugins.forEach((plugin) => plugin(options));",
      "makePlugins().apply(options);",
      "new Plugin(options);",
      // Inside of another object
      "helpers.tune({ options, env });",
      "const context = { options, env };\nhelpers.tune(context);",
      'const context = { options };\ncontext.options.keyPrefix = "app";',
      "applyDefaults({ redis: { options } });",
      "const context = { options };\napplyDefaults(context);",
      // Something else has it too
      'const all = [options];\nall[0].keyPrefix = "app";',
      'cache.redis = options;\ncache.redis.keyPrefix = "app";',
      'class Node { options = options; }\nnew Node().options.keyPrefix = "app";',
    ]) {
      expectPlaces(redisKeyPrefix, app(change, HIDDEN));
    }
    // The other way round: what is given on is another name for it
    for (const first of ["{ url }", "helpers.made()"]) {
      const set = 'const same = options;\noptions.keyPrefix = "app";';
      expectPlaces(redisKeyPrefix, app(set, HIDDEN, first, "same"));
      expectPlaces(redisKeyPrefix, app("const same = options;", SURE, first, "same"));
    }
  });

  it("stays shown when only something else is set, and when nothing is", () => {
    for (const change of [
      "options.url = env.REDIS_URL;",
      'options["url"] = env.REDIS_URL;',
      "last = options.keyPrefix;",
      "table[options.keyPrefix] = 1;",
      "Object.assign(options, { url });",
      "Object.assign(other, options);\nObject.defineProperty(other, options);",
      "const more = { url };\nObject.assign(options, more);",
      "options.tags = {};\nhelpers.label(options);",
      "helpers.other(options);",
      "helpers.none(options);",
      "const own = { look(given) { log(given.url); } };\nown.look(options);",
      'const isThere = options ? { keyPrefix: "app" } : {};\nisThere.keyPrefix = "app";',
      'helpers.start({ options, keyPrefix: "app" });',
      'const context = { options };\ncontext.options = {};\ncontext.keyPrefix = "app";',
      "Object.assign({ options }, { keyPrefix });",
      "const all = [options.url];\nlast = { ...options };",
      "helpers.many(options);",
      "core.validateRedirectOrigin(options);",
      "console.log(options, options.keyPrefix);",
      "qd.createServer(options);\nqd.defineService(contract, options);\ncreateTestApp(options);",
      "const client = createClient(options);",
      "const isDone = isCluster && applyDefaults(options);",
      "last = applyDefaults(options);",
      "const made = plugins.map((plugin) => plugin(options));",
      'const copy = { ...options };\ncopy.keyPrefix = "app";',
      'if (options.keyPrefix === undefined || options.url === "") { throw new Error("no url"); }',
      "Object.freeze(options);",
      '{ const options = {};\n  options.keyPrefix = "app"; }',
    ]) {
      expectPlaces(redisKeyPrefix, app(change, SURE));
      expectPlaces(redisKeyPrefix, app(change, "", '{ url, keyPrefix: "app" }'));
    }
  });

  it("isn't touched by what only looks at it, keeps it or logs it", () => {
    const names = {
      own: ["add", "push", "unshift", "debug", "error", "fatal", "info", "log", "trace", "warn"],
      qd: ["createDispatcher", "createServer", "createTestApp", "defineService"],
    };
    for (const look of [
      ...["Array.from", "Boolean", "JSON.stringify", "Number", "Object.keys", "Promise.resolve"],
      ...["Reflect.ownKeys", "String", "console.table", "expect(made).toEqual", "structuredClone"],
      ...["new Error", "new Map", "new Set", "new WeakMap"],
      ...Object.entries(names).flatMap(([owner, all]) => all.map((name) => `${owner}.${name}`)),
    ]) {
      const code = (call: string): string => `function socketOptions() {
  const options = { ackTimeout: 500 };
  ${call}(options);
  return options;
}
`;
      const use = "createQuickdrawConnection({ url, socketOptions: socketOptions() });";
      expectPlaces(socketRetries, { [WEB]: `${code(look)}${use}\n` });
      expectPlaces(socketRetries, { [WEB]: `${code("own.tune")}${use} // here\n` });
    }
  });

  it("counts for a part of an object too, however the code gets there", () => {
    const head = 'import { createQuickdrawConnection } from "@fitzzero/quickdraw-core/client";\n';
    for (const change of [
      "options.socketOptions.retries = 3;",
      "options[part].retries = 3;",
      "Object.assign(options.socketOptions, limits);",
      "const { socketOptions } = options;\nsocketOptions.retries = 3;",
      "const { socketOptions: socket } = options;\nsocket.retries = 3;",
      "const socket = options.socketOptions;\nsocket.retries = 3;",
      "const tune = ({ socketOptions }) => { socketOptions.retries = 3; };\ntune(options);",
      "const tune = ({ socketOptions: { ...rest }, socketOptions }) => { socketOptions.retries = 3; };\ntune(options);",
      "const tune = (socket) => { socket.retries = 3; };\ntune(options.socketOptions);",
    ]) {
      expectPlaces(socketRetries, {
        [WEB]: `${head}const options = {
  url,
  socketOptions: { ackTimeout: 500 }, // here: look for \`retries\` in it
};
${change}
createQuickdrawConnection(options);
`,
      });
    }
    // Of an object that a function makes too, and more than one step inside of it
    for (const [part, given] of [
      ["", "options.socketOptions"],
      ["const same = options.socketOptions;", "same"],
      ["const { socketOptions: same } = options;", "same"],
    ] as const) {
      expectPlaces(socketRetries, {
        [WEB]: `${head}const make = () => ({ url, socketOptions: { ackTimeout: 500 } });
const options = make();
options.socketOptions.retries = 3;
${part}
createQuickdrawConnection({ url, socketOptions: ${given} }); // here: look for \`retries\` in it
`,
      });
    }
    expectPlaces(socketRetries, {
      [WEB]: `${head}const all = { web: { url, socketOptions: { ackTimeout: 500 } } }; // here
all.web.socketOptions.retries = 3;
createQuickdrawConnection(all.web);
`,
    });
    // Another object in its place is looked into as well
    expectPlaces(socketRetries, {
      [WEB]: `${head}const options = { url, socketOptions: { ackTimeout: 500 } }; // here: look for \`retries\`
options.socketOptions = limits; // here: look for \`retries\` in it
createQuickdrawConnection(options);
`,
    });
    for (const change of [
      "options.socketOptions.timeout = 5;",
      "options.retries = 3;",
      "const { url } = options;\nurl.retries = 3;",
      "const tune = ({ socketOptions: { ...rest } }) => { rest.retries = 3; };\ntune(options);",
      "const tune = ({ socketOptions }) => { socketOptions.timeout = 5; };\ntune(options);",
      "const tune = ({ url, ...socketOptions }) => { socketOptions.retries = 3; };\ntune(options);",
    ]) {
      expectPlaces(socketRetries, {
        [WEB]: `${head}const options = { url, socketOptions: { ackTimeout: 500 } };
${change}
createQuickdrawConnection(options);
`,
      });
    }
  });

  it("is hidden where what's written out can have been replaced", () => {
    const first = "{ ackTimeout: 500, retries: 0 }";
    const web = (change: string, mark: string): string => `import { limits } from "@acme/shared";
const options = ${first};
${change}
export const App = () => <QuickdrawProvider socketOptions={options} />;${mark}
`;
    for (const change of [
      "options.retries = 3;",
      "options.retries++;",
      "++options.retries;",
      "const own = { tune: (given) => { given.retries = 3; } };\nown.tune(options);",
      "validate(options);\noptions.retries = 3;",
      "delete options.retries;",
      "Object.assign(options, limits);",
      "options[name] = 3;",
    ]) {
      expectPlaces(socketRetries, {
        [WEB]: web(change, " {/* here: look for `retries` in it */}"),
      });
    }
    // A function that the code doesn't show can add something. That it replaces what is
    // written here isn't assumed.
    for (const change of ["options.ackTimeout = 1;", "validate(options);"]) {
      expectPlaces(socketRetries, { [WEB]: web(change, "") });
    }
  });

  it("is hidden when a function changes what it returns, whoever does it", () => {
    for (const body of [
      "const options = { ackTimeout: 500 }; if (isProd) { options.retries = 3; } return options;",
      "const options = { ackTimeout: 500 }; Object.assign(options, { retries: 3 }); return options;",
      "const options = { ackTimeout: 500, retries: 0 }; applyDefaults(options); return options;",
      "const options = { ackTimeout: 500 }; const isDone = applyDefaults(options); return options;",
      "const options = { ackTimeout: 500 }; const isDone = tune({ options }); return options;",
      "const options = { ackTimeout: 500 }; const it = { options }; it.options.retries = 3; return options;",
      "const options = { ackTimeout: 500 }; const it = { options }; const isDone = tune(it); return options;",
      "const options = { ackTimeout: 500 }; const isDone = tune(options); return { ...options };",
      "const options = { ackTimeout: 500 }; const isDone = tune(options); return isProd ? options : {};",
      // Held by something else, through which it can be changed
      "const options = { ackTimeout: 500 }; all = [options]; return options;",
      "const options = { ackTimeout: 500 }; last.options = options; return options;",
      "given.retries ??= 3; return given;",
      "given = { ...given, retries: 3 }; return given;",
    ]) {
      expectPlaces(socketRetries, {
        [WEB]: `function socketOptions(given) { ${body} }
createQuickdrawConnection({ url, socketOptions: socketOptions({ ackTimeout: 500 }) }); // here: look for \`retries\` in it
`,
      });
    }
    // Nothing there sets it on this object
    for (const body of [
      "options.timeout = 5; return options;",
      "const copy = { ...options }; copy.retries = 3; return options;",
      "start(options.ackTimeout); return options;",
      "const it = { options, retries: 3 }; return options;",
      "return isProd ? options : { ...options, ackTimeout: 50 };",
      "return { ...options, timeout: 5 };",
    ]) {
      expectPlaces(socketRetries, {
        [WEB]: `function socketOptions() { const options = { ackTimeout: 500 }; ${body} }
createQuickdrawConnection({ url, socketOptions: socketOptions() });
`,
      });
    }
  });

  it("is hidden for each note that asks about it, and only then", () => {
    expectPlaces(
      hookReturnsQuery,
      `function serverOptions() {
  const options = { services, db };
  if (LOG_CALLS) { options.onCall = (record) => db.callLog.create({ data: record }); }
  return options;
}
qd.createServer(serverOptions()); // here: \`onCall\` may be there: look inside
const quiet = { services, db };
quiet.trustProxy = 1;
qd.createServer(quiet);
`,
    );
    // A part of a part: the server's options still have their \`socket\`
    expectPlaces(
      connectionRecovery,
      `const options = { services, socket: { pingInterval: 5_000 } };
if (isProd) { options.socket.connectionStateRecovery = {}; } // here
qd.createServer(options);
`,
    );
    expectPlaces(selfListPolicy, {
      [API]: `import { chatContract } from "@project/shared";
function mine(isPrivate) { const list = { where }; if (isPrivate) { list.scopeAccess = "self"; } return list; }
const lists = { starred: { anchor: team } };
lists.recent = { scopeAccess: "self" }; // here: which lists of \`chatService\` are here
qd.defineService(chatContract, { access: policy, collections: { mine: mine(true) } }); // here: \`mine\` of \`chatService\`: the code doesn't show whether
qd.defineService(chatContract, { access: policy, collections: lists });
`,
      [SHARED]: `import { defineContract } from "@fitzzero/quickdraw-core";
export const chatContract = defineContract("chatService", { methods: {}, collections: { mine: {}, starred: {}, recent: {} } });
`,
    });
  });

  it("is hidden when another package's part is set on it, for the notes that ask who made it", () => {
    const head = `import { presets } from "@acme/shared";
import { createQuickdrawConnection } from "@fitzzero/quickdraw-core/client";
import { socketAuth, validateRedirectOrigin } from "@fitzzero/quickdraw-core/server/auth";
`;
    const calls: [UpgradeNote, string][] = [
      [connectionRecovery, "qd.createServer(options);"],
      [socketRetries, "createQuickdrawConnection(options);"],
      [codespacesOrigin, "validateRedirectOrigin(origin, options);"],
      [devSignInEnv, "socketAuth(options);"],
    ];
    for (const [note, call] of calls) {
      for (const set of ["presets", "{ cors }, presets.local"]) {
        expectPlaces(
          note,
          `${head}const options = { cors };
Object.assign(options, ${set});
${call} // here: look inside
`,
        );
      }
      expectPlaces(
        note,
        `${head}const options = {};
Object.assign(options, { cors });
options.cors = presets.cors;
${call}
`,
      );
    }
    for (const [socket, mark] of [
      ["presets.socket", " // here: look inside"],
      ["{ cors }", ""],
    ] as const) {
      expectPlaces(
        connectionRecovery,
        `${head}const options = { services };
options.socket = ${socket};
qd.createServer(options);${mark}
`,
      );
    }
  });

  it("is looked for in every file that has it", () => {
    expectPlaces(redisKeyPrefix, {
      [API]: `import { setupRedisAdapter } from "@fitzzero/quickdraw-core/server";
import { more, options, others } from "./options";
await setupRedisAdapter(io, options); // here: look inside
await setupRedisAdapter(io, more); // here: look inside
await setupRedisAdapter(io, others); // here: without \`keyPrefix\`
`,
      "apps/api/src/options.ts": `export const options = { url };
export const others = { url };
const more = { url };
export { more };
`,
      "apps/api/src/cluster.ts": `import { more, options } from "./options";
if (isCluster) { options.keyPrefix = "app"; }
more.keyPrefix = "app";
const others = {};
others.keyPrefix = "app";
`,
    });
  });
});

/** The other ways for code to reach an object, or to set something on it. */
describe("an object that the code changes somewhere else, or without `=`", () => {
  const config = `export const options = { ackTimeout: 500 };
const local = { ackTimeout: 500 };
export { local as handedOn };
export default 1;
`;
  const app = (change: string, more: Record<string, string> = {}): Files => ({
    "apps/web/src/config.ts": config,
    "apps/web/src/barrel.ts": 'export { options as socket } from "./config";\n',
    "apps/web/src/all.ts": 'export * from "./config";\n',
    // Without a `from`: of what the file imports itself
    "apps/web/src/again.ts": 'import { options } from "./config";\nexport { options as again };\n',
    "apps/web/src/change.ts": `${change}\n`,
    ...more,
  });
  const use = (name: string, mark = " {/* here: look for `retries` in it */}"): string =>
    `import { ${name} } from "./config";
export const App = () => <QuickdrawProvider socketOptions={${name}} />;${mark}
`;

  it("is found under the name that another file has for it", () => {
    for (const change of [
      'import { options as shared } from "./config";\nshared.retries = 3;',
      'import { options as shared } from "./config";\nObject.assign(shared, { retries: 3 });',
      'import * as config from "./config";\nconfig.options.retries = 3;',
      'import * as config from "./all";\nconfig.options.retries = 3;',
      'import * as config from "./config";\nconst own = config.options;\nown.retries = 3;',
      'import { socket } from "./barrel";\nsocket.retries = 3;',
      'import { socket as own } from "./barrel";\nown.retries = 3;',
      'import { options } from "./all";\noptions.retries = 3;',
      'import { again } from "./again";\nagain.retries = 3;',
      'import { again as own } from "./again";\nown.retries = 3;',
      'const { options } = await import("./config");\noptions.retries = 3;',
      'const { options: own } = await import("./config");\nown.retries = 3;',
      'const config = await import("./config");\nconfig.options.retries = 3;',
    ]) {
      expectPlaces(socketRetries, app(change, { [WEB]: use("options") }));
    }
    for (const change of [
      'import { handedOn } from "./config";\nhandedOn.retries = 3;',
      'import { handedOn as own } from "./config";\nown.retries = 3;',
      'import * as config from "./config";\nconfig.handedOn.retries = 3;',
    ]) {
      expectPlaces(socketRetries, app(change, { [WEB]: use("handedOn") }));
    }
    // Something else has that name there, or only something else is set
    for (const change of [
      'import { options as shared } from "./config";\nshared.timeout = 3;',
      'import { options as shared } from "./other";\nshared.retries = 3;',
      'import { handedOn as options } from "./config";\noptions.retries = 3;',
      'import * as config from "./other";\nconfig.options.retries = 3;',
      "const config = { options: {} };\nconfig.options.retries = 3;",
      'const shared = {};\nshared.retries = 3;\nimport { options } from "./config";',
    ]) {
      expectPlaces(socketRetries, app(change, { [WEB]: use("options", "") }));
    }
  });

  it("is found when it's set without `=`", () => {
    const head = `import { validateRedirectOrigin } from "@fitzzero/quickdraw-core/server/auth";
const options = { allowed: [] };
`;
    const call = "\nvalidateRedirectOrigin(origin, options);\n";
    for (const change of [
      'Object.defineProperty(options, "allowCodespaces", { value: true }); // here: has no effect',
      "Object.defineProperties(options, { allowCodespaces: { value: true } }); // here",
      'Reflect.set(options, "allowCodespaces", true); // here: has no effect',
      'Reflect.defineProperty(options, "allowCodespaces", { value: isDev }); // here: has no effect',
      "({ isOpen: options.allowCodespaces } = env); // here: has no effect",
      "[options.allowCodespaces] = flags; // here: has no effect",
      'options["allowCodespaces"] ??= true; // here: has no effect',
      'Reflect.set(options, "allowCodespaces", false);',
      'Object.defineProperty(options, "allowCodespaces", { value: false });',
      'Reflect.set(options, "allowed", true);',
      'Reflect.get(options, "allowCodespaces", true);',
      'Reflect.deleteProperty(options, "allowCodespaces");',
      "({ isOpen: options.allowed } = env);",
      "({ isOpen: options.allowCodespaces });",
      "[options.allowCodespaces].map(log);",
    ]) {
      expectPlaces(codespacesOrigin, `${head}${change}${call}`);
    }
    // The descriptors are nobody's options
    expectPlaces(
      codespacesOrigin,
      `${head}Object.defineProperties(options, { allowCodespaces: { value: false } });${call}`,
    );
    const shared = `${head}const all = { allowCodespaces: { value: isDev } };
Object.defineProperties(options, all); // here: has no effect
`;
    expectPlaces(codespacesOrigin, `${shared}${call}`);
    // Or they stand in another file, and the one with the call doesn't have the name
    const listed = (file: string, list: string): Files => ({
      [API]: file,
      "apps/api/src/all.ts": `export const all = ${list};\n`,
    });
    const defines = (mark: string): string =>
      `import { all } from "./all";\n${head}Object.defineProperties(options, all);${mark}${call}`;
    expectPlaces(
      codespacesOrigin,
      listed(defines(" // here: has no effect"), "{ allowCodespaces: { value: isDev } }"),
    );
    expectPlaces(codespacesOrigin, listed(defines(""), "{ allowCodespaces: { value: false } }"));
    // What is added to them can be another value for it, so the list is named itself
    expectPlaces(
      codespacesOrigin,
      `${head}const all = {
  allowCodespaces: { value: isDev }, // here: doesn't show whether it goes to
};
Object.assign(all, more);
Object.defineProperties(options, all);${call}`,
    );
    const connect = (
      change: string,
      mark = " // here: built somewhere else: look for `retries` in it",
    ): string =>
      `import { createQuickdrawConnection } from "@fitzzero/quickdraw-core/client";
const options = { url };
${change}${mark}
createQuickdrawConnection(options);
`;
    for (const change of [
      "({ socketOptions: options.socketOptions } = env);",
      "({ socket: options.socketOptions } = env);",
      "[options.socketOptions] = all;",
      'Object.defineProperty(options, "socketOptions", { get: () => env.SOCKET });',
      'Reflect.defineProperty(options, "socketOptions", { value: env.SOCKET });',
      "Object.defineProperties(options, { socketOptions: { get: () => env.SOCKET } });",
    ]) {
      expectPlaces(socketRetries, connect(change));
    }
    for (const value of ["{ retries: 3 }", "{ retries: 0 }"]) {
      const mark = value.includes("3") ? " // here" : "";
      for (const change of [
        `Object.defineProperties(options, { socketOptions: { value: ${value} } });`,
        `Object.defineProperty(options, "socketOptions", { value: ${value} });`,
        `Reflect.set(options, "socketOptions", ${value});`,
      ]) {
        expectPlaces(socketRetries, connect(change, mark));
      }
      // In another file it's named there, where the value stands
      expectPlaces(socketRetries, {
        [API]: `import { all } from "./all";\n${connect("Object.defineProperties(options, all);", "")}`,
        "apps/api/src/all.ts": `export const all = { socketOptions: { value: ${value} } };${mark}\n`,
      });
    }
    const recovery = (change: string): string => `${QD}const options = { services, socket: {} };
${change} // here
qd.createServer(options);
`;
    for (const change of [
      'Object.defineProperty(options.socket, "connectionStateRecovery", { value: {} });',
      'Reflect.set(options.socket, "connectionStateRecovery", {});',
      "({ recovery: options.socket.connectionStateRecovery } = env);",
    ]) {
      expectPlaces(connectionRecovery, recovery(change));
      expect(edited(connectionRecovery, recovery(change))).toBe(recovery(change));
    }
  });
});

/** What no code of the app's shows, on its way through the app's own functions and files. */
describe("another package's object", () => {
  const head = `import { preset } from "@acme/shared";
import { validateRedirectOrigin } from "@fitzzero/quickdraw-core/server/auth";
import { handed } from "./barrel";
import fixed from "./preset.json";
`;
  const files = (code: string): Files => ({
    [API]: `${head}${code}\n`,
    "apps/api/src/barrel.ts":
      'export * from "./own";\nexport * from "@acme/shared";\nexport const shown = {};\n',
    "apps/api/src/own.ts": "export const own = { allowed: [] };\n",
  });

  it("is asked about where a function of the app's hands it on", () => {
    const LOOK = " // here: `allowCodespaces` may be there: look inside";
    const check = "validateRedirectOrigin(origin, options)";
    for (const code of [
      `const start = (options = preset) => ${check};${LOOK}\nstart();`,
      `const start = (options) => ${check};${LOOK}\nstart(preset);`,
      `const start = (options) => ${check};${LOOK}\nstart({ allowed: [], ...preset });`,
      `const start = ({ options = preset }) => ${check};${LOOK}\nstart({});`,
      `const start = ({ options }) => ${check};${LOOK}\nstart({ options: preset.origins });`,
      `const start = ({ options }) => ${check};${LOOK}\nstart(preset);`,
      `function inner(options) { return ${check}; }${LOOK}\nfunction start(given) { return inner(given); }\nstart(preset);`,
      `const start = (given) => { const options = given.origins; return ${check}; };${LOOK}\nstart(preset);`,
      `validateRedirectOrigin(origin, handed);${LOOK}`,
      `validateRedirectOrigin(origin, { ...handed.origins });${LOOK}`,
      `validateRedirectOrigin(origin, fixed);${LOOK}`,
      `validateRedirectOrigin(origin, { ...fixed, allowed: [] });${LOOK}`,
      `const start = (given) => { const { origins } = given; return validateRedirectOrigin(origin, origins); };${LOOK}\nstart(preset);`,
      // Nothing of another package's gets there
      `const start = (options) => ${check};\nstart({ allowed: [] });`,
      `const start = (options = {}) => ${check};\nstart(given);`,
      `const start = (options, more = preset) => ${check};\nstart({ allowed: [] }, preset);`,
      `export const start = (options) => ${check};`,
      `const start = (options) => ${check};\nconst other = (options) => options;\nother(preset);`,
      `const start = ({ options, more }) => ${check};\nstart({ options: {}, more: preset });`,
    ]) {
      expectPlaces(codespacesOrigin, files(code));
    }
    expectPlaces(codespacesOrigin, {
      ...(files("") as Record<string, string>),
      [API]: `${head}import { own, shown } from "./barrel";
validateRedirectOrigin(origin, own);
validateRedirectOrigin(origin, shown);
`,
    });
  });

  it("is asked about where it's spread into the provider", () => {
    expectPlaces(socketRetries, {
      [WEB]: `import { preset } from "@acme/shared";
import { QuickdrawProvider } from "@fitzzero/quickdraw-core/client";
import { Other } from "@acme/shared";
const own = { url: "/", socketOptions: { ackTimeout: 500 } };
export const pages = [
  <QuickdrawProvider {...preset} />, // here: \`socketOptions.retries\` may be there: look inside
  <QuickdrawProvider url="/" {...preset.socket}>{children}</QuickdrawProvider>, // here
  <QuickdrawProvider socketOptions={{}} {...preset} />, // here
  <QuickdrawProvider {...preset} socketOptions={{}} />,
  <QuickdrawProvider {...preset} url="/" />, // here
  <QuickdrawProvider {...own} />,
  <QuickdrawProvider url="/" />,
  <Other {...preset} />,
];
`,
    });
  });
});

/** A function of the app's own is followed. What its parameters hold stands in the call. */
describe("an option that a function hands on", () => {
  const redis = (
    helper: string,
    use: string,
    mark = "",
  ): string => `import { setupRedisAdapter } from "@fitzzero/quickdraw-core/server";
import { shared } from "@acme/shared";
${helper}
await setupRedisAdapter(io, ${use});${mark}
`;
  const SURE = " // here: `setupRedisAdapter` without `keyPrefix`";
  const HIDDEN = " // here: look inside";

  it("is looked for in what a pattern leaves over, and on both sides of `??` and `||`", () => {
    const [bare, full] = ["{ url }", '{ url, keyPrefix: "app" }'];
    for (const [helper, use, mark] of [
      [`const { url, ...options } = ${full};`, "options", ""],
      [`const { url, ...options } = ${bare};`, "options", SURE],
      // The pattern took it out
      [`const { keyPrefix, ...options } = ${full};`, "options", SURE],
      [`const { keyPrefix: name, ...options } = ${full};`, "options", SURE],
      ["const { url, ...options } = shared;", "options", HIDDEN],
      [`const { ...options } = ${full};`, "options", ""],
      ["const [first, ...options] = all;", "options", HIDDEN],
      [`const given = ${full};`, "given ?? {}", HIDDEN],
      [`const given = ${bare};`, "given ?? {}", SURE],
      [`const mine = ${full};`, "mine || {}", HIDDEN],
      [`const mine = ${bare};`, "mine || {}", SURE],
      ["", "{ url } || {}", SURE],
      [`const mine = ${full};`, `mine || ${full}`, ""],
      [`const mine = ${full};`, `{ url, ...(mine ?? ${full}) }`, ""],
      ["const mine = undefined;", `mine ?? ${full}`, HIDDEN],
    ] as const) {
      const found = redisKeyPrefix.detect(noteApp(redis(helper, use)));
      const expected = mark === "" ? [] : [mark === SURE ? "without" : "keyPrefix"];
      expect(found.map(({ detail }) => detail)).toEqual(
        expected.map((words) => expect.stringContaining(words)),
      );
      if (mark === HIDDEN) {
        expect(found[0]?.detail).not.toContain("without");
      }
    }
    // An option of an option that is set later has no value that the code shows
    expectPlaces(
      socketRetries,
      `const config = { socket: { retries: 0 } };
config.socket.retries = 3;
createQuickdrawConnection({ url, socketOptions: { retries: config.socket.retries } }); // here: look for
const other = { socket: { retries: 0 } };
other.socket.timeout = 3;
createQuickdrawConnection({ url, socketOptions: { retries: other.socket.retries } });
`.replace("// here: look for", "// here"),
    );
  });

  it("is there only when this call gives it", () => {
    const helpers = [
      "const optionsOf = ({ url, keyPrefix }) => ({ url, keyPrefix });",
      "const optionsOf = ({ url, keyPrefix: prefix } = {}) => ({ url, keyPrefix: prefix });",
      "function optionsOf(given) { return { url: given.url, keyPrefix: given.keyPrefix }; }",
      "function optionsOf(given) { const { url, keyPrefix } = given; return { url, keyPrefix }; }",
      "function optionsOf(given) { const prefix = given.keyPrefix; return { keyPrefix: prefix }; }",
      "const optionsOf = (given) => ({ pingInterval, ...given });",
      "const optionsOf = ({ pingInterval, ...rest }) => ({ ...rest });",
      "const inner = ({ keyPrefix }) => ({ keyPrefix });\nconst optionsOf = (given) => inner({ keyPrefix: given.keyPrefix });",
    ];
    for (const helper of helpers) {
      expectPlaces(redisKeyPrefix, redis(helper, "optionsOf({ url })", SURE));
      expectPlaces(redisKeyPrefix, redis(helper, "optionsOf({ url, keyPrefix: undefined })", SURE));
      expectPlaces(redisKeyPrefix, redis(helper, 'optionsOf({ url, keyPrefix: "app" })'));
      expectPlaces(redisKeyPrefix, redis(helper, "optionsOf(shared)", HIDDEN));
      expectPlaces(redisKeyPrefix, redis(helper, "optionsOf({ url, ...shared })", HIDDEN));
    }
    for (const [use, mark] of [
      ["byPlace(url)", SURE],
      ["byPlace(url, undefined)", SURE],
      ['byPlace(url, "app")', ""],
      ["byPlace(...pair)", HIDDEN],
      ["withDefault(url)", ""],
      ["withDefault(url, undefined)", ""],
    ] as const) {
      const helper = `const byPlace = (url, keyPrefix) => ({ url, keyPrefix });
const withDefault = (url, keyPrefix = "app") => ({ url, keyPrefix });`;
      expectPlaces(redisKeyPrefix, redis(helper, use, mark));
    }
    // Set by this call and not by a function: it's there, whatever it holds when it runs
    expectPlaces(
      redisKeyPrefix,
      redis(
        "const start = (keyPrefix) => setupRedisAdapter(io, { url, keyPrefix });",
        '{ keyPrefix: "app" }',
      ),
    );
  });

  it("may be missing when only one side of a condition in a function has it", () => {
    const [bare, full] = ["{ url }", '{ url, keyPrefix: "app" }'];
    const some = '...(isProd ? { keyPrefix: "app" } : {})';
    for (const [helper, use] of [
      [`function optionsOf() { return isProd ? ${full} : ${bare}; }`, "optionsOf()"],
      [`const optionsOf = () => (isProd ? ${bare} : ${full});`, "optionsOf()"],
      [`const optionsOf = () => ({ url, ${some} });`, "optionsOf()"],
      ['const optionsOf = () => ({ url, ...(isProd && { keyPrefix: "app" }) });', "optionsOf()"],
      [`const optionsOf = () => (isProd && ${full}) || ${bare};`, "optionsOf()"],
      [`const optionsOf = (given) => given ?? ${full};`, "optionsOf({ url })"],
      [`const optionsOf = (isOn) => (isOn ? ${full} : ${bare});`, "optionsOf(false)"],
      // Handed on only when it's given: which side this call takes isn't looked at
      [
        "const optionsOf = ({ name }) => ({ url, ...(name ? { keyPrefix: name } : {}) });",
        'optionsOf({ name: "app" })',
      ],
      ['const optionsOf = () => ({ url, keyPrefix: isProd ? "app" : undefined });', "optionsOf()"],
      ['const optionsOf = () => ({ url, keyPrefix: isProd && "app" });', "optionsOf()"],
      [
        "const optionsOf = (name) => ({ url, keyPrefix: name });",
        'optionsOf(isProd ? "app" : undefined)',
      ],
      [
        'const nameOf = () => (isProd ? "app" : undefined);\nconst optionsOf = () => ({ url, keyPrefix: nameOf() });',
        "optionsOf()",
      ],
      [
        'function optionsOf() { let name; if (isProd) { name = "app"; } return { url, keyPrefix: name }; }',
        "optionsOf()",
      ],
      [
        'function nameOf() { if (isProd) { return "app"; } }\nconst optionsOf = () => ({ url, keyPrefix: nameOf() });',
        "optionsOf()",
      ],
      [
        `const all = { ${some} };\nconst optionsOf = () => ({ url, keyPrefix: all.keyPrefix });`,
        "optionsOf()",
      ],
      [
        `const optionsOf = () => ({ ...${full}, ...(isProd ? { keyPrefix: undefined } : {}) });`,
        "optionsOf()",
      ],
      ["const merge = (a, b) => ({ ...a, ...b });", `merge({ url }, { ${some} })`],
      [`const good = () => (${full});\nconst bad = () => (${bare});`, "isProd ? good() : bad()"],
      [`const { other, ...options } = { url, ${some} };`, "options"],
      [
        `const config = () => (isProd ? { redis: ${full} } : { redis: ${bare} });`,
        "config().redis",
      ],
      [
        `const config = () => (isProd ? { redis: ${bare} } : { redis: ${full} });`,
        "config().redis",
      ],
      [
        `const config = () => ({ redis: isProd ? ${full} : ${bare} });\nconst { redis: own } = config();`,
        "own",
      ],
      [
        `const config = () => ({ redis: { url, ${some} } });\nconst own = config().redis;`,
        "{ ...own }",
      ],
      [
        "const redisOf = ({ redis }) => redis;",
        `redisOf(isProd ? { redis: ${full} } : { redis: ${bare} })`,
      ],
      ['const KEY = "keyPrefix";', '{ url, ...(isProd ? { [KEY]: "app" } : {}) }'],
      ["const optionsOf = () => ({ url, keyPrefix: env.NAME || undefined });", "optionsOf()"],
      [`const config = () => (isProd ? { redis: ${full} } : {});`, "{ url, ...config().redis }"],
      [
        `const config = () => (isProd ? { redis: ${full} } : { redis: ${bare} });
const all = () => ({ ...config(), port });`,
        "all().redis",
      ],
      [`const { port, ...config } = { port, redis: { url, ${some} } };`, "config.redis"],
      // A value that the code doesn't show can be `undefined`
      ["const optionsOf = () => ({ url, keyPrefix: env.NAME });", "optionsOf()"],
      ["const optionsOf = (name) => ({ url, keyPrefix: name ?? env.NAME });", "optionsOf()"],
      ["const optionsOf = (name) => ({ url, keyPrefix: name });", "optionsOf(outside(env))"],
      ["const optionsOf = (name) => ({ url, keyPrefix: name });", "optionsOf(await name)"],
      ["const optionsOf = (name) => ({ url, keyPrefix: name });", 'optionsOf(names["app"])'],
      ["const optionsOf = (name) => ({ url, keyPrefix: name });", "optionsOf(void 0)"],
      ["const optionsOf = () => ({ url, get keyPrefix() { return env.NAME; } });", "optionsOf()"],
      // One that is written as `undefined` takes the earlier one away
      [
        `const optionsOf = (given) => ({ ...${full}, ...given });`,
        'optionsOf({ keyPrefix: isProd ? "b" : undefined })',
      ],
      [
        `const optionsOf = (given) => ({ ...${full}, ...given });`,
        'optionsOf(isProd ? { keyPrefix: "b" } : { keyPrefix: undefined })',
      ],
      [
        `const optionsOf = (given) => ({ ...${full}, ...given });`,
        "optionsOf({ url, ...(isProd ? { keyPrefix: undefined } : {}) })",
      ],
      [
        `const own = { url };\nown.keyPrefix = env.NAME;\nconst optionsOf = () => ({ ...${full}, ...own });`,
        "optionsOf()",
      ],
      [
        `const optionsOf = ({ name, ...given }) => ({ ...${full}, ...given, keyPrefix: name });`,
        'optionsOf({ url, ...(isProd ? { name: "b" } : {}) })',
      ],
    ] as const) {
      expectPlaces(redisKeyPrefix, redis(helper, use, HIDDEN));
    }
    for (const [helper, use] of [
      // There on both sides, or whatever the condition comes to
      [`const optionsOf = () => (isProd ? ${full} : ${full});`, "optionsOf()"],
      [`const optionsOf = () => ({ url, ${some}, keyPrefix: "b" });`, "optionsOf()"],
      [`const optionsOf = () => ({ url, keyPrefix: "b", ${some} });`, "optionsOf()"],
      ['const optionsOf = () => ({ url, keyPrefix: isProd ? "a" : "b" });', "optionsOf()"],
      ['const optionsOf = (name) => ({ url, keyPrefix: name ?? "app" });', "optionsOf()"],
      ["const optionsOf = (name) => ({ url, keyPrefix: `${name}-app` });", "optionsOf()"],
      [
        'function nameOf() { log(); return isProd ? "a" : "b"; }\nconst optionsOf = () => ({ url, keyPrefix: nameOf() });',
        "optionsOf()",
      ],
      [`const optionsOf = (given) => ({ ...${full}, ...given });`, `optionsOf({ ${some} })`],
      // Written in the call itself, or in a `const`, by somebody who knows of the option
      ["", "{ url, keyPrefix: env.NAME }"],
      ["", "{ url, keyPrefix: env.NAME ?? env.OTHER }"],
      ["", "{ url, keyPrefix: nameOf(env) }"],
      ["const options = { url, keyPrefix: env.NAME };", "options"],
      ["const options = { url, keyPrefix: env.NAME };", "{ ...options }"],
      ["const config = { redis: { url, keyPrefix: env.NAME } };", "config.redis"],
    ] as const) {
      expectPlaces(redisKeyPrefix, redis(helper, use));
    }
    // The object that the function takes it from is shown, and has none
    const without =
      "const all = { url };\nconst optionsOf = () => ({ url, keyPrefix: all.keyPrefix });";
    expectPlaces(redisKeyPrefix, redis(without, "optionsOf()", SURE));
    expectPlaces(redisKeyPrefix, {
      [API]: redis('import * as config from "./config";', "config.redis"),
      "apps/api/src/config.ts": `export const redis = ${full};\n`,
    });
  });

  it("may be missing for a condition in the call itself, or in a `const`, too", () => {
    const [bare, full] = ["{ url }", '{ url, keyPrefix: "app" }'];
    const some = '...(isProd ? { keyPrefix: "app" } : {})';
    const DECIDES = " // here: `keyPrefix` can have more than one value here, or none";
    for (const [helper, use, mark] of [
      ["", `isProd ? ${full} : ${bare}`, DECIDES],
      ["", `isProd ? ${bare} : ${full}`, DECIDES],
      ["", `{ url, ${some} }`, DECIDES],
      ["", '{ url, ...(isProd && { keyPrefix: "app" }) }', DECIDES],
      ["", '{ url, keyPrefix: isProd ? "app" : undefined }', DECIDES],
      ["", '{ url, keyPrefix: isProd && "app" }', DECIDES],
      ["", "{ url, keyPrefix: isProd ? env.NAME : undefined }", DECIDES],
      ["", "{ url, ...(isProd ? { keyPrefix: env.NAME } : {}) }", DECIDES],
      ["", "isProd ? { url, keyPrefix: env.NAME } : { url, keyPrefix: undefined }", DECIDES],
      [
        "",
        'isProd ? { url, keyPrefix: env.NAME } : { url, keyPrefix: isOpen ? "a" : undefined }',
        DECIDES,
      ],
      ["", 'isProd ? { url, keyPrefix: env.NAME } : { url, keyPrefix: "app" }', ""],
      ["", "{ url, keyPrefix: env.NAME || undefined }", DECIDES],
      ["", `{ ...${full}, ...(isProd ? { keyPrefix: undefined } : {}) }`, DECIDES],
      [`const options = isProd ? ${full} : ${bare};`, "options", DECIDES],
      [`const options = { url, ${some} };`, "{ ...options }", DECIDES],
      [
        'const name = isProd ? "app" : undefined;\nconst options = { url, keyPrefix: name };',
        "options",
        DECIDES,
      ],
      [`const good = () => (${full});`, `isProd ? ${full} : isOpen ? good() : ${bare}`, DECIDES],
      [`const config = isProd ? { redis: ${full} } : { redis: ${bare} };`, "config.redis", DECIDES],
      [`const config = isProd ? { redis: ${bare} } : { redis: ${full} };`, "config.redis", HIDDEN],
      [`const all = { url, ${some} };`, "{ url, keyPrefix: all.keyPrefix }", DECIDES],
      [
        "const all = { ...(isProd ? { keyPrefix: env.NAME } : {}) };",
        "{ url, keyPrefix: all.keyPrefix }",
        DECIDES,
      ],
      ["const all = { url };", "{ url, keyPrefix: all.keyPrefix }", DECIDES],
      [`const all = ${full};`, "{ url, keyPrefix: all.keyPrefix }", ""],
      ["const all = { keyPrefix: env.NAME };", "{ url, keyPrefix: all.keyPrefix }", ""],
      ["", `isProd ? ${full} : ${full}`, ""],
      ["", `isProd ? ${full} : { url, keyPrefix: "other" }`, ""],
      ["", '{ url, keyPrefix: isProd ? "a" : "b" }', ""],
      ["", `{ ${some}, url, keyPrefix: "app" }`, ""],
      ["", `isProd ? ${bare} : { url, keyPrefix: undefined }`, SURE],
    ] as const) {
      expectPlaces(redisKeyPrefix, redis(helper, use, mark));
    }
  });

  it("can have another value than the first one that stands there", () => {
    const query = "(record) => db.call.create({ data: record })";
    const quiet = "(record) => { log(record); }";
    const head = `const toDatabase = ${query};
const quiet = ${quiet};
`;
    const LOOK = " // here: `onCall`";
    for (const [helper, use] of [
      // A parameter's default, where the call can leave it out
      [
        "const options = ({ onCall = toDatabase } = {}) => ({ services, db, onCall });",
        "options(isTest ? { onCall: quiet } : {})",
      ],
      [
        "const options = ({ onCall = toDatabase } = {}) => ({ services, db, onCall });",
        "options({ onCall: isTest ? quiet : undefined })",
      ],
      [
        "const options = (given = toDatabase) => ({ services, db, onCall: given });",
        "options(isTest ? quiet : undefined)",
      ],
      [
        "const options = ({ hooks: { given = toDatabase } = {} }) => ({ services, db, onCall: given });",
        "options({ hooks: isTest ? { given: quiet } : {} })",
      ],
      // A parameter that the function gives another value
      [
        "function options(given) { given = toDatabase; return { services, db, onCall: given }; }",
        "options(quiet)",
      ],
      [
        "function options({ given }) { if (isLive) { given = toDatabase; } return { services, db, onCall: given }; }",
        "options({ given: quiet })",
      ],
      [
        "function options({ given }) { given ??= toDatabase; return { services, db, onCall: given }; }",
        "options({ given: quiet })",
      ],
      // Another one on each side of a condition in the call itself
      ["", "{ services, db, ...(isTest ? { onCall: quiet } : { onCall: toDatabase }) }"],
      ["const all = isTest ? { given: quiet } : { given: toDatabase };", "{ onCall: all.given }"],
    ] as const) {
      const code = `${head}${helper}\nqd.createServer(${use});${LOOK}\n`;
      const found = hookReturnsQuery.detect(noteApp(code));
      expect(found.map(({ line }) => line)).toContain(4);
    }
    // Defaults and options in one object: which of the two it is depends on what this call gives
    for (const [body, given, mark] of [
      ["const all = { ...defaults, ...given };", "{ onCall: toDatabase }", "// here"],
      ["const { onCall } = { ...defaults, ...given }; const all = { onCall };", "{}", ""],
      ["const all = { ...defaults, ...given };", "{}", ""],
      ["const all = { ...defaults, ...given };", "{ onCall: quiet }", ""],
    ] as const) {
      expectPlaces(
        hookReturnsQuery,
        `const toDatabase = (record) => db.call.create({ data: record }); ${mark}
const quiet = ${quiet};
const defaults = { onCall: quiet };
function options(given) { ${body} return { services, db, onCall: all.onCall }; }
qd.createServer(options(${given}));
`,
      );
    }
    // Only something else of what it gets is set
    expectPlaces(
      hookReturnsQuery,
      `const quiet = ${quiet};
function options(given) { given.port = 1; return { services, db, onCall: given.onCall }; }
qd.createServer(options({ onCall: quiet }));
`,
    );
    // What is spread after the harmless one, in the call itself too
    for (const use of [
      "{ services, onCall: quiet, ...given }",
      "{ services, ...defaults, ...given }",
    ]) {
      const [found] = hookReturnsQuery.detect(
        noteApp(`const quiet = ${quiet};
const defaults = { onCall: quiet, onCollectionRead: quiet, onCollectionReadStart: quiet };
export const start = (given) => qd.createServer(${use});
`),
      );
      expect(found?.line).toBe(3);
    }
    // One value, however it gets there
    for (const use of [
      "options()",
      "options({ onCall: quiet })",
      "options({ onCall: undefined })",
    ]) {
      expectPlaces(
        hookReturnsQuery,
        `const quiet = ${quiet};
const options = ({ onCall = quiet } = {}) => ({ services, db, onCall });
qd.createServer(${use});
`,
      );
    }
  });

  it("isn't what a `let` held first, when a pattern declares it", () => {
    const set = (kind: string, body: string): string =>
      `${kind} { redis, name } = { redis: { url, keyPrefix: "app" }, name: "app" };\n${body}`;
    for (const [helper, use] of [
      [set("let", "if (isProd) { redis = { url }; }"), "redis"],
      [set("let", "if (isProd) { redis = { url }; }"), "{ url, ...redis }"],
      [
        `const make = () => { ${set("let", "if (isProd) { name = undefined; }")} return { url, keyPrefix: name }; };`,
        "make()",
      ],
      [
        `const make = () => { ${set("let", "if (isProd) { redis = { url }; }")} return redis; };`,
        "make()",
      ],
    ] as const) {
      expectPlaces(redisKeyPrefix, redis(helper, use, HIDDEN));
      expectPlaces(
        redisKeyPrefix,
        redis(helper.replace("let {", "const {").replace(/if \(.*?; \}/u, ""), use),
      );
    }
    expectPlaces(
      socketRetries,
      `let { retries } = { retries: 0 };
if (isProd) { retries = 3; }
createQuickdrawConnection({ url, socketOptions: { retries } }); // here
const { retries: never } = { retries: 0 };
createQuickdrawConnection({ url, socketOptions: { retries: never } });
`,
    );
  });

  it("is answered soon when functions lead to many others", () => {
    const names = [0, 1, 2, 3, 4, 5].map((level) => {
      const ways = [..."0123456789"].map((digit) => `case ${digit}: return name${level + 1}(x);`);
      return `function name${level}(x) { switch (x) { ${ways.join(" ")} } }`;
    });
    const helper = `${names.join("\n")}
const name6 = () => "app";
const optionsOf = () => ({ url, keyPrefix: name0(1) });`;
    expectPlaces(redisKeyPrefix, redis(helper, "optionsOf()", HIDDEN));
    // And when one calls itself in several places
    const resolve = `function resolve(it) {
  if (typeof it === "function") { return resolve(it()); }
  if (Array.isArray(it)) { return resolve(it[0]); }
  if (it?.env !== undefined) { return resolve(process.env[it.env] ?? it.default); }
  if (it?.secret !== undefined) { return resolve(secrets[it.secret]); }
  return it;
}`;
    expectPlaces(redisKeyPrefix, redis(resolve, "{ url, keyPrefix: resolve(config.prefix) }"));
  });

  it("is answered soon when a function calls itself in many places and hands its parameter on", () => {
    const calls = (call: string): string =>
      Array.from({ length: 30 }, (_, kind) => `    case "k${String(kind)}": return ${call};`).join(
        "\n",
      );
    const page = `import { QuickdrawProvider } from "@fitzzero/quickdraw-core/client";
export function renderNode(node, parts) {
  switch (node.type) {
${calls("<p>{node.children.map((it) => renderNode(it, parts))}</p>")}
    default: return <parts.Text {...node.props} />;
  }
}
`;
    const api = `import { initQuickdraw, resolver, setupRedisAdapter } from "@fitzzero/quickdraw-core/server";
import { createQuickdrawConnection } from "@fitzzero/quickdraw-core/client";
import { outside } from "@acme/shared";
const qd = initQuickdraw();
function visit(node, make) {
  switch (node.type) {
${calls("visit(node, make)")}
    default: return make({ levelsFor }); // here
  }
}
visit(root, resolver);
function connect(node, options) {
  switch (node.type) {
${calls("connect(node, options)")}
    default: return createQuickdrawConnection(options);
  }
}
connect(root, outside);
qd.defineService(contract, { access: policy, methods: { post: { access: visit(node, custom), handler } } });
qd.createServer({ services, onCall: (record) => visit(record, save) });
`;
    const files = { [WEB]: page, [API]: api };
    const began = performance.now();
    for (const note of NOTES) {
      note.detect(noteApp(files));
    }
    // It takes a few hundred milliseconds. A search that goes to a place again takes minutes.
    expect(performance.now() - began).toBeLessThan(20_000);
    expectPlaces(resolverReads, files);
    expect(socketRetries.detect(noteApp(files))).toHaveLength(1);
  });

  it("is a doubt then for each note that asks for something missing", () => {
    const server = (
      code: string,
    ): string => `import { createMcpHttpRouter, crud, custom, resolver } from "@fitzzero/quickdraw-core/server";
import { boardContract } from "@project/shared";
const some = (value) => (isOpen ? value : {});
${code}
`;
    const contract = (
      channel: string,
      head = "",
    ): string => `import { crud, defineContract, mutation } from "@fitzzero/quickdraw-core";
const some = (value) => (isOpen ? value : {});
${head}
export const boardContract = defineContract("boardService", {
  methods: {
    move: mutation({ input: z.object({ id: z.string() }), output: "entity" }),
    ...crud.contract({ entity, get: true }),
  },
  collections: { mine: { item: "entity", scope: "teamId" } },
  channels: { cursor: ${channel}
  },
});
`;
    const defined = (definition: string): Files => ({
      [SHARED]: contract("{ payload, requires: { room } }"),
      [API]: server(`qd.defineService(boardContract, { access: policy, ${definition}\n});`),
    });
    expectPlaces(
      mcpOrigins,
      server(
        "createMcpHttpRouter({ registry, ...some({ allowedOrigins: [web] }) }); // here: look inside",
      ),
    );
    expectPlaces(
      resolverReads,
      server('resolver({ levelsFor, ...some({ reads: ["member"] }) }); // here: look inside'),
    );
    expectPlaces(
      ownMcpRoute,
      server(
        'app.use(createMcpHttpRouter({ registry, ...some({ path: "/own" }) }));\napp.post("/mcp", handle); // here',
      ),
    );
    expectPlaces(adminEditable, {
      [SHARED]: contract(
        "{ payload, requires: { room } }",
        'admin.contract({ entity, ...some({ editable: ["title"] }) }); // here: look inside',
      ).replace("{ crud,", "{ admin, crud,"),
    });
    expectPlaces(
      callRecordStages,
      `import type { CallRecord } from "@fitzzero/quickdraw-core/server";
const more = () => (isLong ? { stages } : {});
export const record: CallRecord = { method: "move", ...more() }; // here: unless something spread into it has it
`,
    );
    expectPlaces(channelRequires, {
      [SHARED]: contract(
        "{ payload, ...some({ requires: { room } }) }, // here: look whether it has a `requires`",
      ),
    });
    expectPlaces(channelRequires, {
      [SHARED]: contract(
        "{ payload }, // here: doesn't show whether its service has an `access` for it",
      ),
      [API]: server(
        'qd.defineService(boardContract, { channels: { cursor: { handler, ...some({ access: "authenticated" }) } } });',
      ),
    });
    expectPlaces(
      rowlessMethods,
      defined(`methods: {
    ...crud.handlers(boardContract, { access: { get: { entry: "Read" } } }),
    move: { access: custom(isMember), handler, ...some({ rowless: true }) }, // here: unless a \`rowless\` that the code doesn't show
  },`),
    );
    expectPlaces(
      rowlessMethods,
      defined(`methods: {
    ...crud.handlers(boardContract, { access: { get: custom(isMember) }, ...some({ rowless: ["get"] }) }), // here: unless a \`rowless\` that the code doesn't show
    move: { access: { entry: "Contribute" }, handler },
  },`),
    );
    expectPlaces(
      selfListPolicy,
      defined(`collections: {
    mine: { scopeAccess: "self", ...some({ anchor: team }) }, // here
  },`),
    );
  });

  it("is looked for on the other side too, when a function gives one of two objects", () => {
    expectPlaces(socketRetries, {
      [WEB]: `const config = () => (isProd ? { socket: { ackTimeout } } : { socket: { retries: 3 } });
createQuickdrawConnection({ url, socketOptions: config().socket }); // here: look for \`retries\` in it
`,
    });
  });

  it("isn't there when something later sets it to `undefined`", () => {
    const helper = `const defaults = { url, keyPrefix: "app" };
const optionsOf = ({ url, keyPrefix }) => ({ url, keyPrefix });`;
    for (const [use, mark] of [
      ["{ ...defaults, keyPrefix: undefined }", SURE],
      ["{ ...defaults, ...{ keyPrefix: undefined } }", SURE],
      ["{ ...defaults, ...{ ...{ keyPrefix: undefined }, url } }", SURE],
      // The parameter that nobody gives takes the default away
      ["{ ...defaults, ...optionsOf({ url }) }", SURE],
      ['{ ...defaults, ...optionsOf({ url, keyPrefix: "b" }) }', ""],
      ["{ ...optionsOf({ url }), ...defaults }", ""],
      [
        "{ ...defaults, ...(isProd ? { keyPrefix: undefined } : {}) }",
        " // here: can have more than one value",
      ],
      ["{ ...defaults, ...{ url } }", ""],
      ["{ keyPrefix: undefined, ...shared }", HIDDEN],
      ["{ ...{ keyPrefix: undefined }, ...shared }", HIDDEN],
      ["{ ...defaults, keyPrefix: undefined, ...shared }", HIDDEN],
      ["{ ...defaults, keyPrefix: shared.keyPrefix }", ""],
    ] as const) {
      expectPlaces(redisKeyPrefix, redis(helper, use, mark));
    }
  });

  it("is no trouble where the option itself is one and the call doesn't give it", () => {
    expectPlaces(socketRetries, {
      [WEB]: `const socketOptions = ({ retries, ackTimeout }) => ({ retries, ackTimeout });
createQuickdrawConnection({ url, socketOptions: socketOptions({ ackTimeout: 500 }) });
createQuickdrawConnection({ url, socketOptions: socketOptions({ retries: 0 }) });
createQuickdrawConnection({
  url,
  socketOptions: socketOptions({
    retries: 3, // here
  }),
});
// Who calls this one isn't looked for
export const optionsOf = (retries) => ({ url, socketOptions: { retries } }); // here: look for \`retries\` in it
`,
    });
  });

  it("is asked for where the notes go into what a function makes", () => {
    const channels = (cursor: string, mark: string): Files => ({
      [SHARED]: `import { defineContract } from "@fitzzero/quickdraw-core";
const channel = (payload, requires) => ({ payload, ratePerSecond: 20, requires });
export const boardContract = defineContract("boardService", {
  methods: {},
  channels: {
    cursor: channel(z.object({ x: z.number() })),${mark}
    typing: channel(z.object({}), { room }),
  },
});
`,
      [API]: `import { boardContract } from "@project/shared";
const relay = (handler, access) => ({ access, handler });
qd.defineService(boardContract, { channels: { cursor: ${cursor}, typing: onTyping } });
`,
    });
    const words = " // here: has no `requires`, and its service no `access` for it";
    expectPlaces(channelRequires, channels("relay(onCursor)", words));
    expectPlaces(channelRequires, channels('relay(onCursor, "authenticated")', ""));
    expectPlaces(selfListPolicy, {
      [API]: `import { chatContract } from "@project/shared";
const list = ({ anchor, scopeAccess }) => ({ anchor, scopeAccess });
qd.defineService(chatContract, {
  access: policy,
  collections: {
    mine: list({ scopeAccess: "self" }), // here: \`mine\` of \`chatService\`
    byTeam: list({ anchor: team }),
  },
});
`,
      [SHARED]: `import { defineContract } from "@fitzzero/quickdraw-core";
export const chatContract = defineContract("chatService", { methods: {}, collections: { mine: {}, byTeam: {} } });
`,
    });
  });
});

/** Members of what the app calls `initQuickdraw()`, which no import of quickdraw's names. */
describe("a server or a service", () => {
  const qd = {
    "apps/api/src/qd.ts": `import { initQuickdraw } from "@fitzzero/quickdraw-core/server";
export const { createServer, defineService } = initQuickdraw();
`,
  };

  it("counts by the function's name, wherever the app has it from", () => {
    expectPlaces(hookReturnsQuery, {
      ...qd,
      [API]: `import { createServer as http } from "node:http";
import { createServer as socket } from "socket.io";
import { qd } from "lib/quickdraw";
import * as own from "./qd";
import { createServer as start } from "./qd";
qd.createServer({ onCall: (record) => db.call.create(record) }); // here
own.createServer({ onCall: (record) => db.call.create(record) }); // here
start({ onCall: (record) => db.call.create(record) }); // here
http({ onCall: (record) => db.call.create(record) });
socket({ onCall: (record) => db.call.create(record) });
`,
    });
    expectPlaces(selfListPolicy, {
      ...qd,
      [API]: `import { defineService as define } from "./qd";
define(contract, { access, collections: { mine: { scopeAccess: "self" } }, methods }); // here
`,
    });
  });

  const hook = "onCall: (record) => audit.auditLog.create({ data: record })";
  const recovery = "socket: { connectionStateRecovery: {} }";

  it("counts through a path of the app's own that this can't follow", () => {
    for (const path of ["@server/quickdraw", "src/quickdraw", "#server/quickdraw.js"]) {
      for (const [names, call] of [
        ["{ qd }", "qd.createServer"],
        ["{ createServer }", "createServer"],
        ["{ createServer as start }", "start"],
        ["* as own", "own.createServer"],
        ["qd", "qd.createServer"],
        // Whose name is another one in the file that has it
        ["{ createQuickdrawServer }", "createQuickdrawServer"],
      ] as const) {
        const app = (option: string): Files => ({
          "src/quickdraw.ts": `import { initQuickdraw } from "@fitzzero/quickdraw-core/server";
export const { createServer: createQuickdrawServer } = initQuickdraw({});
`,
          [API]: `import ${names} from "${path}";
${call}({ services, ${option} }); // here
`,
        });
        expectPlaces(hookReturnsQuery, app(hook));
        expect(hookReturnsQuery.detect(noteApp(app(hook)))[0]?.detail).toContain(
          "the code can't show",
        );
        // The code doesn't show whose server that is, so nothing is taken out
        expect(connectionRecovery.detect(noteApp(app(recovery)))[0]?.detail).toContain(
          "doesn't show which server gets this",
        );
        expect(edited(connectionRecovery, app(recovery))).toContain(recovery);
      }
    }
  });

  it("counts under any name that the app gives its function", () => {
    const own = `import { initQuickdraw } from "@fitzzero/quickdraw-core/server";
export const qd = initQuickdraw({});
export const { createServer: createQuickdrawServer, defineService: service } = qd;
export const makeServer = qd.createServer;
export const define = qd.defineService;
export { makeServer as boot };
export const bound = qd.createServer.bind(qd);
export const own = { start: qd.createServer, make: makeServer as typeof makeServer };
`;
    const imports = `import * as all from "./quickdraw";
import { boot, bound, createQuickdrawServer, define, makeServer, own, qd, service } from "./quickdraw";
import { boot as again } from "./barrel";
const { createServer: here, createServer } = qd;
const { start } = own;
const twice = makeServer;
`;
    const files = (code: string): Files => ({
      ...(service("") as Record<string, string>),
      "apps/api/src/quickdraw.ts": own,
      "apps/api/src/barrel.ts": 'export { boot } from "./quickdraw";\n',
      [API]: `import { custom } from "@fitzzero/quickdraw-core/server";
import { messageContract } from "@project/shared";
${imports}${code}`,
    });
    for (const call of [
      ...["createQuickdrawServer", "makeServer", "boot", "again", "bound", "own.start", "own.make"],
      ...["all.boot", "all.makeServer", "all.createQuickdrawServer", "all.qd.createServer"],
      ...["here", "createServer", "start", "twice", 'qd["createServer"]', "(qd.createServer)"],
    ]) {
      expectPlaces(
        hookReturnsQuery,
        files(`${call}({ services, ${hook} }); // here: the code can't show\n`),
      );
      const app = noteApp(files(`${call}({ services, ${recovery} });\n`));
      expect(connectionRecovery.detect(app).map(({ detail }) => detail)).toEqual([undefined]);
    }
    for (const call of ["service", "define", "all.define", "all.service"]) {
      expectPlaces(
        rowlessMethods,
        files(`${call}(messageContract, {
  access: policy,
  methods: { post: { access: custom(isMember), handler } }, // here: \`post\` of \`messageService\`
});
`),
      );
    }
    // A name that it only shares with one of these
    for (const call of ["own.stop", "all.qd.start", "other.boot", "start.makeServer"]) {
      const app = noteApp(
        files(`const other = { boot() {} };\n${call}({ services, ${recovery} });\n`),
      );
      expect(connectionRecovery.detect(app).map(({ detail }) => detail)).toEqual([
        "the code doesn't show which server gets this",
      ]);
    }
  });

  it("is found beside something else of that name, and under a name that is no identifier", () => {
    expectPlaces(
      hookReturnsQuery,
      `const { createServer: { port = (1 + 2) }, createDispatcher: [first] } = settings;
const makers = { [names[0]]: qd.createServer, "make(server": qd.createServer, "*": qd.createServer };
makers["make(server"]({ services, ${hook} }); // here: the code can't show
makers["*"]({ services, ${hook} }); // here: the code can't show
`,
    );
    expectPlaces(
      redisKeyPrefix,
      `import { setupRedisAdapter } from "@fitzzero/quickdraw-core/server";
export const { setupRedisAdapter: { url } } = settings;
setupRedisAdapter(io, { url }); // here
`,
    );
  });

  it("gives its tracked client away under any name too", () => {
    expectPlaces(trackedType, {
      "apps/api/src/quickdraw.ts": `import { initQuickdraw } from "@fitzzero/quickdraw-core/server";
export const { createServer: createQuickdrawServer } = initQuickdraw({});
`,
      [API]: `import type { PrismaClient } from "@prisma/client";
import { createQuickdrawServer } from "./quickdraw";
export const db = new Proxy({} as PrismaClient, onFirstUse); // here: the tracked client itself
createQuickdrawServer({ services, db });
export async function bump(prisma: PrismaClient) { // here: gets the tracked client
  await prisma.task.update({ where, data });
}
await bump(db);
`,
    });
  });

  it("counts also when another package made the `qd`, for each note that asks", () => {
    const taken = [
      'import { qd } from "@acme/shared";',
      'import { api as qd } from "@acme/shared";',
      'import { server } from "@acme/shared"; const { qd } = server;',
      'import { initQuickdraw } from "@acme/shared"; const qd = initQuickdraw();',
      'import * as qd from "@acme/shared";',
    ];
    const members = taken.map((head) => [head, "qd.defineService", "qd.createServer"]);
    const both = 'import { createServer, defineService } from "@acme/shared";';
    for (const [head = "", define = "", start = ""] of [
      ...members,
      [both, "defineService", "createServer"],
    ]) {
      const code = `${head}
import { custom } from "@fitzzero/quickdraw-core/server";
import { boardContract } from "@project/shared";
`;
      const contract = {
        [SHARED]: `import { defineContract, mutation } from "@fitzzero/quickdraw-core";
export const boardContract = defineContract("boardService", {
  methods: { move: mutation({ input: z.object({ id: z.string() }), output: "entity" }) },
  collections: { mine: {} },
  channels: { cursor: { payload } }, // CHANNEL
});
`,
      };
      expectPlaces(connectionRecovery, {
        [API]: `${code}${start}({ services, socket: { connectionStateRecovery: {} } }); // here
`,
      });
      expectPlaces(hookReturnsQuery, {
        [API]: `${code}${start}({ services, onCall: (record) => db.call.create(record) }); // here
`,
      });
      expectPlaces(rowlessMethods, {
        ...contract,
        [API]: `${code}${define}(boardContract, { access: policy, methods: { move: { access: custom(isMember), handler } } }); // here
`,
      });
      expectPlaces(selfListPolicy, {
        ...contract,
        [API]: `${code}${define}(boardContract, { access: policy, collections: { mine: { scopeAccess: "self" } } }); // here
`,
      });
      expectPlaces(channelRequires, {
        [SHARED]: (contract[SHARED] ?? "").replace("CHANNEL", "here: its service no `access`"),
        [API]: `${code}${define}(boardContract, { access: policy, channels: { cursor: { handler } } });
`,
      });
    }
  });

  it("counts when a company's package makes it, which can add the services itself", () => {
    const files = (text: string): Files => ({
      "apps/api/src/barrel.ts":
        'export { createDispatcher, createServer, createTestApp } from "@acme/shared";\n',
      [API]: text,
    });
    for (const head of [
      'import * as platform from "@acme/shared";',
      'import * as platform from "@acme/shared/server";',
      'import platform from "@acme/shared";',
      'const platform = await import("@acme/shared");',
      'import * as platform from "./barrel";',
    ]) {
      const query = "(record) => db.call.create(record)";
      expectPlaces(
        hookReturnsQuery,
        files(`${head}
platform.createServer({ modules, onCall: ${query} }); // here: the code can't show
platform.createDispatcher({ onCollectionReadStart: ${query} }); // here: the code can't show
platform.createTestApp({ modules, onCollectionRead: ${query} }); // here: the code can't show
platform.createServer({ modules, port });
`),
      );
      expectPlaces(
        trackedType,
        files(`import type { PrismaClient } from "@prisma/client";
${head}
export const db: PrismaClient = makeDb(); // here: the tracked client itself
platform.createServer({ modules, db });
export async function bump(prisma: PrismaClient) { // here: gets the tracked client
  await prisma.task.update({ where, data });
}
await bump(db);
`),
      );
      // The package can put its services in, or make another server of its own
      expectPlaces(
        connectionRecovery,
        files(`import { presets } from "@acme/shared";
${head}
platform.createServer({ services, socket: presets.socket }); // here: look inside
platform.createServer({ modules, socket: presets.socket });
`),
      );
    }
  });

  it("is asked about once when another package's call only may make it", () => {
    const hitsOf = (code: string, of: readonly UpgradeNote[] = NOTES): string[] => {
      const app = noteApp(`import { createServer, options, platform } from "@acme/shared";
${code}
`) as OpenApp;
      const notes = of.map((note) => ({ note, version: "5.0.1" }));
      return guessedOnce(detect(app, notes)).flatMap(({ note, findings }) =>
        findings.map(({ line, detail }) => `${note.id} ${String(line)} ${detail ?? ""}`),
      );
    };
    const redis = "io.adapter(createAdapter(pub, sub));\n";
    for (const call of ["createServer(options)", "platform.createServer({ port, ...options })"]) {
      const code = `${redis}${call};`;
      const [found, ...others] = hitsOf(code);
      expect(others).toEqual([]);
      expect(found).toContain("connection-recovery 3 its options are built outside of the call");
      expect(found).toContain(
        "if it makes quickdraw's server, `loader-reads-primary` and `hook-returns-query` can be about it too",
      );
    }
    // With something of a server's own it's no guess, and each note asks for itself
    const [own, ...more] = hitsOf(`${redis}createServer({ services, ...options });`);
    expect(own).not.toContain("can be about it too");
    expect(more).toHaveLength(2);
    for (const shown of ["auth: {}", "socket: {}", "onCall: log"]) {
      expect(hitsOf(`${redis}createServer({ ${shown}, ...options });`).join()).not.toContain("too");
    }
    // One note alone names no other
    const [alone, ...rest] = hitsOf("createServer(options);", [hookReturnsQuery]);
    expect(rest).toEqual([]);
    expect(alone).toMatch(/^hook-returns-query 2 .*look inside$/u);
  });

  it("is never what a library makes that is known to have no quickdraw", () => {
    for (const name of ["http-proxy", "miragejs", "restify"]) {
      for (const note of [hookReturnsQuery, connectionRecovery, loaderReadsPrimary]) {
        expectPlaces(
          note,
          `import library, { createServer } from "${name}";
import { options } from "@acme/shared";
createServer(options);
library.createServer({ ...options, port });
`,
        );
      }
    }
  });

  it("does not count as one when it's what another package exports by that name", () => {
    const handler = "{ onCall: (record) => db.call.create(record) }";
    expectPlaces(hookReturnsQuery, {
      "apps/api/src/http.ts": 'export { createServer } from "node:http";\n',
      [API]: `import * as http from "node:http";
import https from "node:https";
import { createServer } from "node:net";
import vite, { createServer as dev } from "vite";
import { createServer as again } from "./http";
const { createServer: later } = await import("node:http2");
const bundler = await import("vite");
const { createServer: start } = http;
const listen = http.createServer;
start(${handler});
listen(${handler});
http.createServer(${handler});
https.createServer(${handler});
createServer(${handler});
vite.createServer(${handler});
bundler.createServer(${handler});
dev(${handler});
again(${handler});
later(${handler});
`,
    });
    // What Node's is given is a listener, whoever made it
    expectPlaces(
      hookReturnsQuery,
      `import { createServer } from "node:http";
import express from "@acme/shared";
const app = express();
createServer(app);
`,
    );
    // The code doesn't show whether this one gets the services
    expectPlaces(
      hookReturnsQuery,
      `import { createServer, options } from "@acme/shared";
createServer({ ...options, onCall: (record) => db.call.create(record) }); // here
createServer(options); // here: look inside
`,
    );
    // The app's own function of that name may hand them on to quickdraw's
    expectPlaces(hookReturnsQuery, {
      "apps/api/src/http.ts": "export const createServer = (options) => start(options);\n",
      [API]: `import { createServer } from "./http";
createServer(${handler}); // here
`,
    });
  });
});

describe("codespaces-origin", () => {
  it("finds the option in the call, and says so when it can't see where it goes", () => {
    expectPlaces(codespacesOrigin, {
      [API]: `import { validateRedirectOrigin } from "@fitzzero/quickdraw-core/server/auth";
import { options } from "./options";
validateRedirectOrigin(origin, { allowCodespaces: isDev }); // here: has no effect any more
validateRedirectOrigin(origin, options);
validateRedirectOrigin(origin, { allowCodespaces: false });
const later = {};
later["allowCodespaces"] = isDev; // here: has no effect any more
validateRedirectOrigin(origin, later);
`,
      "apps/api/src/options.ts": `export const options = { allowCodespaces: true }; // here: has no effect any more
export const others = { allowCodespaces: true }; // here: doesn't show
`,
    });
  });

  it("says so when another package makes the options, and not for what the app hands on", () => {
    expectPlaces(
      codespacesOrigin,
      `import { validateRedirectOrigin } from "@fitzzero/quickdraw-core/server/auth";
import { origins } from "@acme/shared";
import { own } from "lib/origins";
validateRedirectOrigin(origin, origins); // here: \`allowCodespaces\` may be there: look inside
validateRedirectOrigin(origin, { ...origins.development, clientUrl }); // here
export const check = (options: Options) => validateRedirectOrigin(origin, options);
validateRedirectOrigin(origin, own);
validateRedirectOrigin(origin);
`,
    );
  });

  it("leaves an app alone that never asks quickdraw about an origin", () => {
    expectPlaces(codespacesOrigin, "export const cors = { allowCodespaces: true };\n");
  });
});

describe("redis-key-prefix", () => {
  it("finds the call also when the module is imported where it's used", () => {
    expectPlaces(
      redisKeyPrefix,
      `export async function start(io: Server) {
  const { setupRedisAdapter } = await import("@fitzzero/quickdraw-core/server");
  await setupRedisAdapter(io); // here
  await setupRedisAdapter(io, { host }); // here
  await setupRedisAdapter(io, { host, keyPrefix: "app" });
}
`,
    );
  });
});

describe("loader-reads-primary", () => {
  const LOOK = "`loadServiceAccess`: look at what it reads";
  const DOUBT = "doesn't show whether this server has a cluster adapter";
  /** All that it says, word for word. */
  const said = (files: Files) =>
    loaderReadsPrimary.detect(noteApp(files)).map(({ detail }) => detail);

  it("finds the loader of a server that is made with an adapter", () => {
    const files = {
      [API]: `import { createAdapter } from "@socket.io/redis-adapter";
import { auth } from "./auth";
qd.createServer({
  services,
  socket: { adapter: createAdapter(pub, sub) },
  auth: {
    authenticate,
    loadServiceAccess: (id) => replica.user.findUnique({ where: { id } }), // here: ${LOOK}
  },
});
qd.createServer({ services, auth, cluster });
qd.createServer({ services, auth, socket: { ...(isCluster && { adapter }) } });
qd.createServer({ services, auth, socket: { adapter } });
`,
      "apps/api/src/auth.ts": `import { loadServiceAccess } from "./grants";
export const auth = {
  authenticate,
  loadServiceAccess, // here: ${LOOK}
};
`,
    };
    expectPlaces(loaderReadsPrimary, files);
    // A loader that servers share is named once, by the server that is sure to have an adapter.
    expect(said(files)).toEqual([LOOK, LOOK]);
  });

  it("is sure of a server by its own adapter, whatever else it has or the app installs", () => {
    const auth = "auth: { authenticate, loadServiceAccess: load }";
    const own = `qd.createServer({ services, cluster, socket: { adapter }, ${auth} }); // here: ${LOOK}\n`;
    expectPlaces(loaderReadsPrimary, own);
    expect(said(own)).toEqual([LOOK]);
    // The other server has none, and the installed package is the first one's
    const manifest = JSON.stringify({
      name: "@project/api",
      dependencies: { "@socket.io/redis-adapter": "1.0.0" },
    });
    expectPlaces(loaderReadsPrimary, {
      [API]: `${own}qd.createServer({ services, ${auth} });\n`,
      "apps/api/package.json": manifest,
    });
    // Only a package.json installs one
    const alone = `qd.createServer({ services, ${auth} });\n`;
    expectPlaces(loaderReadsPrimary, { [API]: alone, "docs/cluster.json": manifest });
    expectPlaces(loaderReadsPrimary, {
      [API]: alone.replace("\n", ` // here: ${DOUBT}\n`),
      "apps/api/package.json": manifest,
    });
    // server.io!
    const later = `const server = await qd.createServer({ services, ${auth} }); // here: ${LOOK}
setupRedisAdapter(server.io!, { url });
`;
    const code = `import { setupRedisAdapter } from "@fitzzero/quickdraw-core/server";\n${later}`;
    expect(said(code)).toEqual([LOOK]);
  });

  it("follows an adapter that is set later to the server it goes on, and to no other one", () => {
    const servers = `import { createDispatcher, setupRedisAdapter } from "@fitzzero/quickdraw-core/server";
const auth = (db) => ({ authenticate, loadServiceAccess: (id) => db.user.findUnique({ where: { id } }) }); // here: ${LOOK}
const load = (id) => db.user.findUnique({ where: { id } });
const server = qd.createServer({ services, auth: auth(db) });
const bench = qd.createServer({ services, auth: { authenticate, loadServiceAccess: load } });
const jobs = createDispatcher({ services, db });
`;
    const cases = [
      `${servers}const redis = await setupRedisAdapter(server.io, { host });\n`,
      `${servers}server.io.adapter(createAdapter(pub, sub));\n`,
      `import { setupRedisAdapter } from "@fitzzero/quickdraw-core/server";
async function start() {
  return qd.createServer({
    services,
    auth: { authenticate, loadServiceAccess }, // here
  });
}
const server = await start();
await setupRedisAdapter(server.io);
`,
    ];
    for (const code of cases) {
      expectPlaces(loaderReadsPrimary, code);
      expect(said(code)).toEqual([LOOK]);
    }
  });

  it("finds a server behind an adapter that loads no grants, when somebody can sign in", () => {
    expectPlaces(
      loaderReadsPrimary,
      `qd.createServer({
  services,
  socket: { adapter },
  auth: { authenticate }, // here: no \`loadServiceAccess\`
});
qd.createServer({ services, socket: { adapter } });
`,
    );
  });

  it("says so when the code doesn't show the adapter, the loader or the server", () => {
    expectPlaces(
      loaderReadsPrimary,
      `import { makeAuth } from "@acme/auth";
export const start = (options: Options, socket: SocketOptions) => [
  qd.createServer({ ...options, services }), // here: ${DOUBT}
  qd.createServer({ services, socket, auth: { loadServiceAccess } }), // here: ${LOOK}; the code ${DOUBT}
  qd.createServer({ services, cluster, auth: { loadServiceAccess } }), // here: ${LOOK}; the code ${DOUBT}
  qd.createServer({ services, socket: { adapter }, auth: makeAuth() }), // here: \`auth.loadServiceAccess\` may be there: look inside
  qd.createServer({ services, auth: { loadServiceAccess } }),
];
const later = { services, socket: { adapter } };
later.auth = { authenticate, loadServiceAccess };
qd.createServer(later); // here: \`auth.loadServiceAccess\` may be there: look inside
`,
    );
    const server = `qd.createServer({ services, auth: { loadServiceAccess } }); // here: ${DOUBT}\n`;
    expectPlaces(loaderReadsPrimary, {
      [API]: server,
      "apps/api/src/cluster.ts": `import { setupRedisAdapter } from "@fitzzero/quickdraw-core/server";
export const join = (io: Server) => setupRedisAdapter(io, { host });
`,
    });
    // Something that isn't read here can set it: a script, or a package without quickdraw.
    expectPlaces(loaderReadsPrimary, {
      [API]: server,
      "packages/infra/package.json": '{ "dependencies": { "@socket.io/redis-adapter": "^8.3.0" } }',
    });
  });

  it("finds the server under any name, and takes neither a dispatcher nor a test's app for one", () => {
    for (const path of ["@server/quickdraw", "src/quickdraw", "#server/quickdraw.js"]) {
      expectPlaces(
        loaderReadsPrimary,
        `import { qd } from "${path}";
import { createAdapter } from "@socket.io/redis-adapter";
qd.createServer({ services, socket: { adapter: createAdapter(pub, sub) }, auth: { loadServiceAccess } }); // here: ${LOOK}
`,
      );
    }
    expectPlaces(
      loaderReadsPrimary,
      `import { setupRedisAdapter } from "@fitzzero/quickdraw-core/server";
import { createTestApp } from "@fitzzero/quickdraw-core/testing";
const { createServer: createQuickdrawServer, createDispatcher: makeJobs } = initQuickdraw();
const makeServer = qd.createServer;
const server = createQuickdrawServer({ services, auth: { loadServiceAccess } }); // here: ${LOOK}
const admin = makeServer({ services, auth: { loadServiceAccess: loadAdmin } }); // here: ${LOOK}
const jobs = makeJobs({ ...shared, services });
const forTests = () => createTestApp({ ...shared, services });
await setupRedisAdapter(server.io, { host });
await setupRedisAdapter(admin.io, { host });
`,
    );
    // A company's package that adds the services itself
    expectPlaces(
      loaderReadsPrimary,
      `import * as platform from "@acme/shared";
platform.createServer({ modules, socket: { adapter }, auth: { loadServiceAccess } }); // here: ${LOOK}
`,
    );
  });

  it("names what each server gives to a function that they share", () => {
    expectPlaces(
      loaderReadsPrimary,
      `const auth = (load) => ({ authenticate, loadServiceAccess: load });
const optionsOf = ({ adapter, load }) => ({ services, socket: { adapter }, auth: auth(load) });
qd.createServer(optionsOf({ adapter, load: loadUser })); // here: ${LOOK}
qd.createServer(optionsOf({ adapter, load: loadAdmin })); // here: ${LOOK}
qd.createServer(optionsOf({ load: loadBench }));
const withAuth = (auth) => qd.createServer({ services, socket: { adapter }, auth }); // here: \`auth.loadServiceAccess\` may be there
const partsOf = (auth) => ({ services, socket: { adapter }, auth });
qd.createServer(partsOf({ authenticate })); // here: no \`loadServiceAccess\`
`,
    );
  });

  it("names the adapter when the code doesn't show which call makes the server", () => {
    const HIDDEN = "the code doesn't show its server: look at its `auth.loadServiceAccess`";
    // A package whose code isn't here makes it
    expectPlaces(
      loaderReadsPrimary,
      `import { startServer } from "@acme/shared";
import { createAdapter } from "@socket.io/redis-adapter"; // here: ${HIDDEN}
startServer({ services, socket: { adapter: createAdapter(pub, sub) }, auth: { loadServiceAccess } });
`,
    );
    expectPlaces(
      loaderReadsPrimary,
      `import { setupRedisAdapter } from "@fitzzero/quickdraw-core/server";
const makeServer = pick(qd);
const server = makeServer({ services, auth: { loadServiceAccess } });
await setupRedisAdapter(server.io); // here: ${HIDDEN}
const { createAdapter } = await import("@socket.io/cluster-adapter"); // here: ${HIDDEN}
`,
    );
    // Neither a test, nor an adapter of another library
    expectPlaces(loaderReadsPrimary, {
      [API]: `import { startServer } from "@acme/shared";
import { instrument } from "@socket.io/admin-ui";
import { PrismaPg } from "@prisma/adapter-pg";
startServer({ services, auth: { loadServiceAccess } });
`,
      "apps/api/src/nodes.test.ts": `import { createAdapter } from "@socket.io/redis-adapter";
other.io.adapter(createAdapter(pub, sub));
`,
    });
  });

  it("leaves an app on one server alone, and what is no server that runs", () => {
    expectPlaces(loaderReadsPrimary, {
      [API]: `import { createServer } from "node:http";
import { PrismaPg } from "@prisma/adapter-pg";
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
const server = qd.createServer({
  services,
  socket: { pingInterval: 25_000 },
  auth: { authenticate, loadServiceAccess },
  ...(tracer === undefined ? {} : { tracing }),
});
const isLocal = server.io.adapter() === initial;
createServer(app).listen(port);
export const makeJobs = (options: Options) => qd.createDispatcher({ ...options, services });
`,
      "package.json": '{ "dependencies": { "@prisma/adapter-pg": "^7.0.0" } }',
      "apps/api/src/__tests__/nodes.ts": `import { createTestApp } from "@fitzzero/quickdraw-core/testing";
await createTestApp({ services, socket: { adapter }, auth: { loadServiceAccess } });
const node = qd.createServer({ services, socket: { adapter }, auth: { loadServiceAccess } });
other.io.adapter(createAdapter(pub, sub));
`,
    });
  });
});

describe("mcp-text-answers", () => {
  const server = `import { createMcpRegistry } from "@fitzzero/quickdraw-core/server/mcp";
export const registry = createMcpRegistry({ services, dispatcher });
`;

  it("finds what parses an answer's text, and no other JSON", () => {
    expectPlaces(mcpTextAnswers, {
      [API]: server,
      "apps/api/src/agent.ts": `const result = await client.callTool({ name: "report" });
JSON.parse(result.content[0].text); // here
JSON.parse(result.content[0]?.text ?? "null"); // here
const first = result.content[0].text;
JSON.parse(first); // here
const plainText = (text: string) => JSON.parse(text); // here
JSON.parse(line);
JSON.parse(await response.text());
const text = await response.text();
JSON.parse(text);
`,
      "apps/api/src/config.ts": "export const config = (text: string) => JSON.parse(text);\n",
    });
  });

  it("leaves an app alone that serves no tools with quickdraw", () => {
    expectPlaces(
      mcpTextAnswers,
      "const result = await client.callTool({ name });\nJSON.parse(result.content[0].text);\n",
    );
  });
});

describe("page-asks-a-kit", () => {
  const shared = {
    [SHARED]: `import { crud, defineContract, mutation, validate } from "@fitzzero/quickdraw-core";
export const task = defineContract("taskService", {
  entity: row,
  methods: {
    ...crud.contract({ entity: row, update: { input: patch } }),
    rename: mutation({ input: renameSchema, output: "entity" }),
  },
});
`,
  };

  it("finds a page that asks a kit's schema, and none that asks the app's own", () => {
    expectPlaces(pageAsksAKit, {
      ...shared,
      "apps/web/src/quickdraw.ts": `import { createQuickdrawClient } from "@fitzzero/quickdraw-core/client";
export const qd = createQuickdrawClient({ task });
`,
      [WEB]: `import { validate } from "@fitzzero/quickdraw-core";
import { task } from "@project/shared";
await validate(task.methods.update.input, value); // here: reads a schema of \`update\`
await task.methods["update"].output["~standard"].validate(value); // here: reads a schema of \`update\`
task.methods[name].input; // here: the code doesn't show which one
const update = task.methods.update;
update.input["~standard"]; // here
const { input } = task.methods.update; // here
await validate(task.methods.rename.input, value);
const { input: own } = task.methods.rename;
task.methods.update.kind;
router.methods.update();
form.input;
`,
      "apps/web/src/names.ts": `import { task } from "@project/shared";
const { update, rename, create: made, ...others } = task.methods;
update.input; // here: reads a schema of \`update\`
made.output; // here: reads a schema of \`create\`
rename.input;
update.kind;
others.list.input; // here: reads a schema of \`list\`
const { update: { input: patch } } = task.methods; // here: reads a schema of \`update\`
const { rename: { input: own } } = task.methods;
const methods = task.methods;
methods.update.input; // here: reads a schema of \`update\`
methods[name].output; // here: the code doesn't show which one
methods.rename.input;
const { get } = methods;
(get as Method).input; // here: reads a schema of \`get\`
const { methods: all } = task;
all.update.input; // here: reads a schema of \`update\`
all.rename.input;
`,
      "apps/web/src/lists.ts": `import { task } from "@project/shared";
Object.values(task.methods).map((method) => method.input); // here: the code doesn't show which one
Object.values(task.methods).map((method) => method.kind);
Object.values(task.methods).forEach(({ output }) => output); // here
Object.entries(task.methods).map(([name, method]) => [name, method.input]); // here
Object.entries(task.methods).map(([name, { input }]) => [name, input]); // here
Object.entries(task.methods).map((entry) => entry[1].input); // here
Object.entries(task.methods).map((entry) => entry[0].input);
Object.keys(task.methods).map((name) => name.input);
Object.values(task.methods)
  .filter((method) => method.kind === "query")
  .map((method) => method.input); // here
const list = Object.values(task.methods);
for (const method of list) {
  method.input; // here
}
for (const [name, method] of Object.entries(task.methods)) {
  method.output; // here
}
Object.values(task.collections).map((one) => one.input);
`,
      // What only a server or a test runs has the whole contract
      "apps/web/src/server.ts": `import { createServer } from "@fitzzero/quickdraw-core/server";
task.methods.update.input;
`,
      "apps/web/src/page.test.ts": "task.methods.update.input;\n",
      [API]: "task.methods.update.input;\n",
    });
  });

  it("leaves an app alone that has no page", () => {
    expectPlaces(pageAsksAKit, { ...shared, [WEB]: "task.methods.update.input;\n" });
  });
});

describe("mcp-origins and admin-editable", () => {
  it("find the calls that leave the option out", () => {
    expectPlaces(
      mcpOrigins,
      `import { createMcpHttpRouter } from "@fitzzero/quickdraw-core/server/mcp";
app.use(createMcpHttpRouter({ registry })); // here: can't show whether a web page calls it
app.use(createMcpHttpRouter({ registry, allowedOrigins }));
`,
    );
    expectPlaces(adminEditable, {
      [SHARED]: `import { admin } from "@fitzzero/quickdraw-core";
admin.contract({ entity }); // here
admin.contract({ entity, editable: [] });
admin.handlers(task, {});
`,
      // Lint leaves these out too
      "packages/shared/src/index.test.ts": `import { admin } from "@fitzzero/quickdraw-core";
admin.contract({ entity });
`,
    });
  });
});

/** A service over `messageContract`, whose access and methods the case writes, with code before it. */
function service(
  methods: string,
  more: Partial<Record<"access" | "before" | "contract", string>> = {},
): Files {
  return {
    [SHARED]: `import { crud, defineContract, mutation, query, todoSchema } from "@fitzzero/quickdraw-core";
import * as v from "valibot";
import { z } from "zod";
export const chatContract = defineContract("chatService", { methods: {} });
const base = z.object({ id: z.string(), chatId: z.string() });
${
  more.contract ??
  `export const messageContract = defineContract("messageService", {
  methods: {
    ...crud.contract({ entity: base, get: true }),
    post: mutation({ input: base, output: "entity" }),
    list: query({ input: base.omit({ id: true }), output: "entity" }),
  },
});`
}
`,
    [API]: `import { admin, crud, custom, inherit, search, sharing } from "@fitzzero/quickdraw-core/server";
import { outside } from "@acme/shared";
import { chatContract, messageContract } from "@project/shared";
${more.before ?? ""}
export const messageService = qd.defineService(messageContract, {
  model: "message",
  access: ${more.access ?? 'inherit({ from: chatContract, via: "chatId" })'},
  methods: {
    ${methods}
  },
});
`,
  };
}

describe("rowless-methods", () => {
  it("finds the forms that check another row than the one `id` names", () => {
    expectPlaces(
      rowlessMethods,
      service(`post: {
      access: { scope: "Read", of: chatContract, id: "chatId" }, // here: \`post\` of \`messageService\` takes an \`id\`, and its access checks a row of \`chatContract\`
      handler,
    },`),
    );
    // The other contract's row, although it's the same key
    expectPlaces(
      rowlessMethods,
      service(`post: {
      access: { scope: "Read", of: chatContract, id: "id" }, // here
      handler,
    },`),
    );
    expectPlaces(
      rowlessMethods,
      service(`post: {
      access: custom(({ principal }) => principal.kind === "user"), // here: \`custom(...)\`, which checks no row
      handler,
    },`),
    );
    expectPlaces(
      rowlessMethods,
      service(`post: {
      access: { entry: "Read", id: "replyTo" }, // here: checks the row that \`replyTo\` names
      handler,
    },`),
    );
    // Its own rows, by another key
    expectPlaces(
      rowlessMethods,
      service(`post: {
      access: { scope: "Read", of: messageContract, id: "replyTo" }, // here: a row of \`messageContract\`
      handler,
    },`),
    );
  });

  it("leaves a method alone that checks its row, says that it doesn't, or takes no `id`", () => {
    for (const access of [
      '{ entry: "Read" }',
      '{ entry: "Read", id: "id" }',
      '{ entry: "Read", id: (input) => input.chatId }',
      '{ entry: "Read", id: by("chatId") }',
      '{ scope: "Read", of: messageContract, id: "id" }',
      '{ service: "Admin", entry: "Admin" }',
      '{ service: "Admin" }',
      '"authenticated"',
    ]) {
      const before = "const by = (key: string) => (input: Input) => input[key];";
      expectPlaces(rowlessMethods, service(`post: { access: ${access}, handler },`, { before }));
    }
    // The contract is another package's, and it's still the service's own
    expectPlaces(
      rowlessMethods,
      `import { outside } from "@acme/shared";
qd.defineService(outside, {
  access: policy,
  methods: { post: { access: { scope: "Read", of: outside, id: "id" }, handler } },
});
`,
    );
    const other = '{ scope: "Read", of: chatContract, id: "chatId" }';
    expectPlaces(rowlessMethods, service(`post: { access: ${other}, rowless: true, handler },`));
    expectPlaces(rowlessMethods, service(`list: { access: ${other}, handler },`));
    // Without a policy there are no rows
    expectPlaces(rowlessMethods, {
      ...(service(`post: { access: ${other}, handler },`) as Record<string, string>),
      [API]: `import { chatContract, messageContract } from "@project/shared";
qd.defineService(messageContract, { methods: { post: { access: ${other}, handler } } });
`,
    });
  });

  it("says so when a function gives one of two values, whichever stands first", () => {
    const before = "const either = (a, b) => (isOpen ? a : b);";
    const [own, other] = ['{ entry: "Read" }', "custom(isMember)"];
    const unless = "unless a `rowless` that the code doesn't show";
    const unclear = "may check another row: a part of it is built somewhere else";
    for (const methods of [
      `post: { access: ${other}, ...either({ rowless: true }, { rowless: false }), handler }, // here: ${unless}`,
      `post: { access: ${other}, rowless: either({ rowless: true }, { rowless: false }).rowless, handler }, // here: ${unless}`,
      `post: { ...either({ access: ${own} }, { access: ${other} }), handler }, // here: the code doesn't show it`,
      `post: { access: { entry: "Read", ...either({ id: "id" }, { id: "chatId" }) }, handler }, // here: ${unclear}`,
      `post: { access: { scope: "Read", id: "id", ...either({ of: messageContract }, { of: chatContract }) }, handler }, // here: ${unclear}`,
      `post: { access: { scope: "Read", of: messageContract, ...either({ id: "id" }, { id: "replyTo" }) }, handler }, // here: ${unclear}`,
      `...crud.handlers(messageContract, either({ access: { get: ${own} } }, { access: { get: ${other} } })), // here: the code doesn't show it`,
      // In the call itself too
      `post: { access: ${other}, ...(isOpen ? { rowless: true } : { rowless: false }), handler }, // here: ${unless}`,
      `post: { ...(isOpen ? { access: ${own} } : { access: ${other} }), handler }, // here: the code doesn't show it`,
      `...crud.handlers(messageContract, { access: isOpen ? { get: ${own} } : { get: ${other} } }), // here: the code doesn't show it`,
      `...crud.handlers(messageContract, { access: { get: ${own}, ...(isOpen ? { get: ${other} } : {}) } }), // here: the code doesn't show it`,
      // A kit's whole \`access\` in two versions
      `...crud.handlers(messageContract, { access: either({ get: ${own} }, { get: ${other} }) }), // here: the code doesn't show it`,
      `post: { ...(isOpen ? { access: ${own}, ttlMs: 1 } : { access: ${own} }), handler },`,
    ]) {
      expectPlaces(rowlessMethods, service(methods, { before }));
    }
    expectPlaces(rowlessMethods, {
      ...(service("") as Record<string, string>),
      [API]: `import { custom } from "@fitzzero/quickdraw-core/server";
import { messageContract } from "@project/shared";
${before}
const settings = (more) => ({ access: policy, ...more });
qd.defineService(messageContract, settings(either({ methods: { post: { access: ${own} } } }, { methods: { post: { access: ${other} } } }))); // here
`,
    });
  });

  it("finds a kit's methods by the forms in its `access`", () => {
    const kit = (more: string): string => `...crud.handlers(messageContract, {
      access: {
        get: custom(isMember),${more === "" ? " // here: `get` of `messageService` takes an `id`" : ""}
        // Its \`id\` is the new row's own, and the other three check the row themselves
        create: { scope: "Read", of: chatContract, id: "chatId" },
      },
      ${more}
    }),`;
    expectPlaces(rowlessMethods, service(kit("")));
    expectPlaces(rowlessMethods, service(kit('rowless: ["get"],')));
    expectPlaces(
      rowlessMethods,
      service(`...sharing.handlers(messageContract, {
      access: {
        share: { scope: "Admin", of: chatContract, id: "chatId" }, // here
        listShares: { entry: "Read" },
      },
    }),`),
    );
  });

  it("follows a kit's method that the service takes by itself", () => {
    const before = `const kit = crud.handlers(messageContract, {
  access: { get: custom(isMember) }, // here: \`get\` of \`messageService\` takes an \`id\`, and its access is \`custom(...)\`
});
const lists = { read: kit.get };
const { get, get: taken, ...rest } = kit;
const read = kit.get;
const make = () => kit;`;
    for (const method of [
      "get: kit.get,",
      'get: { ...kit.get, share: "caller" },',
      "get,",
      "get: taken,",
      "get: read,",
      "get: lists.read,",
      'get: kit["get"],',
      "get: make().get,",
      "...make(),",
      // The last one wins, which is the kit's
      'get: { access: { entry: "Read" }, handler }, ...kit,',
    ]) {
      expectPlaces(rowlessMethods, service(method, { before }));
    }
    const unmarked = before.replace(/ \/\/ here.*/u, "");
    const own = '{ access: { entry: "Read" }, handler }';
    for (const methods of [
      // The service has its own, which wins
      `...kit, get: ${own},`,
      `...kit, ...{ get: ${own} },`,
      `...rest, get: ${own},`,
      "...rest,",
      'get: { ...kit.get, access: { entry: "Read" } },',
      "get: { ...kit.get, rowless: true },",
      // These check the row themselves
      "list: kit.list, update: { ...kit.update, ttlMs: 5_000 },",
      // One form for the whole kit, whose method takes no `id`
      '...search.handlers(messageContract, { access: { scope: "Read", of: outside, id: "chatId" } }),',
    ]) {
      expectPlaces(rowlessMethods, service(methods, { before: unmarked }));
    }
    // Whatever their form is
    const forms = `const kit = crud.handlers(messageContract, {
  access: { get: { entry: "Read" }, update: custom(isMember) },
});`;
    expectPlaces(rowlessMethods, service("update: kit.update,", { before: forms }));
  });

  it("follows a function of the app's that makes a method", () => {
    const before = `const method = <T>(definition: T): T => definition;
const access = { scope: "Read", of: chatContract, id: "chatId" } as const;
const make = () => ({ access, handler });
const { post: other, ...others } = { post: { access, handler }, list: {} };
const formOf = (level: string) => ({ scope: level, of: chatContract, id: "chatId" });`;
    const found = " // here: checks a row of `chatContract`";
    expectPlaces(rowlessMethods, {
      ...(service("") as Record<string, string>),
      [API]: `import { chatContract, messageContract } from "@project/shared";
${before.replace("handler });", `handler });${found}`)}
qd.defineService(messageContract, { access: policy, methods: { post: make() } });
`,
    });
    for (const method of ["method({ access, handler })", "{ access: formOf('Read'), handler }"]) {
      expectPlaces(rowlessMethods, service(`post: ${method},${found}`, { before }));
    }
    // Taken out of what is spread
    expectPlaces(rowlessMethods, service("...others,", { before }));
  });

  it("asks about a method that the code sets later", () => {
    const later = (body: string): Files => ({
      ...(service("") as Record<string, string>),
      [API]: `import { crud } from "@fitzzero/quickdraw-core/server";
import { messageContract } from "@project/shared";
const fine = { access: { entry: "Read" }, handler };
function methodsOf() {
  const methods = { post: fine, ...crud.handlers(messageContract, { access: { get: { entry: "Read" } } }) };
  ${body}
  return methods;
}
qd.defineService(messageContract, { access: policy, methods: methodsOf() });
`,
    });
    for (const [body, names] of [
      ["methods.post = make();", "`post` of"],
      ['if (isLive) { methods["post"] = make(); }', "`post` of"],
      ["Object.assign(methods, { post: make() });", "`post` of"],
      ["methods.get = make();", "`get` of"],
    ] as const) {
      const found = rowlessMethods.detect(noteApp(later(body)));
      expect(found.map(({ detail }) => detail)).toEqual([expect.stringContaining(names)]);
      expect(found[0]?.line).toBe(6);
    }
    for (const body of ["", "log(methods.post);", "methods.list = make();"]) {
      expectPlaces(rowlessMethods, later(body));
    }
  });

  it("asks about a list that the code changes after it's written out", () => {
    const method = (mark = ""): string =>
      `...crud.handlers(messageContract, { access: { get: custom(isMember) }, rowless: names }),${mark}`;
    const doubt = " // here: unless a `rowless` that the code doesn't show allows it";
    const lists = ["push", "unshift", "pop", "shift", "splice", "sort", "reverse", "fill"];
    for (const change of [
      ...[...lists, "copyWithin"].map((name) => `names.${name}("get");`),
      "names[1] = name;",
      "names.length = 0;",
      "const all = { names };\nconst same = names;\nsame.push(name);",
    ]) {
      const before = `const names = ["get"];\n${change}`;
      expectPlaces(rowlessMethods, service(method(doubt), { before }));
    }
    const nested =
      'const lists = { names: ["get"] };\nlists.names.push(name);\nconst { names } = lists;';
    expectPlaces(rowlessMethods, service(method(doubt), { before: nested }));
    for (const look of ['names.includes("get");', "names.map(start);", "const all = [...names];"]) {
      const before = `const names = ["get"];\n${look}`;
      expectPlaces(rowlessMethods, service(method(), { before }));
    }
  });

  it("asks for what this call of such a function gives, not for what it can hand on", () => {
    const before = `const byRow = { entry: "Read" } as const;
const method = (access, handler, rowless) => ({ access, handler, rowless });
const open = ({ access, rowless = false, ...rest }) => ({ ...rest, access, rowless });
const checked = (handler, access = byRow) => ({ access, handler });
const cached = (made) => ({ ...made, share: "caller" });
const own = { ...method(custom(isMember), handler) };
const kit = crud.handlers(messageContract, { access: { get: { entry: "Read" }, update: custom(isMember) } });`;
    for (const [method, words] of [
      // `rowless` is one of its parameters, and nobody gives it
      [
        "post: method(custom(isMember), handler),",
        "takes an `id`, and its access is `custom(...)`",
      ],
      ["post: method(custom(isMember), handler, false),", "is `custom(...)`"],
      ["post: open({ access: custom(isMember), handler }),", "is `custom(...)`"],
      ["post: cached(method(custom(isMember), handler)),", "is `custom(...)`"],
      ["post: checked(handler, custom(isMember)),", "is `custom(...)`"],
      ["post: method(custom(isMember), handler, isOpen),", "unless a `rowless` that the code"],
      [
        "post: open({ access: custom(isMember), ...outside }),",
        "stands where the code doesn't show it",
      ],
      ["post: open({ access: byRow, ...outside }),", "stands where the code doesn't show it"],
      ["post: open({ ...outside, access: custom(isMember) }),", "unless a `rowless` that the code"],
      ["post: method(outside, handler),", "is `outside`, which the code doesn't show here"],
      ["post: method(...outside),", "stands where the code doesn't show it"],
    ]) {
      expectPlaces(rowlessMethods, service(`${method} // here: ${words}`, { before }));
    }
    for (const method of [
      "post: method(custom(isMember), handler, true),",
      "post: method(byRow, handler),",
      "post: open({ access: custom(isMember), handler, rowless: true }),",
      "post: cached(method(custom(isMember), handler, true)),",
      "post: checked(handler),",
      "get: cached(kit.get),",
    ]) {
      expectPlaces(rowlessMethods, service(method, { before }));
    }
    expectPlaces(rowlessMethods, {
      ...(service("") as Record<string, string>),
      [API]: `import { custom } from "@fitzzero/quickdraw-core/server";
import { messageContract } from "@project/shared";
const method = (access, handler, rowless) => ({ access, handler, rowless });
const made = method(
  custom(isMember), // here: \`post\` of \`messageService\` takes an \`id\`
  handler,
);
qd.defineService(messageContract, { access: policy, methods: { post: made } });
`,
    });
  });

  it("says so when the code doesn't show the method, its access or its `rowless`", () => {
    const unseen = "// here: takes an `id`, and its access stands where the code doesn't show it";
    for (const method of [
      "post: outside.post,",
      "post: outside(handler),",
      "post: either(isOpen),",
      "post: { ...outside, handler },",
      "post: outside,",
      "...crud.handlers(messageContract, { access: outside }),",
      "...crud.handlers(messageContract, outside),",
      "...crud.handlers(messageContract, { access: { ...outside } }),",
    ]) {
      const before = `function either(isOpen: boolean) {
  if (isOpen) return { access: { entry: "Read" }, handler };
  return outside;
}`;
      expectPlaces(rowlessMethods, service(`${method} ${unseen}`, { before }));
    }
    const forms: [string, string][] = [
      ["outside", "is `outside`, which the code doesn't show here"],
      ["{ ...outside }", "is built somewhere else: look which row it checks"],
      ['{ ...outside, entry: "Read" }', "may check another row: a part of it is built"],
      ['{ ...outside, scope: "Read", id: "id" }', "may check another row: a part of it is built"],
      ['{ ...outside, scope: "Read", of: messageContract }', "may check another row: a part of it"],
      ['{ entry: "Read", id: outside }', "the code doesn't show what `outside` is"],
      ["isOpen ? { entry: 'Read' } : custom(isMember)", "is `custom(...)`, which checks no row"],
    ];
    for (const [form, words] of forms) {
      expectPlaces(
        rowlessMethods,
        service(`post: { access: ${form}, handler }, // here: ${words}`),
      );
    }
    const rowless = "// here: unless a `rowless` that the code doesn't show allows it";
    for (const method of [
      "...crud.handlers(messageContract, { access: { get: custom(isMember) }, rowless: outside }),",
      "post: { ...outside, access: custom(isMember), handler },",
    ]) {
      expectPlaces(rowlessMethods, service(`${method} ${rowless}`));
    }
    expectPlaces(rowlessMethods, {
      ...(service("") as Record<string, string>),
      [API]: `import { custom } from "@fitzzero/quickdraw-core/server";
import { outside } from "@acme/shared";
import { messageContract } from "@project/shared";
const methods = {
  post: { access: custom(isMember), handler }, // here: it matters only if the service has a policy
};
qd.defineService(messageContract, { ...outside, methods });
`,
    });
    // Nor its contract
    expectPlaces(
      rowlessMethods,
      `import { crud } from "@fitzzero/quickdraw-core/server";
import { outside } from "@acme/shared";
qd.defineService(outside, {
  access: policy,
  methods: {
    ...crud.handlers(outside, { access: forms }), // here: \`get\` of \`outside\` may take an \`id\`
  },
});
`,
    );
  });

  it("has no doubt about what the contract shows to be right", () => {
    // `list` takes no `id`, wherever it's made
    expectPlaces(rowlessMethods, service("list: outside.list,"));
    const contract = (more: string): string =>
      `import { admin, sharing } from "@fitzzero/quickdraw-core";
import { outside } from "@acme/shared";
export const messageContract = defineContract("messageService", {
  methods: { ${more} list: query({ input: base.omit({ id: true }), output: "entity" }) },
});`;
    // No method that it has can be out of sight
    expectPlaces(rowlessMethods, service("...outside,", { contract: contract("") }));
    expectPlaces(
      rowlessMethods,
      service('...outside, post: { access: { entry: "Read" }, handler },', {
        contract: contract('post: mutation({ input: base, output: "entity" }),'),
      }),
    );
    expectPlaces(
      rowlessMethods,
      service(
        "...outside, // here: `post` of `messageService` takes an `id`, and its access stands",
        {
          contract: contract('post: mutation({ input: base, output: "entity" }),'),
        },
      ),
    );
    expectPlaces(
      rowlessMethods,
      service("...outside, // here: doesn't show which methods of `messageService` are here", {
        contract: contract("...more,"),
      }),
    );
    // What a kit adds stands in the contract
    const kits: [string, string][] = [
      [
        "...crud.contract({ entity: base, get: true }),",
        '...crud.handlers(messageContract, { access: { get: { entry: "Read" } } }), ...outside,',
      ],
      [
        "...crud.contract({ entity: base, list: {} }), ...admin.contract(outside),",
        "...crud.handlers(messageContract, outside), ...admin.handlers(messageContract, {}),",
      ],
      [
        "...crud.contract({ entity: base, list: {} }),",
        "...crud.handlers(messageContract, outside),",
      ],
      [
        '...sharing.contract({ mode: "members" }),',
        "...sharing.handlers(messageContract, { access: outside }),",
      ],
    ];
    for (const [half, methods] of kits) {
      expectPlaces(rowlessMethods, service(methods, { contract: contract(half) }));
    }
    const names: [string, string][] = [
      ['sharing.contract({ mode: "acl", methods: ["share", "unshare"] })', "`share`, `unshare` of"],
      ['sharing.contract({ mode: "acl" })', "`share`, `unshare`, `setLevel`, `listShares` of"],
      ['sharing.contract({ mode: "acl", methods: outside })', "`share`, `shareByName`, `unshare`"],
      ['admin.contract({ entity: base, expose: ["adminList", "adminGet"] })', "`adminGet` of"],
      ["crud.contract(outside)", "`get` of"],
    ];
    for (const [half, words] of names) {
      const handlers = `...${half.split(".")[0] ?? ""}.handlers(messageContract, { access: outside }),`;
      const contracts = { contract: contract(`...${half},`) };
      expectPlaces(rowlessMethods, service(`${handlers} // here: ${words}`, contracts));
    }
  });

  it("finds a kit's method under the contract's own name for it", () => {
    expectPlaces(
      rowlessMethods,
      service(
        `...crud.handlers(messageContract, {
      access: { fetch: custom(isMember), all: custom(isMember) }, // here: \`fetch\` of \`messageService\` takes an \`id\`
    }),`,
        {
          contract: `export const messageContract = defineContract("messageService", {
  methods: {
    fetch: crud.contract({ entity: base, get: true }).get,
    all: crud.contract({ entity: base, list: {} }).list,
  },
});`,
        },
      ),
    );
  });

  it("reads the input's keys as the schema is written", () => {
    const form = '{ scope: "Read", of: chatContract, id: "chatId" }';
    const contract = (input: string): string =>
      `import { outside } from "@acme/shared";
import { type } from "arktype";
import { string as text } from "valibot";
import { z as y } from "@acme/shared";
const id = { id: z.string() };
const fields = () => z.object(id);
export const messageContract = defineContract("messageService", {
  methods: { post: mutation({ input: ${input}, output: "entity" }) },
});`;
    const takes = [
      "base",
      "base.partial().strict()",
      "z.object({ ...id, text: z.string() })",
      "z.object({ ...base.shape })",
      "base.pick({ id: true })",
      "base.omit({ chatId: true })",
      "z.object({}).extend(id)",
      "z.object({}).and(base)",
      "z.union([z.object({}), base])",
      'z.discriminatedUnion("kind", [base, z.object({})])',
      "fields()",
      "z.preprocess((value) => value, base)",
      "v.object({ id: v.string() })",
      "v.pipe(v.object({ id: v.string() }), v.check(isOwn))",
      'todoSchema<Payload>({ keys: ["id"] })',
      'type({ "id?": "string" })',
    ];
    for (const input of takes) {
      expectPlaces(
        rowlessMethods,
        service(`post: { access: ${form}, handler }, // here: takes an \`id\``, {
          contract: contract(input),
        }),
      );
    }
    const takesNone = [
      "base.omit({ id: true })",
      "base.pick({ chatId: true })",
      'z.object({ chatId: z.string(), "messageId": z.string() })',
      "z.object({ message: base })",
      "z.array(base)",
      "base.array()",
      "z.string()",
      "todoSchema<Payload>()",
      "outside.omit({ id: true })",
      "text()",
      "y.string()",
    ];
    for (const input of takesNone) {
      expectPlaces(
        rowlessMethods,
        service(`post: { access: ${form}, handler },`, { contract: contract(input) }),
      );
    }
    const unclear = [
      "inputOf(base)",
      "z.object({ ...rest })",
      "base.omit(keys)",
      "z.extend(z.object({}), id)",
      // Schemas of another package, and what's made of them
      "outside",
      "outside(base)",
      "outside.message",
      'outside.extend({ "text": z.string() })',
      "outside.partial()",
    ];
    for (const input of unclear) {
      expectPlaces(
        rowlessMethods,
        service(`post: { access: ${form}, handler }, // here: may take an \`id\``, {
          contract: contract(input),
        }),
      );
    }
  });

  it("reads them through whatever hands them on", () => {
    const form = '{ scope: "Read", of: chatContract, id: "chatId" }';
    const schemas = [
      ...["z.strictObject(KEYS)", "z.looseObject(KEYS)", "z.object(Object.freeze(KEYS))"],
      ...["z.object({}).extend(KEYS)", "z.object({}).safeExtend(KEYS)"],
      ...["z.object({}).merge(z.object(KEYS))", "z.object({}).or(z.object(KEYS))"],
      "z.intersection(z.object({}), z.object(KEYS))",
      "z.xor([z.object({}), z.object(KEYS)])",
      ...["optional", "nonoptional", "nullable", "nullish", "readonly"].map(
        (name) => `z.${name}(z.object(KEYS))`,
      ),
      "z.lazy(() => z.object(KEYS))",
      "z.codec(z.object(KEYS), z.object({}), {})",
      ...["v.strictObject(KEYS)", "v.looseObject(KEYS)", "v.optional(v.object(KEYS))"],
      "v.intersect([v.object({}), v.object(KEYS)])",
      "v.union([v.object({}), v.object(KEYS)])",
      'v.variant("kind", [v.object({}), v.object(KEYS)])',
      "type.merge(type({}), type(KEYS))",
    ];
    for (const schema of schemas) {
      const contract = (keys: string): string => `import { type } from "arktype";
export const messageContract = defineContract("messageService", {
  methods: { post: mutation({ input: ${schema.replace("KEYS", keys)}, output: "entity" }) },
});`;
      const method = `post: { access: ${form}, handler },`;
      expectPlaces(
        rowlessMethods,
        service(`${method} // here: takes an \`id\``, { contract: contract("{ id: z.string() }") }),
      );
      expectPlaces(
        rowlessMethods,
        service(method, { contract: contract("{ chatId: z.string() }") }),
      );
    }
    // Keys that the code sets later
    expectPlaces(
      rowlessMethods,
      service(`post: { access: ${form}, handler }, // here: may take an \`id\``, {
        contract: `const keys = { chatId: z.string() };
if (byRow) { keys.id = z.string(); }
export const messageContract = defineContract("messageService", {
  methods: { post: mutation({ input: z.object(keys), output: "entity" }) },
});`,
      }),
    );
  });

  it("says so when the contract doesn't show the input, or no method at all", () => {
    const form = '{ scope: "Read", of: chatContract, id: "chatId" }';
    const contract = (method: string): string => `import { outside } from "@acme/shared";
const byId = (more) => mutation({ input: base, ...more });
const byKeys = ({ keys, output }) => mutation({ input: z.object(keys), output });
const either = (a, b) => (isOpen ? a : b);
const only = ({ input }) => ({ input });
const byBase = () => ({ input: base });
export const messageContract = defineContract("messageService", { methods: { post: ${method} } });`;
    const post = `post: { access: ${form}, handler },`;
    for (const [method, words] of [
      ["mutation(outside)", "may take an `id`: its input can't be read here"],
      ['mutation({ ...outside, output: "entity" })', "may take an `id`"],
      ["outside.post", "may take an `id`"],
      ["outside(base)", "may take an `id`"],
      ["{ kind: outside }", "may take an `id`"],
      ["outside", "may take an `id`"],
      // Made by a function of the app's, whose argument isn't quickdraw's
      ["byId()", "takes an `id`"],
      ['byId({ output: "entity" })', "takes an `id`"],
      ["byId({ input: outside })", "may take an `id`"],
      ["byKeys({ keys: { id: z.string() } })", "may take an `id`"],
      ["mutation(either({ input: z.object({}) }, { input: base }))", "may take an `id`"],
    ] as const) {
      const found = service(`${post} // here: ${words}`, { contract: contract(method) });
      expectPlaces(rowlessMethods, found);
    }
    for (const method of [
      "mutation({ output: base })",
      "byId({ input: z.object({ chatId: z.string() }) })",
      // On the other side it's written too, as `undefined`: `base` counts on none
      "mutation({ ...byBase(), ...only(isOpen ? { input: z.object({}) } : {}) })",
    ]) {
      expectPlaces(rowlessMethods, service(post, { contract: contract(method) }));
    }
  });

  it("knows which of a kit's methods take an `id`, also when the service writes them itself", () => {
    const access = "access: custom(isMember), handler";
    const contract = `import { admin, sharing } from "@fitzzero/quickdraw-core";
export const messageContract = defineContract("messageService", {
  methods: {
    ...crud.contract({ entity: base, get: true, list: {}, create: { input: z.object({ text: z.string() }) } }),
    ...admin.contract({ entity: base }),
    ...sharing.contract({ mode: "members" }),
  },
});`;
    expectPlaces(
      rowlessMethods,
      service(
        ["list", "create", "getMany", "bulkDelete", "adminList", "adminMeta", "listMembers"]
          .map((name) => `${name}: { ${access} },`)
          .join("\n    "),
        { contract },
      ),
    );
    expectPlaces(
      rowlessMethods,
      service(
        ["get", "update", "adminGet"]
          .map((name) => `${name}: { ${access} }, // here: \`${name}\` of \`messageService\` takes`)
          .join("\n    "),
        { contract },
      ),
    );
    // What `create` takes is up to the app
    expectPlaces(
      rowlessMethods,
      service(`create: { ${access} }, // here: \`create\` of \`messageService\` takes an \`id\``, {
        contract: contract.replace("z.object({ text: z.string() })", "base"),
      }),
    );
  });

  it("follows a function of the app's that makes methods, and names what it can't follow", () => {
    expectPlaces(rowlessMethods, {
      ...(service("") as Record<string, string>),
      "apps/api/src/posting.ts": `import { chatContract } from "@project/shared";
export const posting = (level: string) => ({
  post: { access: { scope: level, of: chatContract, id: "chatId" }, handler }, // here: takes an \`id\`
});
`,
      [API]: `import { messageContract } from "@project/shared";
import { extra, methodsOf } from "@acme/shared";
import { posting } from "./posting";
qd.defineService(messageContract, {
  access,
  methods: {
    ...posting("Read"),
    ...extra, // here: \`get\` of \`messageService\` takes an \`id\`, and its access stands where the code doesn't show it
    ...methodsOf("post"), // here
  },
});
export const define = (definition: Definition) => qd.defineService(messageContract, definition); // here: \`post\`, \`get\` of \`messageService\` take an \`id\`
export const any = (contract: Contract) => qd.defineService(contract, { access, ...extra }); // here: doesn't show which methods of \`contract\` are here
`,
    });
  });

  it("asks for what the caller of a function can put in a shown method's place", () => {
    const define = (methods: string): Files => ({
      ...(service("") as Record<string, string>),
      [API]: `import { crud } from "@fitzzero/quickdraw-core/server";
import { messageContract } from "@project/shared";
const handlers = crud.handlers(messageContract, { access: { get: { entry: "Read" } } });
const post = { access: { entry: "Read" }, handler };
export const define = (methods, options) => qd.defineService(messageContract, { access: policy, methods: { ${methods} } });
`,
    });
    for (const [methods, names] of [
      ["...handlers, post, ...methods", "`post`, `get` of"],
      ["...handlers, post, ...options.methods", "`post`, `get` of"],
      ["...handlers, post, ...(methods ?? {})", "`post`, `get` of"],
      ["...handlers, post, ...(isOwn && methods)", "`post`, `get` of"],
      ["...handlers, post, ...(isOwn ? methods : {})", "`post`, `get` of"],
      ["...handlers, post, ...(isOwn ? {} : options.methods)", "`post`, `get` of"],
      ["...handlers, ...methods, post", "`get` of"],
      ["...{ ...handlers, post, ...methods }", "`post`, `get` of"],
      ["post, ...methods, ...handlers", "`post` of"],
    ] as const) {
      const files = define(methods);
      const found = rowlessMethods.detect(noteApp(files));
      expect(found.map(({ detail }) => detail)).toEqual([expect.stringContaining(names)]);
    }
    expectPlaces(rowlessMethods, define("...methods, ...handlers, post"));
    expectPlaces(rowlessMethods, define("...handlers, post, ...{ get: handlers.get }"));
  });

  it("finds a method in a file of its own, once, whatever services take it", () => {
    expectPlaces(rowlessMethods, {
      ...(service("...posting,") as Record<string, string>),
      "apps/api/src/posting.ts": `import { chatContract } from "@project/shared";
const form = { scope: "Read", of: chatContract, id: "chatId" } as const;
export const posting = {
  post: {
    access: form, // here
    handler,
  },
};
`,
      [API]: `import { messageContract } from "@project/shared";
import { access } from "./access";
import { posting } from "./posting";
export const messageService = defineService(messageContract, { access, methods: { ...posting } });
`,
    });
  });
});

describe("dev-sign-in-env", () => {
  const signIn = `import { socketAuth } from "@fitzzero/quickdraw-core/server/auth";
export const authenticate = socketAuth({
  sessions,
  devCredentials: loadUser,MARK
});
`;
  const code = signIn.replace("MARK", "");
  const found = signIn.replace("MARK", " // here: no env file sets `NODE_ENV=development`");

  it("finds the sign-in when nothing sets `NODE_ENV` for development", () => {
    expectPlaces(devSignInEnv, { [API]: found });
    expectPlaces(devSignInEnv, {
      [API]: found,
      ".env.example": "PORT=4000\nNODE_ENV=production\n",
    });
    expectPlaces(devSignInEnv, {
      [API]: `import { mock, createMockOAuthProvider } from "@fitzzero/quickdraw-core/server/auth";
export const providers = [mock(), google()]; // here
createMockOAuthProvider({ port }); // here
`,
    });
  });

  it("finds a sign-in that is set on the options later", () => {
    for (const set of [
      "options.devCredentials = loadUser;",
      'options["devCredentials"] = loadUser;',
      'Reflect.set(options, "devCredentials", loadUser);',
    ]) {
      expectPlaces(
        devSignInEnv,
        `import { socketAuth } from "@fitzzero/quickdraw-core/server/auth";
const options = { sessions };
if (isDev) { ${set} } // here: no env file sets \`NODE_ENV=development\`
socketAuth(options);
`,
      );
    }
  });

  it("finds the env files instead that turn the sign-in on", () => {
    expectPlaces(devSignInEnv, {
      [API]: code,
      ".env.example": "PORT=4000\nENABLE_DEV_CREDENTIALS=false\n",
      ".env.infra":
        'PORT=4000\nexport ENABLE_MOCK_OAUTH="true" # here: the file sets no `NODE_ENV`\n',
      // One that git ignores counts too
      "apps/api/.env": "ENABLE_DEV_CREDENTIALS=1 # here\n",
    });
  });

  it("leaves an app alone that sets it: in an env file, a `dev` script or compose", () => {
    const setters: Record<string, string>[] = [
      { ".env.example": 'NODE_ENV="development"\n' },
      { "apps/api/.env.development": "export NODE_ENV=development\n" },
      { ".env.example": "NODE_ENV=${NODE_ENV:-development}\n" },
      { ".env.example": "NODE_ENV=production\n\nNODE_ENV=development # for now\n" },
      {
        "package.json": '{ "name": "app", "scripts": { "dev": "NODE_ENV=development turbo dev" } }',
      },
      {
        "apps/api/package.json":
          '{ "name": "@project/api", "scripts": { "dev:api": "NODE_ENV=development tsx watch src" } }',
      },
      {
        "docker-compose.yml": "services:\n  api:\n    environment:\n      NODE_ENV: development\n",
      },
      { "compose.dev.yaml": "services:\n  api:\n    environment:\n      - NODE_ENV=development\n" },
      { "compose.yaml": "    environment:\n      NODE_ENV: ${NODE_ENV:-development}\n" },
    ];
    for (const files of setters) {
      expectPlaces(devSignInEnv, { [API]: code, ...files });
    }
  });

  it("does not take the env file of the tests for development's", () => {
    const test = { "apps/api/.env.test": "export NODE_ENV=test\n" };
    expectPlaces(devSignInEnv, { [API]: found, ...test });
    expectPlaces(devSignInEnv, {
      [API]: code,
      ...test,
      ".env.example": "ENABLE_DEV_CREDENTIALS=true # here: the file sets no `NODE_ENV`\n",
    });
    // Right for the tests, and development still has none
    expectPlaces(devSignInEnv, {
      [API]: found,
      ".env.test": "NODE_ENV=test\nENABLE_DEV_CREDENTIALS=true\n",
    });
    expectPlaces(devSignInEnv, {
      [API]: found,
      ".env.test": "ENABLE_DEV_CREDENTIALS=true # here: a test runner sets it itself\n",
    });
    expectPlaces(devSignInEnv, {
      [API]: code,
      "package.json": '{ "scripts": { "dev": "NODE_ENV=development turbo dev" } }',
      ".env.example": "NODE_ENV=development\nENABLE_DEV_CREDENTIALS=true\n",
      ".env.test":
        "ENABLE_DEV_CREDENTIALS=true # here: a server that is started for tests needs it here\n",
    });
  });

  it("judges an env file by what it sets itself", () => {
    expectPlaces(devSignInEnv, {
      [API]: code,
      // It can be overridden here, and it's wrong all the same
      "package.json": '{ "scripts": { "dev": "NODE_ENV=development turbo dev" } }',
      ".env.local.example":
        "NODE_ENV=local\nENABLE_DEV_CREDENTIALS=true # here: the file sets `NODE_ENV=local`\n",
      ".env.example": "NODE_ENV=development\nENABLE_DEV_CREDENTIALS=true\n",
    });
    // In production they were off before too, so this is about development
    expectPlaces(devSignInEnv, {
      [API]: found,
      "env.production": "NODE_ENV=production\nENABLE_DEV_CREDENTIALS=true\n",
    });
  });

  it("asks whether an env file that has it is read together with one that turns the sign-in on", () => {
    const on = "ENABLE_DEV_CREDENTIALS=true";
    expectPlaces(devSignInEnv, {
      [API]: code,
      "apps/api/.env.development": "NODE_ENV=development\n",
      "apps/api/.env": `${on}\n`,
    });
    const apart: [string, string][] = [
      [".env", "apps/api/.env"],
      ["apps/web/.env.development", "apps/api/.env"],
      ["apps/api/.env.example", "apps/api/.env"],
      ["apps/api/.env.development", "apps/api/.env.example"],
    ];
    for (const [other, file] of apart) {
      expectPlaces(devSignInEnv, {
        [API]: code,
        [other]: "NODE_ENV=development\n",
        [file]: `${on} # here: look whether the server gets it from \`${other}\`\n`,
      });
    }
  });

  it("asks when only another package sets it", () => {
    const setters: [string, string][] = [
      ["apps/web/.env.development", "NODE_ENV=development\n"],
      ["apps/web/package.json", '{ "scripts": { "dev": "NODE_ENV=development vite" } }'],
    ];
    for (const [file, text] of setters) {
      const words = `only \`${file}\` sets \`NODE_ENV=development\``;
      const place = signIn.replace("MARK", ` // here: ${words}`);
      expectPlaces(devSignInEnv, { [API]: place, [file]: text });
    }
  });

  it("says so when another package makes the options of `socketAuth`", () => {
    const hidden = `import { socketAuth } from "@fitzzero/quickdraw-core/server/auth";
import { auth } from "@acme/shared";
export const authenticate = socketAuth({ ...auth, sessions }); // here: \`devCredentials\` may be there: look inside
export const make = (options: Options) => socketAuth(options);
`;
    expectPlaces(devSignInEnv, { [API]: hidden });
    expectPlaces(devSignInEnv, {
      [API]: hidden.replace(/ \/\/ here.*/u, ""),
      ".env.example": "NODE_ENV=development\n",
    });
  });

  it("reads a script as the shell gets it, whatever its name for development is", () => {
    const scripts: Record<string, string>[] = [
      { dev: 'concurrently "tsc -w" "NODE_ENV=development tsx src/server.ts"' },
      { dev: 'cross-env NODE_ENV="development" tsx src/server.ts' },
      { build: 'echo "}"', watch: "NODE_ENV=development tsx watch src" },
      { "start:dev": "NODE_ENV=development node ." },
      { "api-local": "NODE_ENV=development node ." },
    ];
    for (const own of scripts) {
      expectPlaces(devSignInEnv, {
        [API]: code,
        "package.json": JSON.stringify({ name: "app", scripts: own }),
        "apps/api/.env.example": "ENABLE_DEV_CREDENTIALS=true\n",
      });
    }
    // One that nobody finished says nothing, and stops nothing
    for (const manifest of [
      '{ "scripts": { "dev": "NODE_ENV=development',
      "null",
      '{ "scripts": 1 }',
    ]) {
      expectPlaces(devSignInEnv, { [API]: found, "package.json": manifest });
    }
  });

  it("does not count a script that isn't for development, or a comment", () => {
    expectPlaces(devSignInEnv, {
      [API]: found,
      "package.json":
        '{ "name": "app", "scripts": { "start": "NODE_ENV=production node .", "build": "NODE_ENV=development vite build" } }',
      ".env.example": "# NODE_ENV=development\n",
    });
  });

  it("leaves tests alone, which run with NODE_ENV=test, and apps without such a sign-in", () => {
    expectPlaces(devSignInEnv, { "apps/api/src/auth.test.ts": code });
    expectPlaces(devSignInEnv, { ".env": "ENABLE_MOCK_OAUTH=true\n" });
  });
});

describe("session-ended-screen", () => {
  it("finds every place that asks `isKnown`, however it gets the session", () => {
    expectPlaces(sessionEndedScreen, {
      [WEB]: `import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
export function Gate() {
  const { userId, isKnown: isReady } = useQuickdraw(); // here: nothing here reads \`status\`
  return isReady ? <p>{userId}</p> : <Loading />;
}
`,
      "apps/web/src/menu.tsx": `import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
export function Menu() {
  const session = useQuickdraw();
  return session.isKnown ? <p /> : null; // here
}
`,
      "apps/web/src/useSession.ts": `import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
export const useSession = () => useQuickdraw();
`,
      "apps/web/src/header.tsx": `import { useSession } from "./useSession";
export const Header = () => (useSession().isKnown ? <p /> : null); // here
`,
    });
  });

  it("tells the sessions of two class components apart", () => {
    const gate = (
      name: string,
      member: string,
      mark = "",
    ): string => `class ${name} extends Component {
  render() { return this.props.session.${member} ? <p /> : null; }${mark}
}
`;
    const HERE = " // here";
    expectPlaces(sessionEndedScreen, { [WEB]: gate("Gate", "isKnown", HERE) });
    expectPlaces(sessionEndedScreen, {
      [WEB]: `${gate("Gate", "isKnown", HERE)}${gate("Other", "status")}`,
    });
    expectPlaces(sessionEndedScreen, {
      [WEB]: `class Gate extends Component {
  render() { return this.props.session.isKnown ? <p /> : this.props.session.status; }
}
`,
    });
  });

  it("leaves an app alone that asks the session's `status` anywhere, and one that never waits", () => {
    const gate = `import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
export const Gate = () => (useQuickdraw().isKnown ? <p /> : <Loading />);
`;
    expectPlaces(sessionEndedScreen, {
      [WEB]: gate,
      "apps/web/src/ended.ts": `import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
export function useEnded() {
  const { status } = useQuickdraw();
  return status === "disconnected" || status === "refused";
}
`,
    });
    expectPlaces(sessionEndedScreen, {
      [WEB]: gate,
      "apps/web/src/ended.ts": `import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
export const useEnded = () => useQuickdraw().status === "refused";
`,
    });
    // Its own hook hands the session on
    expectPlaces(sessionEndedScreen, {
      [WEB]: `import { useSession } from "./useSession";
export function Gate() {
  const { isKnown, status } = useSession();
  return isKnown ? <p /> : <p>{status}</p>;
}
`,
    });
    // A component that gets the session
    expectPlaces(sessionEndedScreen, {
      [WEB]: `import type { QuickdrawSession } from "@fitzzero/quickdraw-core/client";
export function Gate({ session }: { session: QuickdrawSession }) {
  return session.isKnown ? <p /> : <p>{session.status}</p>;
}
`,
    });
    // Without a user it shows the sign-in by itself
    expectPlaces(sessionEndedScreen, {
      [WEB]: `import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
export const Gate = () => (useQuickdraw().userId === null ? <SignIn /> : <p />);
`,
    });
  });

  it("does not take another `status` for the session's, and asks each web app by itself", () => {
    expectPlaces(sessionEndedScreen, {
      "apps/admin/package.json": '{ "name": "@project/admin" }',
      "apps/admin/src/gate.tsx": `import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
export const Gate = () => (useQuickdraw().isKnown ? <p /> : <Loading />); // here
`,
      "apps/admin/src/list.tsx": `import { qd } from "./quickdraw";
export const List = () => <p>{qd.task.useList({}).status}</p>;
`,
      // The status of a query, right beside the session
      "apps/admin/src/menu.tsx": `import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
export function Menu() {
  const { isKnown } = useQuickdraw(); // here
  const { status } = qd.task.useList({});
  return isKnown && qd.task.useList({}).status === status ? <p /> : null;
}
`,
      // Only what the app shows counts
      "apps/admin/src/gate.test.tsx": `import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
const { isKnown, status } = useQuickdraw();
`,
      [WEB]: `import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
export function Gate() {
  const { isKnown, status } = useQuickdraw();
  return isKnown ? <p /> : <p>{status}</p>;
}
`,
      "apps/web/src/page.test.tsx": `import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
export const known = useQuickdraw().isKnown;
`,
    });
  });

  it("takes two variables of one name for two things, and one for one", () => {
    const from = `import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
import { Component } from "react";
`;
    for (const code of [
      // The props of two components
      `export function Gate(props) {
  return props.isKnown ? <p /> : <Loading />; // here
}
export const Badge = (props) => <p>{props.status}</p>;
`,
      `export function Gate({ session }) {
  return session.isKnown ? <p /> : <Loading />; // here
}
export function Badge({ session }) {
  return <p>{session.status}</p>;
}
`,
      // The session in one of them, a row in the other
      `export function Gate() {
  const session = useQuickdraw();
  return session.isKnown ? <p /> : <Loading />; // here
}
export function Row({ id }) {
  const session = qd.session.useEntity(id).data;
  return <p>{session.status}</p>;
}
`,
      `export class Gate extends Component {
  render() { return this.props.isKnown ? <p /> : <Loading />; } // here
}
export class Badge extends Component {
  render() { return <p>{this.props.status}</p>; }
}
`,
      // Another member of the same thing
      `export const Gate = (props) =>
  props.session.isKnown ? <p>{props.task.status}</p> : <Loading />; // here
`,
    ]) {
      expectPlaces(sessionEndedScreen, { [WEB]: `${from}${code}` });
    }
    for (const code of [
      `export const Gate = (props) => (props.isKnown ? <p /> : <p>{props.status}</p>);
`,
      `export function Gate(props) {
  const { isKnown, status } = props.session;
  return isKnown ? <p /> : <p>{status}</p>;
}
`,
      `export function Gate(props) {
  const { isKnown } = props.session;
  return isKnown ? <p /> : <p>{props.session.status}</p>;
}
`,
      `export class Gate extends Component {
  render() { return this.props.isKnown ? <p /> : <p>{this.props.status}</p>; }
}
`,
    ]) {
      expectPlaces(sessionEndedScreen, { [WEB]: `${from}${code}` });
    }
  });

  it("knows the session under the names that the app has for it", () => {
    const gate = `import { useSession } from "./useSession";
export const Gate = () => (useSession().isKnown ? <p /> : <Loading />);
`;
    for (const hook of [
      "export const useSession = () => useQuickdraw();",
      "export function useSession() { return useQuickdraw(); }",
      "export function useSession() { const session = useQuickdraw(); return session; }",
    ]) {
      const files = {
        [WEB]: gate,
        "apps/web/src/useSession.ts": `import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
${hook}
`,
      };
      expectPlaces(sessionEndedScreen, {
        ...files,
        "apps/web/src/ended.ts": `import { useSession } from "./useSession";
export const useEnded = () => useSession().status === "refused";
`,
      });
      expectPlaces(sessionEndedScreen, { ...files, [WEB]: gate.replace(/(?=\n$)/u, " // here") });
    }
  });
});

describe("self-list-policy", () => {
  /** A service with two lists of a user's own, by `userId` and by `teamId`. */
  const lists = (access: string, mark = "", second = mark): Files => ({
    [SHARED]: `import { defineContract } from "@fitzzero/quickdraw-core";
export const chatContract = defineContract("chatService", {
  methods: {},
  collections: { mine: { scope: "userId" }, starred: { scope: "teamId" }, byTeam: { scope: "teamId" } },
});
`,
    [API]: `import { anyOf, inherit, owner } from "@fitzzero/quickdraw-core/server";
import { chatContract, teamContract } from "@project/shared";
const self = { scopeAccess: "self" } as const;
qd.defineService(chatContract, {
  ${access}
  collections: {
    mine: { scopeAccess: "self", requires: { service: "Read" } },${mark}
    starred: self,${second}
    byTeam: { anchor: teamContract },
  },
  methods,
});
`,
  });
  const found = " // here: of `chatService`";

  it("finds the lists of a user's own on a service with a policy", () => {
    expectPlaces(
      selfListPolicy,
      lists('access: inherit({ from: teamContract, via: "teamId" }),', found),
    );
    expectPlaces(selfListPolicy, lists('access: anyOf(owner("userId"), other),', found));
    expectPlaces(selfListPolicy, lists('access: ownersOf("userId"),', found));
    expectPlaces(selfListPolicy, lists('model: "chat",'));
  });

  /** A service over one contract, with its lists as `collections` and what it says about them. */
  const serviceWith = (
    collections: string,
    more = "access: policy,",
    contract = "mine: {}",
  ): Files => ({
    [SHARED]: `import { defineContract } from "@fitzzero/quickdraw-core";
export const chatContract = defineContract("chatService", { methods: {}, collections: { ${contract} } });
`,
    [API]: `import { owner } from "@fitzzero/quickdraw-core/server";
import { outside } from "@acme/shared";
import { chatContract } from "@project/shared";
qd.defineService(chatContract, {
  methods, ${more}
  ${collections}
});
`,
  });

  it("says so when the code doesn't show the lists, or one of them", () => {
    for (const collections of [
      "collections: { mine: outside }, // here: `mine` of `chatService`: the code doesn't show whether",
      "collections: { mine: { ...outside } }, // here: the code doesn't show whether it has",
      "collections: { ...outside }, // here: doesn't show which lists of `chatService` are here",
      "collections: { mine: { scopeAccess: outside } }, // here: `mine` of `chatService`",
    ]) {
      expectPlaces(selfListPolicy, serviceWith(collections));
    }
    expectPlaces(
      selfListPolicy,
      serviceWith(
        "collections: { mine: { anchor: team }, ...outside }, // here: which lists",
        "access: policy,",
        "mine: {}, ...more",
      ),
    );
    expectPlaces(selfListPolicy, {
      ...(serviceWith("") as Record<string, string>),
      [API]: `import { chatContract } from "@project/shared";
export const define = (definition: Definition) => qd.defineService(chatContract, definition); // here: which lists
export const other = (more: Definition) =>
  qd.defineService(chatContract, {
    ...more,
    collections: { mine: { scopeAccess: "self" } }, // here: it matters only if the service has a policy
  });
`,
    });
  });

  it("has no doubt about what the code shows to be right", () => {
    // Each list has either an anchor or the user's own rows
    expectPlaces(
      selfListPolicy,
      serviceWith("collections: { mine: { ...outside, anchor: team } },"),
    );
    // The contract has no other list
    const anchored = "collections: { ...outside, mine: { anchor: team } },";
    expectPlaces(selfListPolicy, serviceWith(anchored));
    expectPlaces(selfListPolicy, serviceWith("collections: outside,", "access: policy,", ""));
    const by = 'mine: { scope: "userId" }';
    const own = 'access: owner("userId"),';
    expectPlaces(selfListPolicy, serviceWith("collections: { mine: outside },", own, by));
    expectPlaces(selfListPolicy, serviceWith("collections: outside,", own, by));
    expectPlaces(selfListPolicy, serviceWith("collections: outside,", ""));
  });

  it("leaves a list alone that is by the column of the policy's `owner`", () => {
    expectPlaces(selfListPolicy, lists('access: owner("userId"),', "", found));
  });
});

describe("kit-share-all", () => {
  const methods = `import { crud, search } from "@fitzzero/quickdraw-core/server";
import { taskContract } from "@project/shared";
const kit = crud.handlers(taskContract, { access });
const { list, getMany: many } = kit;
const lasting = { share: "all" } as const;
export const taskService = qd.defineService(taskContract, {
  methods: {
    get: { ...kit.get, share: "all" },
    list: { ...kit.list, share: "all" }, // here: on \`list\`
    getMany: { ...many, share: "all", ttlMs: 5_000 }, // here: on \`getMany\`
    search: { ...search.handlers(taskContract, {}).search, share: "all" as const }, // here
    cards: { ...kit.cards, share: "all" }, // here: a name of the contract's own
    count: { access, share: "all", handler },
    other: { ...list, share: "caller" },
  },
});
`;

  it("finds the kit's methods that answer each caller for themselves", () => {
    expectPlaces(kitShareAll, methods);
    expect(kitShareAll.detect(noteApp(methods))).toHaveLength(4);
  });

  it("says so when the code doesn't show what method that is", () => {
    expectPlaces(
      kitShareAll,
      `import { feed } from "@fitzzero/quickdraw-core/server";
const own = { access, handler };
export const methods = (kit: Kit) => ({
  list: { ...kit.list, share: "all" }, // here: doesn't show whether this is a kit's method
  count: { ...own, share: "all" },
  news: { ...feed.handlers(contract).news, share: "all" },
});
`,
    );
  });

  it("finds a `share` that comes from somewhere else, and one that can't be read", () => {
    expectPlaces(
      kitShareAll,
      `import { crud } from "@fitzzero/quickdraw-core/server";
import { outside } from "@acme/shared";
import { taskContract } from "@project/shared";
const kit = crud.handlers(taskContract, { access });
const lasting = { share: "all", ttlMs: 5_000 } as const;
const own = { share: "caller", ttlMs: 5_000 } as const;
const share = "all";
qd.defineService(taskContract, {
  methods: {
    get: { ...kit.get, ...lasting },
    list: { ...kit.list, ...lasting }, // here: on \`list\`; it comes from what is spread here
    getMany: { ...kit.getMany, share }, // here: on \`getMany\`
    search: { ...kit.list, ...own },
    board: { ...kit.list, share: isLive ? "caller" : "all" }, // here: if its \`share\` is \`"all"\`: the code doesn't show that
    cards: { ...kit.list, ...outside }, // here: if its \`share\` is
    recent: { ...kit.list, ttlMs: 5_000 },
    first: kit.list,
    count: { ...outside, access, handler },
    last: { ...kit["list"], ...lasting }, // here: on \`list\`; it comes from what is spread here
    other: { ...kit["get"], ...lasting },
  },
});
`,
    );
  });

  it("finds it on a method that a `const` holds, and through a function of the app's", () => {
    expectPlaces(
      kitShareAll,
      `import { crud } from "@fitzzero/quickdraw-core/server";
import { outside } from "@acme/shared";
import { taskContract } from "@project/shared";
const kit = crud.handlers(taskContract, { access });
const lasting = { share: "all", ttlMs: 5_000 } as const;
const list = kit.list;
const { getMany } = kit;
const cached = (method, share = "caller") => ({ ...method, share });
const keyed = (method, options) => ({ ...method, ...options });
qd.defineService(taskContract, {
  methods: {
    list: { ...list, ...lasting }, // here: on \`list\`; it comes from what is spread here
    getMany: { ...getMany, ...lasting }, // here: on \`getMany\`; it comes from
    get: { ...kit.get, ...lasting },
    search: cached(kit.list, "all"), // here: on \`list\`
    board: keyed(kit.list, { share: "all" }), // here: on \`list\`
    recent: keyed(kit.list, outside), // here: on \`list\`, if its \`share\` is
    cards: cached(kit.list),
    first: keyed(kit.list, { ttlMs: 5_000 }),
    count: cached(kit.get, "all"),
  },
});
`,
    );
  });

  it("isn't sure about a method with a handler of its own, or a `share` under a condition", () => {
    expectPlaces(
      kitShareAll,
      `import { crud } from "@fitzzero/quickdraw-core/server";
import { taskContract } from "@project/shared";
const kit = crud.handlers(taskContract, { access });
const lasting = { share: "all", ttlMs: 5_000 } as const;
const handler = async () => ({ items: [], nextCursor: null });
const logged = (method) => ({ ...method, ...lasting, handler: (args) => method.handler(args) });
const live = () => ({ ...kit.list, share: isLive ? "all" : "caller" });
qd.defineService(taskContract, {
  methods: {
    list: { ...kit.list, ...lasting, handler }, // here: on \`list\`, if its \`handler\` is still the kit's
    getMany: { ...kit.getMany, handler, ...lasting }, // here: on \`getMany\`, if its \`handler\`
    search: logged(kit.list), // here: on \`list\`, if its \`handler\`
    board: { handler, ...kit.list, ...lasting }, // here: on \`list\`, if its \`handler\`
    cards: { ...kit.list, ...(isLive ? lasting : {}) }, // here: on \`list\`, if its \`share\` is
    count: { ...kit.list, ...(isLive ? { share: "caller" } : lasting) }, // here: if its \`share\` is
    recent: { ...kit.list, ...(isLive ? { share: "caller" } : {}) },
    first: { ...kit.get, ...lasting, handler },
    last: live(), // here: on \`list\`, if its \`share\` is
  },
});
`,
    );
  });

  it("knows which of the kits' methods depend on who asks", () => {
    const methodOf = (kit: string, name: string, mark: string): string =>
      `import { ${kit} } from "@fitzzero/quickdraw-core/server";
import { taskContract } from "@project/shared";
const kit = ${kit}.handlers(taskContract, { access });
qd.defineService(taskContract, { methods: { ${name}: { ...kit.${name}, share: "all" } } });${mark}
`;
    for (const [kit, name] of [
      ...[["crud", "list"] as const, ["crud", "getMany"] as const, ["search", "search"] as const],
      ...[["sharing", "listShares"] as const, ["sharing", "listMembers"] as const],
      ...[["admin", "adminList"] as const, ["admin", "adminGet"] as const],
    ]) {
      const code = methodOf(kit, name, ` // here: on \`${name}\``);
      expectPlaces(kitShareAll, code);
      expect(edited(kitShareAll, code)).toContain('share: "caller"');
    }
    for (const [kit, name] of [
      ["crud", "get"],
      ["admin", "adminMeta"],
      ["admin", "adminSubscribers"],
    ] as const) {
      expectPlaces(kitShareAll, methodOf(kit, name, ""));
    }
  });

  it("leaves a `share` alone beside a handler of the app's own", () => {
    const code = `import { crud } from "@fitzzero/quickdraw-core/server";
import { outside } from "@acme/shared";
import { taskContract } from "@project/shared";
const kit = crud.handlers(taskContract, { access });
const own = async () => ({ items: [] });
qd.defineService(taskContract, {
  methods: {
    list: { ...kit.list, handler: async () => ({ items: [] }), share: "all" },
    getMany: { ...kit.getMany, share: "all", handler: own },
    search: { ...kit.list, async handler() { return { items: [] }; }, share: "all" },
    board: { handler: own, ...kit.list, share: "all" }, // here: on \`list\`
    cards: { ...kit.list, handler: kit.list.handler, share: "all" }, // here: on \`list\`
    recent: { ...kit.list, handler: outside.handler, share: "all" }, // here: on \`list\`, if its \`handler\` is still the kit's
  },
});
`;
    expectPlaces(kitShareAll, code);
    // Only where the kit's own handler surely is
    const shares = [...edited(kitShareAll, code).matchAll(/share: "(\w+)"/gu)].map(
      (match) => match[1],
    );
    expect(shares).toEqual(["all", "all", "all", "caller", "caller", "all"]);
  });

  it("edits a `share` only where nothing after the kit's method can bring another handler", () => {
    const code = (
      method: string,
      mark = "",
    ): string => `import { crud } from "@fitzzero/quickdraw-core/server";
import { outside } from "@acme/shared";
import { taskContract } from "@project/shared";
const kit = crud.handlers(taskContract, { access });
const HANDLER = "handler";
const handler = async () => ({ items: [] });
const own = { handler };
const wrap = (given) => ({ handler: given });
export const define = (overrides, name) =>
  qd.defineService(taskContract, { methods: { list: ${method} } });${mark}
`;
    const UNLESS = " // here: on `list`, if its `handler` is still the kit's";
    for (const [method, mark] of [
      // The app's own handler, however it gets there
      ['{ ...kit.list, ...own, share: "all" }', ""],
      ['{ ...kit.list, share: "all", ...own }', ""],
      ['{ ...kit.list, ...{ ttlMs: 5, handler: async () => [] }, share: "all" }', ""],
      ['{ ...kit.list, ...wrap(handler), share: "all" }', ""],
      ['{ ...kit.list, [HANDLER]: handler, share: "all" }', ""],
      ['{ ...kit.list, ...overrides, handler, share: "all" }', ""],
      // Another method of the kit's takes its place, and that one may have it
      ['{ ...kit.list, ...kit.get, share: "all" }', ""],
      // What can bring one, or the kit's back
      ['{ ...kit.list, ...overrides, share: "all" }', UNLESS],
      ['{ ...kit.list, ...outside, share: "all" }', UNLESS],
      ['{ ...kit.list, share: "all", ...overrides }', " // here: on `list`, if its `"],
      ['{ ...kit.list, handler, ...overrides, share: "all" }', UNLESS],
      ['{ ...kit.list, handler: own.handler, ...overrides, share: "all" }', UNLESS],
      ['{ ...kit.list, ...(isLive ? own : {}), share: "all" }', UNLESS],
      ['{ ...kit.list, ...(isLive ? { handler: kit.list.handler } : own), share: "all" }', UNLESS],
      ['{ ...kit.list, ...(isLive ? own : { handler: kit.list.handler }), share: "all" }', UNLESS],
      ['{ ...kit.list, [name]: handler, share: "all" }', UNLESS],
      ['{ ...kit.list, handler: overrides.handler, share: "all" }', UNLESS],
    ] as const) {
      expectPlaces(kitShareAll, code(method, mark));
      expect(edited(kitShareAll, code(method))).toBe(code(method));
    }
    for (const method of [
      '{ ...kit.list, ...{ ttlMs: 5 }, share: "all" }',
      '{ ...kit.list, ttlMs: 5, share: "all" }',
      '{ ...overrides, ...own, ...kit.list, share: "all" }',
      '{ ...kit.list, handler: kit.list.handler, share: "all" }',
      '{ ...kit.list, ...{ handler: kit.list.handler }, share: "all" }',
      '{ ...kit["list"], share: "all" }',
    ]) {
      expectPlaces(kitShareAll, code(method, " // here: on `list`"));
      expect(edited(kitShareAll, code(method))).toContain('share: "caller"');
    }
    expectPlaces(kitShareAll, code('{ ...kit["get"], share: "all" }'));
    // The object that has it is no method by itself: another one takes it on
    const around = (
      rest: string,
    ): string => `import { crud, initQuickdraw } from "@fitzzero/quickdraw-core/server";
const qd = initQuickdraw();
const kit = crud.handlers(taskContract, { access });
const own = async () => ({ items: [] });
const mine = (method) => ({ ...method, handler: own });
const as = (method) => method;
${rest}
`;
    const DOUBT = " // here: on `list`, if its `handler` is still the kit's";
    const define = (list: string): string =>
      `qd.defineService(taskContract, { methods: { list: ${list} } });`;
    const ALL = 'const all = { list: { ...kit.list, share: "all" }, get: kit.get };';
    const CACHED = 'const cached = { ...kit.list, share: "all" };';
    const mineOf = (list: string): string => define(`{ ...${list}, handler: own }`);
    for (const taken of [
      // A member by a pattern, in brackets, or of what has all of them under another name
      `${ALL}${DOUBT}\nconst { list } = all;\n${mineOf("list")}`,
      `${ALL}${DOUBT}\nconst { list: other } = all;\n${mineOf("other")}`,
      `${ALL}${DOUBT}\nconst { "list": other } = all;\n${mineOf("other")}`,
      `${ALL}${DOUBT}\nconst { [name]: other } = all;\n${mineOf("other")}`,
      `const all = { tasks: { list: { ...kit.list, share: "all" } } };${DOUBT}\nconst { tasks: { list } } = all;\n${mineOf("list")}`,
      `${ALL}${DOUBT}\nconst { get, ...rest } = all;\n${mineOf("rest.list")}`,
      `${CACHED}${DOUBT}\nconst { handler, ...rest } = cached;\n${mineOf("rest")}`,
      `${ALL}${DOUBT}\n${mineOf('all["list"]')}`,
      `${ALL}${DOUBT}\n${mineOf("all[name]")}`,
      `${ALL}${DOUBT}\n${mineOf("(all as Methods).list")}`,
      `${ALL}${DOUBT}\nconst same = all;\n${mineOf("same.list")}`,
      `const all = { tasks: { list: { ...kit.list, share: "all" } } };${DOUBT}\n${mineOf("all.tasks.list")}`,
      `${ALL}${DOUBT}\nconst more = { ...all };\n${mineOf("more.list")}`,
      `${CACHED}${DOUBT}\nconst pair = { first: cached, second: cached };\n${mineOf("pair.second")}`,
      `const cached = { ...kit.list, share: "all" };${DOUBT}\n${define("{ ...cached, handler: own }")}`,
      `const cached = { ...kit.list, share: "all" };${DOUBT}\nconst same = cached;\n${define("{ ...same, handler: own }")}`,
      `const all = { list: { ...kit.list, share: "all" } };${DOUBT}\n${define("{ ...all.list, handler: own }")}`,
      `const cached = { ...kit.list, share: "all" };${DOUBT}\n${define("mine(cached)")}`,
      `const cached = isLive ? { ...kit.list, share: "all" } : {};${DOUBT}\n${define("{ ...cached, handler: own }")}`,
      `const make = () => ({ ...kit.list, share: "all" });${DOUBT}\n${define("{ ...make(), handler: own }")}`,
      `${define('mine({ ...kit.list, share: "all" })')}${DOUBT}`,
      `export const method = new Method({ ...kit.list, share: "all" });${DOUBT}`,
      `const cached = { ...kit.list, share: "all" };${DOUBT}\nlog(cached.share);\n${define("{ ...cached, handler: own }")}`,
      `const a = isLive ? { ...kit.list, share: "all" } : b;${DOUBT}\nconst b = a;\n${define("{ ...b, handler: own }")}`,
      `const a = b;\nconst b = a;\nconst cached = [{ ...kit.list, share: "all" }];${DOUBT}`,
    ]) {
      const found = kitShareAll.detect(noteApp(around(taken)));
      expect(found.map(({ detail }) => detail)).toContain(DOUBT.slice(" // here: ".length));
      expect(edited(kitShareAll, around(taken))).toBe(around(taken));
    }
    for (const taken of [
      `const cached = { ...kit.list, share: "all" };\n${define("cached")}`,
      `const make = () => ({ ...kit.list, share: "all" });\n${define("make()")}`,
      define('as({ ...kit.list, share: "all" })'),
      // Another member is taken on, or only something of it is read
      `const all = { list: { ...kit.list, share: "all" }, get: kit.get };\n${define("{ ...all.get, handler: own }")}`,
      `const cached = { ...kit.list, share: "all" };\nlog(cached.share);\nexport { cached };`,
      `${ALL}\n${mineOf('all["get"]')}`,
      `${ALL}\nconst { get } = all;\n${mineOf("get")}`,
      `${ALL}\nconst { list } = all;\nlog(list.share);`,
      `${ALL}\nconst { list } = all;\nqd.defineService(taskContract, { methods: { list } });`,
      // One service has it as it is, whatever else takes it
      `const cached = { ...kit.list, share: "all" };\n${define("cached")}\n${define("{ ...cached, handler: own }")}`,
      `export const methods = { list: { ...kit.list, share: "all" } };`,
    ]) {
      expect(edited(kitShareAll, around(taken))).toContain('share: "caller"');
    }
    // Another file takes it on, or only another member
    const ALL_TS = "apps/api/src/all.ts";
    const exported = around(`export ${ALL}`);
    const inFiles = (name: string): Files => ({
      [ALL_TS]: exported,
      [API]: `import { all } from "./all";\nconst { ${name} } = all;\n${mineOf(name)}\n`,
    });
    expect(edited(kitShareAll, inFiles("list"), ALL_TS)).toBe(exported);
    expect(edited(kitShareAll, inFiles("get"), ALL_TS)).toContain('share: "caller"');
    // One that is set later
    const later = `import { crud } from "@fitzzero/quickdraw-core/server";
const kit = crud.handlers(taskContract, { access });
const list = { ...kit.list, share: "all" };
list.handler = async () => ({ items: [] });
`;
    expect(edited(kitShareAll, later)).toBe(later);
  });

  it("writes `caller` there and nowhere else", () => {
    const shares = [...edited(kitShareAll, methods).matchAll(/share: ("\w+")/gu)].map(
      (match) => match[1],
    );
    // The first is \`lasting\`, then \`get\`. A name of the contract's own is for a person.
    expect(shares).toEqual([
      '"all"',
      '"all"',
      ...Array<string>(3).fill('"caller"'),
      '"all"',
      '"all"',
      '"caller"',
    ]);
    // What holds "all" can be used for a method that may have it, so a person decides.
    const held = `import { crud } from "@fitzzero/quickdraw-core/server";
const share = "all";
const lasting = { share } as const;
const kit = crud.handlers(taskContract, { access });
qd.defineService(taskContract, {
  methods: { list: { ...kit.list, share }, getMany: { ...kit.getMany, ...lasting } },
});
`;
    expect(edited(kitShareAll, held)).toBe(held);
  });
});

describe("connection-recovery", () => {
  it("finds the option in a server's `socket`, and what may go to one", () => {
    expectPlaces(connectionRecovery, {
      [API]: `import { Server } from "socket.io";
import { socket } from "./socket";
qd.createServer({ services, socket: { connectionStateRecovery: {} } }); // here
qd.createServer({ services, socket });
new Server(http, { connectionStateRecovery: {} });
const start = (own: Options) => qd.createServer({ services, socket: own });
start({ connectionStateRecovery: {} }); // here: doesn't show which server gets this
`,
      "apps/api/src/socket.ts": `const connectionStateRecovery = {};
export const socket = { cors, connectionStateRecovery }; // here
export const other = { connectionStateRecovery: {} }; // here: doesn't show which server
`,
    });
  });

  it("says so when another package makes a server's options, and not for what the app hands on", () => {
    expectPlaces(connectionRecovery, {
      [SHARED]: `export function socketFor(more: Options) {
  if (more.cors) return more;
  return { cors: false };
}
`,
      [API]: `import { outside } from "@acme/shared";
import * as own from "@project/shared";
qd.createServer({ services, socket: outside }); // here: \`connectionStateRecovery\` may be there: look inside
qd.createServer({ ...outside, services }); // here
qd.createServer({ services, socket: { ...outside.socket, pingInterval } }); // here
const { socket: taken } = outside;
qd.createServer({ services, socket: taken }); // here
export const start = (socket: Options) => [
  qd.createServer({ services, socket }),
  qd.createServer({ services, socket: { ...outside, ...socket } }), // here
  qd.createServer({ services, socket: own.socketFor(socket) }),
];
qd.createServer({ services, socket: { cors } });
`,
    });
  });

  it("takes it out where the code shows the server, and `socket` with it when that is empty then", () => {
    const code = `import { Server } from "socket.io";
${QD}qd.createServer({
  services,
  socket: { connectionStateRecovery: { maxDisconnectionDuration: 120_000 } },
});
createTestApp({ services, socket: { pingInterval: 25_000, connectionStateRecovery: {} } });
new Server(http, { connectionStateRecovery: {} });
`;
    const text = edited(connectionRecovery, code).replaceAll(/\s+/gu, " ");
    expect(text).toContain("qd.createServer({ services });");
    expect(text).toContain("socket: { pingInterval: 25_000 }");
    expect(text).toContain("new Server(http, { connectionStateRecovery: {} });");
    // Out of a `const` too, when only quickdraw's calls name it
    const held = `${QD}const socket = { cors, connectionStateRecovery: {} };
qd.createServer({ services, socket });
createTestApp({ services, socket });
`;
    expect(edited(connectionRecovery, held).replaceAll(/\s+/gu, " ")).toContain(
      "const socket = { cors };",
    );
    const files = {
      [API]: `import { socket } from "./socket";
${QD}qd.createServer({ services, socket });
`,
      "apps/api/src/socket.ts":
        "export const socket = { cors, connectionStateRecovery: {} }; // here\n",
    };
    expectPlaces(connectionRecovery, files);
    expect(edited(connectionRecovery, files, "apps/api/src/socket.ts")).toContain(
      "export const socket = { cors };",
    );
  });

  it("is sure of it, and takes it out, only where no other package has the server", () => {
    const socket = "socket: { pingInterval: 1, connectionStateRecovery: {} }";
    const start = `import { initQuickdraw } from "@fitzzero/quickdraw-core/server";
export const qd = initQuickdraw();
export const { createServer: makeServer } = qd;
`;
    for (const [head, call, isOwn] of [
      ['import { qd } from "./qd";', "qd.createServer", true],
      ['import { makeServer } from "./qd";', "makeServer", true],
      ['import * as own from "./qd";', "own.qd.createServer", true],
      ['import { createServer } from "@fitzzero/quickdraw-core/server";', "createServer", true],
      ['import { realtime } from "@acme/shared";', "realtime.createServer", false],
      ['import realtime from "@acme/shared";', "realtime.createServer", false],
      ['import * as realtime from "@acme/shared";', "realtime.createServer", false],
      ['const realtime = await import("@acme/shared");', "realtime.createServer", false],
      ['import { createServer } from "@acme/shared";', "createServer", false],
      ['import { createServer as start } from "@acme/shared";', "start", false],
      [
        'import { realtime } from "@acme/shared";\nconst { createServer } = realtime;',
        "createServer",
        false,
      ],
      ['import { platform } from "@acme/shared";', "platform.qd.createServer", false],
      [
        'import { makeRealtime } from "@acme/shared";\nconst realtime = makeRealtime();',
        "realtime.createServer",
        false,
      ],
      ['import { qd } from "@server/quickdraw";', "qd.createServer", false],
    ] as const) {
      for (const given of ["services: []", "port", "...options"]) {
        const code = `${head}\n${call}({ ${given}, ${socket} });\n`;
        const files = { [API]: code, "apps/api/src/qd.ts": start };
        const [found] = connectionRecovery.detect(noteApp(files));
        expect(found?.detail).toBe(
          isOwn ? undefined : "the code doesn't show which server gets this",
        );
        expect(edited(connectionRecovery, files) === code).toBe(!isOwn);
      }
    }
  });

  it("leaves it where the app's own Socket.IO server gets it too", () => {
    const own = `import { Server } from "socket.io";
import { start } from "./start";
${QD}`;
    for (const code of [
      `const socket = { cors, connectionStateRecovery: {} }; // here
qd.createServer({ services, socket });
new Server(http, socket);
`,
      // Only the second call gives it
      `const socketFor = ({ recovery }) => ({ cors, connectionStateRecovery: recovery }); // here: doesn't show
qd.createServer({ services, socket: socketFor({}) });
new Server(http, socketFor({ recovery: {} }));
`,
      `const socketFor = ({ recovery }) => ({ cors, connectionStateRecovery: recovery }); // here
qd.createServer({ services, socket: socketFor({ recovery: {} }) });
new Server(http, socketFor({ recovery: {} }));
`,
      `export const socket = { cors, connectionStateRecovery: {} }; // here
qd.createServer({ services, socket });
`,
      `const options = { services, socket: { connectionStateRecovery: {} } }; // here
qd.createServer(options);
start(options);
`,
    ]) {
      const files = {
        [API]: `${own}${code}`,
        "apps/api/src/own.ts": `import { Server } from "socket.io";
import { socket } from "./app";
new Server(http, socket);
`,
      };
      expectPlaces(connectionRecovery, files);
      expect(edited(connectionRecovery, files)).toBe(files[API]);
    }
  });

  it("leaves a shared one that the app takes under another name, or in another way", () => {
    const config = "export const socketOptions = { cors, connectionStateRecovery: {} }; // here\n";
    const taken = (own: string, barrel = "export {};") => ({
      "apps/api/src/config.ts": config,
      "apps/api/src/barrel.ts": barrel,
      "apps/api/src/own.ts": `${own}\nnew Server(http, own);\n`,
      [API]: `import { socketOptions } from "./config";
${QD}qd.createServer({ services, socket: socketOptions });
`,
    });
    for (const files of [
      taken('import { socketOptions as own } from "./config";'),
      taken('import * as config from "./config";\nconst own = config.socketOptions;'),
      taken('const { socketOptions: own } = await import("./config");'),
      taken('const own = (await import("./config")).socketOptions;'),
      taken('import { own } from "./barrel";', 'export { socketOptions as own } from "./config";'),
      taken(
        'import { all } from "./barrel";\nconst own = all.socketOptions;',
        'export * as all from "./config";',
      ),
      { ...taken("const own = {};"), "own.mjs": 'import { socketOptions } from "./config.js";\n' },
    ]) {
      expectPlaces(connectionRecovery, files);
      expect(edited(connectionRecovery, files, "apps/api/src/config.ts")).toBe(config);
    }
    // Quickdraw's calls alone have it, and other things of the app have its name too
    const local = {
      [API]: `${QD}const socketOptions = { cors, connectionStateRecovery: {} };
qd.createServer({ services, socket: socketOptions });
`,
      "apps/api/src/own.ts": "new Server(http, settings.socketOptions);\n",
    };
    expect(edited(connectionRecovery, local)).toContain("socketOptions = { cors }");
    for (const files of [
      taken("const own = { socketOptions: 1 };", 'export { socketOptions } from "./config";'),
      taken(
        'import { own as socketOptions } from "./a";',
        'export { own as socketOptions } from "./a";',
      ),
      { ...taken("const own = {};"), "own.config.js": "export default {};\n" },
    ]) {
      const text = edited(connectionRecovery, files, "apps/api/src/config.ts");
      expect(text).toContain("socketOptions = { cors }");
    }
  });

  it("names it, and edits nothing, where a server of the app's own may get the object", () => {
    const head = `import { Server } from "socket.io";
import { Platform } from "@acme/shared";
${QD}`;
    const options = "{ pingInterval: 1, connectionStateRecovery: {} }";
    const HERE = " // here";
    const DOUBT = " // here: the code doesn't show which server gets this";
    for (const code of [
      // A function inside quickdraw's call has the object too
      `const all = [];
const keep = (given) => { all.push(given); return given; };
qd.createServer({ services, socket: keep(${options}) });${HERE}
new Server(http, all[0]);`,
      `let kept;
qd.createServer({ services, socket: (kept = ${options}) });${HERE}
new Server(http, kept);`,
      `const socket = ${options};${HERE}
qd.createServer({ services, socket: keep(socket) });`,
      `const make = () => keep(${options});${HERE}
qd.createServer({ services, socket: make() });`,
      `const make = () => (${options});${HERE}
qd.createServer({ services, socket: make() });
new Server(http, make());`,
      `const make = () => (${options});${HERE}
start(make);
qd.createServer({ services, socket: make() });`,
      `const make = () => (${options});${HERE}
qd.createServer({ services, socket: make() });
qd.createServer({ services, socket: keep(make) });`,
      `const make = () => { const own = ${options};${HERE}
  new Server(http, own);
  return own; };
qd.createServer({ services, socket: make() });`,
      // Nested in quickdraw's call
      `const socket = ${options};${HERE}
qd.createServer({ services, socket, peer: new Server(http, socket) });`,
      // A function, a class or a parameter that has a `createServer` of its own
      `export const start = (platform) => platform.createServer({ services, socket: ${options} });${DOUBT}`,
      `class Realtime { createServer(given) { return new Server(http, given.socket); } }
new Realtime().createServer({ services, socket: ${options} });${DOUBT}`,
      `new Platform().createServer({ services, socket: ${options} });${DOUBT}`,
      `const own = { createServer: (given) => new Server(http, given.socket) };
own.createServer({ services, socket: ${options} });${DOUBT}`,
      // A type that demands it: without it the code doesn't compile
      `interface Options { pingInterval: number; connectionStateRecovery: object }
const socket: Options = ${options};${HERE}
qd.createServer({ services, socket });`,
      `qd.createServer({ services, socket: ${options} satisfies Options });${HERE}`,
      `const make = (): Required<Options> => (${options});${HERE}
qd.createServer({ services, socket: make() });`,
      `const socket: { connectionStateRecovery: object } = ${options};${HERE}
qd.createServer({ services, socket });`,
      `import type { ServerOptions } from "socket.io";
const socket: ServerOptions & { connectionStateRecovery: object } = ${options};${HERE}
qd.createServer({ services, socket });`,
      `import type { ServerOptions } from "socket.io";
const socket: Partial<ServerOptions> & Own = ${options};${HERE}
qd.createServer({ services, socket });`,
      `const socket: object = ${options};${HERE}
qd.createServer({ services, socket });`,
      `qd.createServer({ services, socket: ${options} as Options });${HERE}`,
      `qd.createServer({ services, socket: <Options>${options} });${HERE}`,
    ]) {
      expectPlaces(connectionRecovery, `${head}${code}\n`);
      expect(edited(connectionRecovery, `${head}${code}\n`)).toBe(`${head}${code}\n`);
    }
    // By another name, or as a member, also when it's quickdraw's server that gets it there
    for (const own of [
      'import { options as own } from "./app";\nqd.createServer({ services, socket: own });',
      'import * as app from "./app";\nqd.createServer({ services, socket: app.options });',
    ]) {
      const files = {
        [API]: `${head}export const options = ${options};
qd.createServer({ services, socket: options });
`,
        "apps/api/src/own.ts": `${QD}${own}\n`,
      };
      expect(edited(connectionRecovery, files)).toBe(files[API]);
    }
    // Another file that has the whole module can take it by any name
    for (const own of [
      'import * as app from "./app";\nnew Server(http, app["options"]);',
      'import * as app from "./app";\nObject.values(app).forEach((it) => new Server(http, it));',
      'const load = () => import("./app");',
      'export * as config from "./app";',
    ]) {
      const files = {
        [API]: `${head}export const options = ${options};${HERE}
qd.createServer({ services, socket: options });
`,
        "apps/api/src/own.ts": `${own}\n`,
      };
      expectPlaces(connectionRecovery, files);
      expect(edited(connectionRecovery, files)).toBe(files[API]);
    }
  });

  it("takes it out of what goes right into quickdraw's servers and nowhere else", () => {
    const options = "{ pingInterval: 1, connectionStateRecovery: {} }";
    for (const code of [
      `qd.createServer({ services, ...(isLive ? { socket: ${options} } : {}) });`,
      `qd.createServer({ services, socket: ${options} as const });`,
      `const all = { services, socket: ${options} };
qd.createServer({ ...all, port });
createTestApp({ services, socket: all.socket });`,
      `const make = () => (${options});
qd.createServer({ services, socket: make() });
createTestApp({ services, socket: { ...make(), pingTimeout: 1 } });`,
      `const make = () => { return ${options}; };
qd.createServer({ services, socket: isLive ? make() : {} });`,
      `import type { ServerOptions } from "socket.io";
const socket: Partial<ServerOptions> = ${options};
qd.createServer({ services, socket });`,
      `import type { ServerOptions } from "socket.io";
const socket: Readonly<Omit<Pick<ServerOptions, "cors" | "pingInterval">, "cors">> = ${options};
qd.createServer({ services, socket });`,
      `import type { SocketOptions } from "@fitzzero/quickdraw-core/server";
const socket = ${options} satisfies SocketOptions;
qd.createServer({ services, socket });`,
      `const socket: any = ${options};
qd.createServer({ services, socket });`,
      `qd.createServer({ services, socket: isLive && ${options} });`,
      `import * as config from "./config";
export const socket = ${options};
qd.createServer({ services, socket, port: config.port });`,
    ]) {
      const files = {
        [API]: `${QD}${code}\n`,
        "apps/api/src/config.ts": "export const port = 1;\n",
        "apps/api/src/own.ts": 'import * as app from "./app";\nstart(app.qd);\n',
      };
      expect(edited(connectionRecovery, files)).not.toContain("connectionStateRecovery");
    }
  });

  it("takes nothing out but the option where the object has another name", () => {
    const code = `${QD}const all = { io: { connectionStateRecovery: {} } };
qd.createServer({ services, socket: all.io });
`;
    expect(edited(connectionRecovery, code).replaceAll(/\s+/gu, " ")).toContain("{ io: { } }");
  });

  it("is sure of it when only another part of `socket` is set later", () => {
    const code = `${QD}const options = { services, socket: { connectionStateRecovery: {} } };
options.socket.pingInterval = 5_000;
qd.createServer(options);
`;
    expect(connectionRecovery.detect(noteApp(code)).map(({ detail }) => detail)).toEqual([
      undefined,
    ]);
  });

  it("finds it where it's set on the options, and leaves that to a person", () => {
    const code = `${QD}const options = { services, socket: {} };
options.socket.connectionStateRecovery = {}; // here
const server = qd.createServer(options);
server.options.connectionStateRecovery ??= {}; // here: doesn't show which server gets this
const NAME = "connectionStateRecovery";
(options as Options)["socket"]["connectionStateRecovery"] = {}; // here
options.socket[NAME] = {}; // here
options.socket[name] = {};
options.socket["connectionStateRecoveryOff"] = {};
delete other.connectionStateRecovery;
if (options.socket.connectionStateRecovery === undefined) { start(); }
`;
    expectPlaces(connectionRecovery, code);
    expect(edited(connectionRecovery, code)).toBe(code);
  });
});

describe("channel-requires", () => {
  const contract = (
    channels: string,
  ): string => `import { defineContract } from "@fitzzero/quickdraw-core";
export const chatContract = defineContract("chatService", {
  methods: {},
  channels: {
    ${channels}
  },
});
`;

  it("finds a channel that neither its contract nor its service says something about", () => {
    expectPlaces(channelRequires, {
      [SHARED]:
        contract(`typing: { payload }, // here: \`typing\` of \`chatService\` has no \`requires\`, and its service no \`access\` for it
    cursor: { payload, requires: { room } },
    input: { payload, serve: "host" },`),
      [API]: `import { chatContract } from "@project/shared";
const onTyping = () => {};
qd.defineService(chatContract, { methods, channels: { typing: onTyping, cursor: onCursor } });
`,
    });
  });

  it("leaves one alone that the service opens to every user, or to nobody but some", () => {
    for (const access of ['"authenticated"', '{ service: "Admin" }']) {
      expectPlaces(channelRequires, {
        [SHARED]: contract("typing: { payload },"),
        [API]: `import { chatContract } from "@project/shared";
const channels = { typing: { access: ${access}, handler: onTyping } };
qd.defineService(chatContract, { methods, channels });
`,
      });
    }
    for (const [name, access] of [
      ["{ custom }", "custom(isMember)"],
      ["* as core", "core.custom(isMember)"],
    ] as const) {
      expectPlaces(channelRequires, {
        [SHARED]: contract("typing: { payload },"),
        [API]: `import ${name} from "@fitzzero/quickdraw-core/server";
import { chatContract } from "@project/shared";
const relay = (handler) => ({ access: ${access}, handler });
qd.defineService(chatContract, { methods, channels: { typing: relay(onTyping) } });
`,
      });
    }
  });

  it("asks every service that has the contract", () => {
    expectPlaces(channelRequires, {
      [SHARED]: contract("typing: { payload }, // here: its service no `access` for it"),
      [API]: `import { chatContract } from "@project/shared";
const channels = { typing: { access: "authenticated", handler: onTyping } };
qd.defineService(chatContract, { methods, channels });
qd.defineService(chatContract, { methods, channels: { typing: { handler: onTyping } } });
`,
    });
  });

  it("does not ask the service of another contract", () => {
    expectPlaces(channelRequires, {
      [SHARED]: `${contract("typing: { payload }, // here: its service no `access` for it")}
export const teamContract = defineContract("teamService", { methods: {}, channels: { typing: { payload } } });
`,
      [API]: `import { chatContract, teamContract } from "@project/shared";
qd.defineService(teamContract, { methods, channels: { typing: { access: "authenticated", handler } } });
qd.defineService(chatContract, { methods, channels: { typing: { handler } } });
`,
    });
  });

  it("says so when a channel, or all of them, are built somewhere else", () => {
    expectPlaces(channelRequires, {
      [SHARED]: `import { defineContract } from "@fitzzero/quickdraw-core";
import { typing } from "@acme/shared";
export const chatContract = defineContract("chatService", {
  methods: {},
  channels: { typing }, // here: is built somewhere else
});
export const make = (channels: Channels) =>
  defineContract("other", { methods: {}, channels }); // here: doesn't show which channels of \`other\`
`,
    });
  });

  it("says so when the service has the channel built somewhere else", () => {
    for (const channels of ["outside", "{ ...outside }", "{ typing: outside }"]) {
      expectPlaces(channelRequires, {
        [SHARED]: contract(
          "typing: { payload }, // here: the code doesn't show whether its service has an `access` for it",
        ),
        [API]: `import { outside } from "@acme/shared";
import { chatContract } from "@project/shared";
qd.defineService(chatContract, { methods, channels: ${channels} });
`,
      });
    }
  });

  it("says so when it finds no service of the contract", () => {
    expectPlaces(channelRequires, {
      [SHARED]: contract("typing: { payload }, // here: no service of this contract was found"),
    });
  });
});

describe("tracked-type", () => {
  const db = `import { trackPrisma } from "@fitzzero/quickdraw-core/prisma";
import { PrismaClient } from "@prisma/client";
export const prisma = new PrismaClient();
export const db = trackPrisma(prisma);
`;

  it("finds helpers that get the tracked client or its transaction as Prisma's type", () => {
    expectPlaces(trackedType, {
      "packages/db/src/index.ts": db,
      [API]: `import type { Prisma, PrismaClient } from "@prisma/client";
import { crud } from "@fitzzero/quickdraw-core/server";
import { db } from "@project/db";
type Tx = Prisma.TransactionClient;
async function bump(tx: Tx, id: string) { await tx.task.update({ where: { id } }); } // here: \`tx\` gets the tracked client at \`apps/api/src/app.ts:12\`
const close = async (id: string, client: PrismaClient) => await client.task.delete({ where: { id } }); // here
class Repo { constructor(private readonly prisma: PrismaClient) {} // here
  add = async () => await this.prisma.task.create({ data }); }
export const taskService = qd.defineService(taskContract, {
  methods: {
    done: { access, handler: async ({ input, db: own }) => {
      await db.$transaction(async (tx) => { await bump(tx, input.id); });
      await close(input.id, own);
      return new Repo(db);
    } },
    ...crud.handlers(taskContract, {
      onWrite: async (change, ctx, tx: Prisma.TransactionClient) => { await tx.log.create({ data }); }, // here: a kit gives \`tx\` the tracked client
    }),
  },
});
`,
    });
  });

  it("finds a helper that is a member of an object or a module", () => {
    expectPlaces(trackedType, {
      "packages/db/src/index.ts": db,
      "apps/api/src/tasks.ts": `import type { Prisma } from "@prisma/client";
export async function bump(tx: Prisma.TransactionClient) { await tx.task.update({ where }); } // here
export async function drop(tx: Prisma.TransactionClient) { await tx.task.delete({ where }); }
`,
      [API]: `import type { PrismaClient } from "@prisma/client";
import { db, prisma } from "@project/db";
import * as tasks from "./tasks";
const own = {
  add: async (client: PrismaClient) => { await client.task.create({ data }); }, // here
  async remove(client: PrismaClient) { await client.task.delete({ where }); }, // here
};
await db.$transaction(async (tx) => { await tasks.bump(tx); });
await own.add(db);
await own.remove(db);
await tasks.drop(prisma);
`,
    });
  });

  it("leaves helpers alone that only read, that get the untracked client, or have the type", () => {
    expectPlaces(trackedType, {
      "packages/db/src/index.ts": db,
      [API]: `import type { Prisma, PrismaClient } from "@prisma/client";
import type { Tracked, TrackedTransaction } from "@fitzzero/quickdraw-core/prisma";
import { db, prisma } from "@project/db";
async function load(tx: Prisma.TransactionClient, id: string) {
  return [await tx.task.findUnique({ where: { id } }), await tx.$queryRaw\`SELECT 1\`];
}
async function seed(client: PrismaClient) { await client.task.create({ data }); }
async function add(client: Tracked<PrismaClient>) { await client.task.create({ data }); }
async function bump(tx: TrackedTransaction<PrismaClient>) { await tx.task.update({ where }); }
await load(db, "1");
await seed(prisma);
await add(db);
await db.$transaction(async (tx) => { await bump(tx); });
`,
    });
  });

  it("finds the client itself when it's declared as Prisma's, once a helper has to ask for it", () => {
    const lazy = `import { trackPrisma } from "@fitzzero/quickdraw-core/prisma";
import type { PrismaClient } from "@prisma/client";
export const db = new Proxy({} as PrismaClient, { get: (_, name) => Reflect.get(client(), name) });MARK
`;
    const server = `import { db } from "@project/db";
qd.createServer({ services, db });
`;
    expectPlaces(trackedType, {
      "packages/db/src/index.ts": lazy.replace("MARK", " // here: the tracked client itself"),
      [API]: `${server}import type { PrismaClient } from "@prisma/client";
async function add(client: PrismaClient) { await client.task.create({ data }); } // here
await add(db);
`,
    });
    expectPlaces(trackedType, {
      "packages/db/src/index.ts": lazy.replace("MARK", ""),
      [API]: server,
    });
  });

  it("finds an app's own `Tracked`, and not another name for quickdraw's", () => {
    expectPlaces(
      trackedType,
      `import type { Tracked as CoreTracked } from "@fitzzero/quickdraw-core/prisma";
export type Tracked<C> = C & { readonly tracked: true }; // here: the app's own \`Tracked\`
export type TrackedTransaction = CoreTracked<Db>;
`,
    );
  });
});

describe("socket-retries", () => {
  it("finds `retries` wherever `socketOptions` is set, and leaves it alone when it's off", () => {
    expectPlaces(socketRetries, {
      [WEB]: `import { QuickdrawProvider } from "@fitzzero/quickdraw-core/client";
import { options } from "./options";
export const socketOptions = { retries: 5 }; // here
export const Shown = ({ given }) => (
  <>
    <QuickdrawProvider socketOptions={{ retries: 3 }} /> {/* here */}
    <QuickdrawProvider socketOptions={options} />
    <QuickdrawProvider socketOptions={socketOptions} />
    <QuickdrawProvider socketOptions={given} /> {/* here: look for \`retries\` in it */}
    <QuickdrawProvider socketOptions={{ transports: ["websocket"] }} />
  </>
);
createQuickdrawConnection({ url, socketOptions: { retries: 0 } });
fetchAgain({ retries: 3 });
`,
      "apps/web/src/options.ts":
        "export const options = { retries: 2, ackTimeout: 500 }; // here\n",
    });
  });

  it("says so when another package makes a connection's options, and not for what the app hands on", () => {
    expectPlaces(socketRetries, {
      [WEB]: `import { createQuickdrawConnection } from "@fitzzero/quickdraw-core/client";
import { outside } from "@acme/shared";
createQuickdrawConnection({ ...outside, url }); // here: \`socketOptions.retries\` may be there: look inside
createQuickdrawConnection({ url, socketOptions: outside }); // here: look for \`retries\` in it
createQuickdrawConnection({ url });
export const connect = (options: Options) => createQuickdrawConnection(options);
`,
    });
  });

  it("says so when a function gives one of two values, whichever stands first", () => {
    expectPlaces(socketRetries, {
      [WEB]: `import { outside } from "@acme/shared";
const either = (a, b) => (isDev ? a : b);
const none = () => ({ retries: 0 });
createQuickdrawConnection({ url, socketOptions: either({ retries: 0 }, { retries: 3 }) }); // here: look for \`retries\` in it
createQuickdrawConnection({ url, socketOptions: isDev ? none() : outside }); // here: look for \`retries\` in it
createQuickdrawConnection({ url, socketOptions: isDev ? none() : { retries: 3 } }); // here
createQuickdrawConnection({ url, socketOptions: isDev ? { retries: 0 } : { retries: 3 } }); // here: may have another value: look for \`retries\` in it
createQuickdrawConnection({ url, socketOptions: isDev ? { retries: 3 } : { retries: 0 } }); // here
createQuickdrawConnection({ url, socketOptions: either({ retries: 3 }, { retries: 0 }) }); // here: may have another value
const later = { retries: 3 };
if (isDev) { later.retries = 0; }
createQuickdrawConnection({ url, socketOptions: later }); // here: built somewhere else: look for
createQuickdrawConnection({ url, socketOptions: { retries: false } });
createQuickdrawConnection({ url, socketOptions: { retries: null } });
createQuickdrawConnection({ url, socketOptions: { retries: 0 } });
createQuickdrawConnection({ url, socketOptions: { retries: undefined } });
createQuickdrawConnection({ url, socketOptions: isDev ? { retries: 0 } : { retries: 0, ackTimeout } });
createQuickdrawConnection({ url, socketOptions: isDev ? none() : none() }); // here: look for \`retries\` in it
createQuickdrawConnection({ url, socketOptions: isDev ? none() : { ackTimeout } });
const config = () => (isDev ? { socket: { retries: 0 } } : { socket: { retries: 3 } });
createQuickdrawConnection({ url, socketOptions: config().socket }); // here: look for \`retries\` in it
// What the code sets later counts more than what it writes out before
const own = { ackTimeout };
own.retries = 3;
createQuickdrawConnection({ url, socketOptions: { retries: 0, ...own } }); // here: look for \`retries\` in it
createQuickdrawConnection({ url, socketOptions: isDev ? { retries: 0 } : own }); // here: look for \`retries\` in it
createQuickdrawConnection({ url, socketOptions: { ...{ retries: 0, ...own } } }); // here: look for \`retries\` in it
createQuickdrawConnection({ url, socketOptions: { retries: 0, ...{ ...own, url } } }); // here: look for \`retries\` in it
createQuickdrawConnection({ url, socketOptions: { ...own, retries: 0 } });
// What is spread after it can have another one, and what stands before it can't
createQuickdrawConnection({ url, socketOptions: { retries: 0, ...outside } }); // here: may have another value
createQuickdrawConnection({ url, socketOptions: { ...outside, retries: 0 } });
createQuickdrawConnection({ url, socketOptions: { retries: 0, ...{ ackTimeout } } });
export const connect = (given) => createQuickdrawConnection({ url, socketOptions: { ...none(), ...given } }); // here: may have another value
`,
    });
  });
});

describe("own-mcp-route", () => {
  const router = 'import { createMcpHttpRouter } from "@fitzzero/quickdraw-core/server/mcp";\n';

  it("finds a handler that comes after the router, on its path", () => {
    expectPlaces(
      ownMcpRoute,
      `${router}app.use(createMcpHttpRouter({ registry }));
app.post("/mcp", handle); // here: \`post("/mcp")\`
app.all("/mcp/", handle); // here
app.use("/mcp", (req, res) => { res.end(); }); // here
app.get("/mcp/tools", list);
`,
    );
    expectPlaces(
      ownMcpRoute,
      `${router}const path = "/agents";
app.use("/api", createMcpHttpRouter({ registry, path }));
app.post("/api/agents", handle); // here
app.post("/agents", handle);
app.post("/mcp", handle);
`,
    );
  });

  it("says so when a function gives the router one of two paths", () => {
    expectPlaces(
      ownMcpRoute,
      `${router}const either = (a, b) => (isOpen ? a : b);
app.use(createMcpHttpRouter({ registry, ...either({ path: "/own" }, { path: "/mcp" }) }));
app.post("/mcp", handle); // here: if the router has this \`path\`, which isn't shown
`,
    );
  });

  it("finds one beside a router that a `const` holds before it's mounted", () => {
    expectPlaces(
      ownMcpRoute,
      `${router}const mcp = createMcpHttpRouter({ registry });
app.post("/mcp", handle);
app.use(mcp);
app.post("/mcp", handle); // here: \`post("/mcp")\`
`,
    );
    // Where it's mounted decides, once or several times
    expectPlaces(ownMcpRoute, {
      [API]: `${router}export const mcp = createMcpHttpRouter({ registry });
app.use("/api", mcp);
app.post("/api/mcp", handle); // here
app.post("/mcp", handle);
`,
      "apps/api/src/admin.ts": `import { mcp } from "./app";
admin.use("/admin", mcp);
admin.post("/admin/mcp", handle); // here
`,
    });
    expectPlaces(
      ownMcpRoute,
      `${router}export const mcp = () => createMcpHttpRouter({ registry });
app.post("/mcp", handle); // here
app.post("/tasks", handle);
`,
    );
  });

  it("leaves a limiter alone, a handler before the router, and an app without one", () => {
    expectPlaces(
      ownMcpRoute,
      `${router}app.post("/mcp", handle);
app.use("/mcp", limiter);
app.use("/mcp", (req, res, next) => { next(); });
app.use(createMcpHttpRouter({ registry }));
app.use("/mcp", createPublicApiLimiter({ max: 600 }));
cache.get("/mcp");
app.use("/mcp", (req, res, next) => { next(); });
`,
    );
    expectPlaces(ownMcpRoute, 'app.post("/mcp", handle);\n');
  });

  it("finds a router of the app's on the same path", () => {
    expectPlaces(ownMcpRoute, {
      [API]: `${router}import { mcp, routes } from "./mcp";
app.use(createMcpHttpRouter({ registry }));
app.use("/mcp", mcp); // here: \`use("/mcp")\`
app.use("/mcp", routes()); // here
app.use("/mcp", limiter());
`,
      "apps/api/src/mcp.ts": `import express, { Router } from "express";
export const mcp = express.Router();
export function routes() {
  const router = Router();
  router.post("/", handle);
  return router;
}
`,
    });
  });

  it("says so when the code doesn't show the router's path", () => {
    expectPlaces(
      ownMcpRoute,
      `${router}app.use(createMcpHttpRouter({ registry, path: env.MCP_PATH }));
app.post("/mcp", handle); // here: if the router has this \`path\`
app.post("/tasks", handle);
`,
    );
  });

  it("compares paths that the code doesn't show by the names that they have", () => {
    expectPlaces(
      ownMcpRoute,
      `${router}app.use(createMcpHttpRouter({ registry, path: env.MCP_PATH }));
app.post(env.MCP_PATH, handle); // here: \`post(env.MCP_PATH)\`
app.post(env.TASKS_PATH, handle);
app.use(mcpLimiter, handler);
`,
    );
    expectPlaces(
      ownMcpRoute,
      `${router}app.use(createMcpHttpRouter({ registry }));
app.post(MCP_PATH, handle); // here: if the router has this \`path\`
app.use(mcpLimiter);
`,
    );
    // The router's options, or where it's mounted, can be out of sight too
    expectPlaces(
      ownMcpRoute,
      `${router}app.use(createMcpHttpRouter(options));
app.post("/mcp", handle); // here: if the router has this \`path\`
app.post("/tasks", handle);
`,
    );
    expectPlaces(
      ownMcpRoute,
      `${router}app.use(env.BASE, createMcpHttpRouter({ registry }));
app.post("/api/mcp", handle); // here: if the router has this \`path\`
`,
    );
    expectPlaces(ownMcpRoute, {
      [API]: `${router}app.use("/api", createMcpHttpRouter({ registry, path: env.AGENTS }));
app.post("/api/mcp", handle); // here: if the router has this \`path\`
`,
      "apps/api/src/legacy.ts": "app.post(env.MCP_PATH, handle); // here: if the router has this\n",
      "apps/api/src/older.ts":
        "app.post(env.oldMcpPath, handle); // here: if the router has this\n",
    });
  });

  it("takes a handler that stands before the router for no path", () => {
    for (const first of ["limiter", "cors()", "(req, res, next) => { next(); }"]) {
      const code = `${router}app.use(${first}, createMcpHttpRouter({ registry }));
app.post("/mcp", handle);
`;
      expect(ownMcpRoute.detect(noteApp(code)).map(({ detail }) => detail)).toEqual([
        '`post("/mcp")`',
      ]);
    }
  });

  it("says that the order decides when the two are in different files", () => {
    expectPlaces(ownMcpRoute, {
      [API]: `${router}app.use(createMcpHttpRouter({ registry }));\n`,
      "apps/api/src/legacy.ts": 'app.post("/mcp", handle); // here: that is in another file\n',
    });
  });
});

describe("mock-session", () => {
  /** What the findings say, for those that say something. */
  const doubts = (files: Files): string[] =>
    mockSession.detect(noteApp(files)).flatMap(({ detail }) => detail ?? []);
  const mock = 'import { createMockClient } from "@fitzzero/quickdraw-core/testing/mock";\n';

  it("finds a session that isn't known, where the mock gets it or may get it", () => {
    expectPlaces(mockSession, {
      "apps/web/src/page.test.tsx": `${mock}const unknown = { isKnown: false }; // here
const qd = createMockClient(contracts, { session: { isConnected: false, isKnown: false } }); // here
qd.$session({ isKnown: false }); // here
qd.$session(unknown);
qd.$session({ isKnown: true });
render(<qd.$Provider session={{ isKnown: false }}><Page /></qd.$Provider>); // here
`,
      "apps/web/src/page.stories.tsx": `export const Offline = {
  parameters: { quickdraw: { session: { isKnown: false } } }, // here: doesn't show whether a mock client gets
};
export const Named = { session: { userId: "ada", isKnown: false } }; // here: doesn't show whether
export const Spread = { session: { ...signedOut, isKnown: false } }; // here: doesn't show whether
export const Full = { session: { userId, serviceAccess, isConnected, isKnown: false } }; // here
`,
    });
  });

  it("says so when a mock's session gets it from somewhere else", () => {
    expectPlaces(mockSession, {
      "apps/web/src/page.test.tsx": `${mock}const isKnown = false;
createMockClient(contracts, { session: { isKnown } }); // here
export const show = (isKnown: boolean) => createMockClient(contracts, { session: { isKnown } }); // here: when it's \`false\`
export const useSession = (isKnown: boolean) => ({ userId, isKnown });
`,
    });
  });

  it("has no doubt where the code shows the mock", () => {
    for (const code of [
      "createMockClient(contracts, { session: { isKnown: false } });",
      "createMockClient(contracts).$session({ isKnown: false });",
      "render(<mock.$Provider session={{ isKnown: false }} />);",
      "const isKnown = false;\ncreateMockClient(contracts, { session: { isKnown } });",
      "const signedOut = () => ({ userId, isKnown: false });\ncreateMockClient(contracts, { session: signedOut() });",
    ]) {
      const files = { "apps/web/src/a.test.tsx": `${mock}createMockClient(contracts);\n${code}\n` };
      expect(mockSession.detect(noteApp(files))).toHaveLength(1);
      expect(doubts(files)).toEqual([]);
    }
  });

  it("leaves what is no session alone, and an app without a mock client", () => {
    expectPlaces(mockSession, {
      "apps/web/src/page.test.tsx": `${mock}createMockClient(contracts);
expect(hasEnded({ isKnown: false, status: "refused" })).toBe(true);
`,
    });
    expectPlaces(mockSession, {
      "apps/web/src/a.test.ts": "show({ session: { isKnown: false } });\n",
    });
  });
});

describe("web-size-budgets", () => {
  const config = (more = ""): string =>
    `{\n  // the shipped rules\n  "extends": ["./node_modules/@fitzzero/quickdraw-lint/oxlint.template.jsonc"],\n  ${more}\n}`;
  const imports = (count: number): string =>
    Array.from(
      { length: count },
      (_, at) => `import { a${String(at)} } from "./a${String(at)}";`,
    ).join("\n");
  const body = (count: number): string =>
    Array.from({ length: count }, (_, at) => `  step(${String(at)}); // why\n\n  // more`).join(
      "\n",
    );
  const long = (mark = "", before = ""): string =>
    `${before}export function useBoard() {${mark}\n${body(79)}\n}\n`;
  const FILE = "apps/web/src/board.ts";

  it("counts as oxlint does: no empty line, no comment, each module once", () => {
    const over = " // here: `useBoard` has 81 lines, over 80 (`max-lines-per-function`)";
    expectPlaces(webSizeBudgets, { ".oxlintrc.json": config(), [FILE]: long(over) });
    const fits = long().replace("  step(78);", "");
    expectPlaces(webSizeBudgets, { ".oxlintrc.json": config(), [FILE]: fits });
    expectPlaces(webSizeBudgets, {
      ".oxlintrc.json": config(),
      [FILE]: `${imports(10)}\nimport type { T } from "./a0";\nimport "./side";\nimport type { B } from "./b"; // here: imports 11 modules, over 10\n`,
      "apps/web/src/list.ts": `${imports(10)}\nimport { more } from "./a9";\nimport "./side";\n`,
      "apps/web/src/rows.ts": `const first = 1; // here: has 501 lines, over 500\n${"step();\n\n".repeat(500)}`,
    });
  });

  it("leaves out what oxlint does: a function called in place, and empty lines in a text", () => {
    expectPlaces(webSizeBudgets, {
      ".oxlintrc.json": config(),
      [FILE]: `export const board = (() => {\n${body(90)}\n})();\n`,
      "apps/web/src/text.ts": `export function text() {\n${body(70)}\n  return \`${"\n".repeat(40)}\`;\n}\n`,
    });
  });

  it("asks only about the plain modules of a web app, for which this is new", () => {
    expectPlaces(webSizeBudgets, {
      ".oxlintrc.json": config(),
      "apps/web/src/Board.tsx": long(),
      "apps/web/src/board.test.ts": long(),
      "apps/web/src/__tests__/helpers.ts": long(),
      "apps/api/src/board.ts": long(),
    });
    // Without quickdraw's config nothing of this is asked
    expectPlaces(webSizeBudgets, { ".oxlintrc.json": '{ "rules": {} }', [FILE]: long() });
  });

  it("hears what the app says about a rule: in its config, its baseline or the file", () => {
    for (const more of [
      '"rules": { "max-lines-per-function": "off" }',
      '"rules": { "eslint/max-lines-per-function": ["warn", { "max": 120 }] }',
      '"overrides": [{ "files": ["**/apps/web/**/*.ts"], "rules": { "max-lines-per-function": ["error", 100] } }]',
      '"ignorePatterns": ["apps/web/src/board.ts"]',
    ]) {
      expectPlaces(webSizeBudgets, { ".oxlintrc.json": config(more), [FILE]: long() });
    }
    const lower = '"rules": { "max-lines-per-function": ["error", { "max": 40 }] }';
    const mark = " // here: has 81 lines, over 40";
    expectPlaces(webSizeBudgets, { ".oxlintrc.json": config(lower), [FILE]: long(mark) });
    const kept = { [FILE]: { "eslint(max-lines-per-function)": { a1: 1 } } };
    expectPlaces(webSizeBudgets, {
      ".oxlintrc.json": config(),
      ".quickdraw-lint-baseline.json": JSON.stringify({ version: 2, files: kept }),
      [FILE]: long(),
    });
    for (const comment of [
      "// oxlint-disable-next-line max-lines-per-function -- one story\n",
      "/* eslint-disable eslint/max-lines-per-function */\n",
      "/* oxlint-disable -- all of it,\n   max-lines or not */\n",
    ]) {
      expectPlaces(webSizeBudgets, { ".oxlintrc.json": config(), [FILE]: long("", comment) });
    }
    for (const comment of [
      "// oxlint-disable-next-line max-lines\n",
      "// oxlint-disable-next-line max-lines-per-function\n\n",
      "/* oxlint-disable max-lines-per-function */\n/* oxlint-enable */\n",
      "// see oxlint-disable-next-line max-lines-per-function\n",
    ]) {
      const code = long(" // here", comment);
      expectPlaces(webSizeBudgets, { ".oxlintrc.json": config(), [FILE]: code });
    }
  });
});

describe("call-record-stages", () => {
  it("finds the records and shared data that are written out without the new field", () => {
    expectPlaces(
      callRecordStages,
      `import type { CallRecord, SharedData } from "@fitzzero/quickdraw-core/server";
import type * as core from "@fitzzero/quickdraw-core/server";
const a: CallRecord = { service: "s" }; // here: a \`CallRecord\` without \`stages\`
const b = { service: "s" } satisfies core.CallRecord; // here
const c = { service: "s" } as CallRecord; // here
const list: readonly CallRecord[] = [
  { service: "s" }, // here
  { service: "s", stages },
  { ...base }, // here: unless something spread into it has it
];
const make = (more: Partial<CallRecord>): CallRecord => ({ service: "s", ...more, stages });
const rows: Array<CallRecord> = [{ service: "s" }]; // here
const load = async (): Promise<CallRecord> => ({ service: "s" }); // here
const names: Map<string, CallRecord> = new Map();
const part: Partial<CallRecord> = { service: "s" };
function shared(): SharedData {
  return { value: 1 }; // here: a \`SharedData\` without \`bytes\`
}
const whole: CallRecord = { ...a, stages };
function onCall(record: CallRecord) { log({ service: record.service }); }
`,
    );
  });

  it("leaves an app's own type of that name alone", () => {
    expectPlaces(
      callRecordStages,
      'interface CallRecord { id: string }\nconst a: CallRecord = { id: "1" };\n',
    );
  });
});

describe("hook-returns-query", () => {
  it("finds a hook that returns a call, however it is written or named", () => {
    expectPlaces(hookReturnsQuery, {
      [API]: `import { createDispatcher } from "@fitzzero/quickdraw-core/server";
import { log } from "./log";
qd.createServer({ services, onCall: (record) => db.call.create({ data: record }) }); // here: \`onCall\` returns this call
createDispatcher({ services, onCollectionRead: log });
qd.createServer({
  services,
  onCall: function (record) {
    if (record.outcome === "ok") return;
    return db.call.create({ data: record }); // here
  },
  onCollectionReadStart: (read) => isOn && db.read.create({ data: read }), // here
});
`,
      "apps/api/src/log.ts": `import { db } from "./db";
export const log = (read) => save(read); // here: \`onCollectionRead\` returns this call
const save = (read) => db.read.create({ data: read });
`,
    });
  });

  it("says so when it can't see the hook, unless that comes from another package", () => {
    expectPlaces(
      hookReturnsQuery,
      `import { otelOnCall } from "@fitzzero/quickdraw-core/server/otel";
import * as meters from "@acme/shared";
const meter = meters.create();
export const start = (options: Options, record: Record) => [
  qd.createServer({ ...options, services }), // here: \`onCall\` may be there: look inside
  qd.createServer({ services, onCall: record }), // here: doesn't show what \`onCall\` returns
  qd.createServer({ services, onCall: otelOnCall({ meter }), onCollectionRead: meter.read }),
];
`,
    );
  });

  it("says so about a hook that is no function, and looks at the next one", () => {
    expectPlaces(
      hookReturnsQuery,
      `qd.createServer({ services, onCall: 5 }); // here: doesn't show what \`onCall\` returns
qd.createServer({ services, onCall: { write: save } }); // here: doesn't show what \`onCall\` returns
qd.createServer({ services, onCall: [save, log] }); // here: doesn't show
qd.createServer({ services, onCall: "save", onCollectionRead: (read) => db.read.create(read) }); // here
export const hooks = { services, onCall: 5, onCollectionRead: { save } };
`,
    );
  });

  it("looks at every hook that a condition can give, and at what a maker makes", () => {
    expectPlaces(
      hookReturnsQuery,
      `import { otelOnCall } from "@fitzzero/quickdraw-core/server/otel";
import { log } from "lib/log";
const write = (record) => {
  const written = db.call.create({ data: record }); // here: \`onCall\` returns this call
  return written;
};
const make = (level) => (record) => db.log.create({ data: { ...record, level } }); // here
const makeFirst = () => (record) => db.first.create({ data: record }); // here
const chosen = isOn ? write : undefined;
export const start = (given) => [
  qd.createServer({ services, onCall: isOn ? write : undefined }),
  qd.createServer({ services, onCall: chosen }),
  qd.createServer({ services, onCall: isOn && write }),
  qd.createServer({ services, onCall: isOff ? undefined : (record) => db.log.create(record) }), // here
  qd.createServer({ services, onCall: isOn ? makeFirst() : undefined }),
  qd.createServer({ services, onCall: make("info") }),
  qd.createServer({ services, onCall: isOn ? otelOnCall({ meter }) : null }),
  qd.createServer({ services, onCall: given ?? write }), // here: doesn't show what \`onCall\` returns
  qd.createServer({ services, onCall: log }), // here: doesn't show what \`onCall\` returns
];
`,
    );
  });

  it("finds a query wherever it comes out of what a hook returns", () => {
    expectPlaces(
      hookReturnsQuery,
      `let last;
qd.createServer({ services, onCall: (record) => cached ?? db.call.create({ data: record }) }); // here
qd.createServer({ services, onCall: (record) => isOff || db.call.create({ data: record }) }); // here
qd.createServer({ services, onCall: (record) => (count(record), db.call.create(record)) }); // here
qd.createServer({ services, onCall: (record) => (last = db.call.create(record)) }); // here
qd.createServer({ services, onCall: (record) => (last ??= db.call.create(record)) }); // here
qd.createServer({ services, onCall: (record) => db.$executeRaw\`insert \${record.id}\` }); // here
`,
    );
  });

  it("finds a query in a hook also when it can't see which server gets it", () => {
    const words = "if a server of quickdraw's gets this hook, look whether it's a Prisma query";
    expectPlaces(hookReturnsQuery, {
      [API]: `import { startServer } from "@acme/shared";
import { qd } from "./qd";
import { log } from "./log";
pick(qd)({ services, onCall: (record) => db.call.create({ data: record }) }); // here: ${words}
export const hooks = {
  onCollectionRead(read) { return db.read.create({ data: read }); }, // here: ${words}
  onCollectionReadStart: log,
};
options.onCall = (record) => db.call.create({ data: record }); // here: ${words}
options["onCall"] = (record) => db.call.create({ data: record }); // here: ${words}
startServer({ services, onCall: (record) => db.call.create({ data: record }) }); // here: ${words}
// Neither its name nor what it gets shows that this makes a server
startServer({ onCall: (record) => dial(record) });
hooks.onCall = (record) => { dial(record); };
`,
      "apps/api/src/log.ts": `export const log = (read) => db.read.create({ data: read }); // here: ${words}
`,
      "apps/api/src/qd.ts": `import { initQuickdraw } from "@fitzzero/quickdraw-core/server";
export const qd = initQuickdraw();
`,
      "apps/api/src/log.test.ts": "export const hooks = { onCall: (record) => seen(record) };\n",
      [WEB]: "export const props = { onCall: () => dial(user) };\n",
    });
    // Once, where a server gets it and the code shows that
    const code = `const log = (record) => db.call.create({ data: record });
qd.createServer({ services, onCall: log });
other({ services, onCall: log });
`;
    expect(hookReturnsQuery.detect(noteApp(code))).toHaveLength(1);
  });

  it("looks for such a hook only where the file has something of quickdraw's", () => {
    const hook = "export const hooks = { onCall: (call) => twilio.answer(call) };";
    const other = {
      "apps/api/src/db.ts": `import { trackPrisma } from "@fitzzero/quickdraw-core/server";
export const db = trackPrisma(make());
`,
      "apps/api/src/env.ts": "export const env = {};\n",
    };
    for (const head of [
      'import { twilio } from "@acme/shared";',
      'import { env } from "./env";',
      'import env, { twilio } from "./nowhere";',
      "// quickdraw calls its own hook onCall too",
    ]) {
      expectPlaces(hookReturnsQuery, { ...other, [API]: `${head}\n${hook}\n` });
    }
    for (const head of [
      'import type { CallRecord } from "@fitzzero/quickdraw-core/server";',
      'import { db } from "./db";',
      'import { db as own } from "./db";',
    ]) {
      expectPlaces(hookReturnsQuery, { ...other, [API]: `${head}\n${hook} // here\n` });
    }
    // Through the app's own files too
    const barrels = {
      "apps/api/src/core.ts": 'export * from "@fitzzero/quickdraw-core/server";\n',
      "apps/api/src/all.ts": 'export * from "./core";\n',
      "apps/api/src/types.ts":
        'export type { CallRecord } from "@fitzzero/quickdraw-core/server";\n',
    };
    for (const head of [
      'import type { CallRecord } from "./core";',
      'import type { CallRecord } from "./all";',
      'import type { CallRecord } from "./types";',
      'import * as core from "./core";',
      'import * as core from "./all";',
      'import * as types from "./types";',
      'import * as own from "./db";',
      'export * from "@fitzzero/quickdraw-core/server";',
    ]) {
      const files = { ...other, ...barrels, [API]: `${head}\n${hook} // here\n` };
      expectPlaces(hookReturnsQuery, files);
    }
    expectPlaces(hookReturnsQuery, {
      ...other,
      ...barrels,
      [API]: `import * as env from "./env";\n${hook}\n`,
    });
    // The services beside it say as much
    expectPlaces(
      hookReturnsQuery,
      "export const options = { services, onCall: (record) => db.call.create(record) }; // here\n",
    );
  });

  it("leaves a hook alone that returns nothing, is async or only logs", () => {
    expectPlaces(
      hookReturnsQuery,
      `import { createServer } from "node:http";
const records: unknown[] = [];
qd.createServer({ services, onCall: (record) => { void db.call.create({ data: record }); } });
qd.createServer({ services, onCall: async (record) => await db.call.create({ data: record }) });
qd.createServer({ services, onCall: async (record) => db.call.create({ data: record }) });
const count = (record) => { records.push(record); };
qd.createServer({ services, onCall: (record) => count(record) });
qd.createServer({ services, onCall: (record) => record.ms > limitOf(record) });
qd.createServer({ services, onCall: (record) => record.ms });
qd.createServer({ services, onCall: (record) => ({ saved: db.call.create(record) }) });
qd.createServer({ services, onCall: (record) => (db.call.create(record), undefined) });
qd.createServer({ services, onCall: () => \`called\` });
qd.createServer({ services, onCall: (record) => console.log(record) });
qd.createServer({ services, onCall: (record) => records.push(record) });
qd.createServer({ services, onCall: (record) => { rows.map((row) => { return db.a.create(row); }); } });
qd.createServer({ services, onFlush: (flush) => db.flush.create({ data: flush }) });
createServer({ onCall: (record) => db.call.create({ data: record }) });
`,
    );
  });
});

describe("live-result-fields", () => {
  it("finds the results, stores and snapshots that are written out without a new field", () => {
    expectPlaces(liveResultFields, {
      "apps/web/test/results.ts": `import type { CollectionSnapshot, EntityStore, UseEntityResult } from "@fitzzero/quickdraw-core/client";
import type * as core from "@fitzzero/quickdraw-core/client/core";
export const row: UseEntityResult<Task> = { data, isLoading: false, error: null, isRemoved: false }; // here: a \`UseEntityResult\` without \`refresh\`
export const whole: UseEntityResult<Task> = { ...row, refresh: () => Promise.resolve() };
export const again: UseEntityResult<Task> = { ...whole, data: undefined };
export const store = { subscribe, receive } as Partial<EntityStore>;
export const fake = { subscribe, receive } as EntityStore; // here: an \`EntityStore\` without \`refresh\`
export const chat = { items: [], isLoading: true } satisfies core.CollectionSnapshot<Item, Row>; // here: a \`CollectionSnapshot\` without \`pending\`, \`checking\` and \`refused\`
export const sent: CollectionSnapshot<Item, Row> = { items: [], pending: new Set(), checking: new Set() }; // here: a \`CollectionSnapshot\` without \`refused\`
export const settled: CollectionSnapshot<Item, Row> = { items: [], pending, checking, refused: [] };
vi.mocked(useTask).mockReturnValue({ data } satisfies UseEntityResult<Task>); // here
export const result = (more: Partial<UseEntityResult<Task>>): UseEntityResult<Task> => ({ ...row, ...more }); // here: without \`refresh\`, unless something spread into it has it
export const scope = (more: object): CollectionSnapshot<Item, Row> => ({ items: [], ...more }); // here: unless something spread into it has them
`,
    });
  });

  it("leaves what is made of quickdraw's own result alone, because that has the fields", () => {
    expectPlaces(liveResultFields, {
      [WEB]: `import type { CollectionSnapshot, EntityStore, UseEntityResult } from "@fitzzero/quickdraw-core/client";
export function useTask(id: string): UseEntityResult<Task> {
  const result = qd.task.useEntity(id);
  return { ...result, data: decorated(result.data) };
}
export function useChat(id: string): UseEntityResult<Chat> {
  const { data, ...rest } = qd.chat.useEntity(id);
  return { data: decorated(data), ...rest };
}
export function useTitle(id: string): UseEntityResult<Chat> {
  const { data, isLoading, error, isRemoved } = qd.chat.useEntity(id);
  return { data: decorated(data), isLoading, error, isRemoved }; // here
}
export const shown = (result: UseEntityResult<Task>): UseEntityResult<Task> => ({ ...result, data });
export const newest = (snapshot: CollectionSnapshot<Item, Row>): CollectionSnapshot<Item, Row> => ({
  ...snapshot,
  items: snapshot.items.slice(0, 1),
});
export const now: CollectionSnapshot<Item, Row> = { ...holding.current(), items: [] };
export const useBoard = (id: string): CollectionSnapshot<Item, Row> => ({ ...qd.task.useCollection("board", id), items: [] });
export const counted: EntityStore = { ...live.entities, subscribe: counting };
`,
    });
  });

  it("leaves the snapshot that goes over the wire alone, and an app's own types", () => {
    expectPlaces(liveResultFields, {
      [API]: `import type { CollectionSnapshot } from "@fitzzero/quickdraw-core";
import type * as core from "@fitzzero/quickdraw-core";
export const reply: CollectionSnapshot<Task> = { ok: true, rev, items: [], hasMore: false };
export const again = { ok: true, rev, items: [], hasMore: false } satisfies core.CollectionSnapshot<Task>;
`,
      [WEB]: `import type { UseEntityResult } from "./own";
interface EntityStore { size: number }
export const store: EntityStore = { size: 1 };
export const row: UseEntityResult = { data };
`,
      "apps/web/src/own.ts": "export interface UseEntityResult { data: unknown }\n",
    });
  });
});

describe("page-live-data", () => {
  it("finds the statuses and live data that are written out without a new field", () => {
    expectPlaces(pageLiveData, {
      "apps/web/test/status.ts": `import { liveDataOf, useQuickdraw, type LiveData, type QuickdrawStatus, type StreamStore } from "@fitzzero/quickdraw-core/client";
export const away: QuickdrawStatus = { connection, status: "connecting", userId: null }; // here: a \`QuickdrawStatus\` without \`live\`
export const back: QuickdrawStatus = { connection, live: liveDataOf(connection, queryClient), status: "connected" };
export const signedIn: QuickdrawStatus = { ...back, userId: "ada" };
export const own = (): QuickdrawStatus => ({ ...useQuickdraw(), userId: "ada" });
export const data = { entities, collections, streams, events, presence } as LiveData; // here: a \`LiveData\` without \`connection\`
export const spied: LiveData = { ...liveDataOf(connection, queryClient), events };
export const feeds = { hold, state, listen } as StreamStore; // here: a \`StreamStore\` without \`refresh\`
`,
    });
  });
});

describe("return-to-page", () => {
  it("finds each sign-in that names a page, and none that names an origin alone", () => {
    expectPlaces(returnToPage, {
      "apps/web/src/login.ts": `import { signInUrl as linkTo } from "@fitzzero/quickdraw-core/client";
const home = "https://app.example.com";
const here = location.href;
export const links = (apiUrl: string, options: object, page: string) => [
  linkTo("google"),
  linkTo("google", { apiUrl }),
  linkTo("google", { returnTo: location.origin }),
  linkTo("google", { returnTo: new URL(page).origin }),
  linkTo("google", { returnTo: home }),
  linkTo("google", { returnTo: undefined }),
  linkTo("google", { returnTo: location.href }), // here
  linkTo("google", { returnTo: here }), // here
  linkTo("google", { returnTo: \`\${location.origin}/chats\` }), // here
  linkTo("google", { returnTo: "https://app.example.com/" }), // here
  linkTo("google", { apiUrl, returnTo: page }), // here
];
`,
      "apps/web/src/own.ts": `import { signInUrl } from "./links";
export const link = signInUrl("google", { returnTo: location.href });
`,
      "apps/web/src/byHand.ts": `export const links = (api: string, page: string) => [
  \`\${api}/auth/google/start?returnTo=\${location.origin}\`,
  \`\${api}/auth/google/start?returnTo=\${encodeURIComponent(location.origin)}&x=1\`,
  "/auth/google/start?returnTo=https%3A%2F%2Fapp.example.com",
  \`/login?returnTo=\${page}\`,
  \`\${api}/auth/google/start?returnTo=\${encodeURIComponent(location.href)}\`, // here
  \`\${api}/auth/google/start?returnTo=\${location.origin}/chats\`, // here
  "/auth/google/start?returnTo=https://app.example.com/chats", // here
];
`,
    });
  });

  it("says so when the options are built where the code doesn't show them", () => {
    expectPlaces(returnToPage, {
      "apps/web/src/login.ts": `import { signInUrl } from "@fitzzero/quickdraw-core/client";
import { options } from "@acme/shared";
export const link = signInUrl("google", options); // here: \`returnTo\` may be there
`,
    });
  });
});

describe("query-holding-set-data", () => {
  it("finds the held queries that are written out without it", () => {
    expectPlaces(queryHoldingSetData, {
      "apps/web/test/held.ts": `import { holdQuery, type QueryHolding } from "@fitzzero/quickdraw-core/client/core";
export const count: QueryHolding<number> = { current, refresh, release }; // here: a \`QueryHolding\` without \`setData\`
export const whole: QueryHolding<number> = { current, refresh, release, setData: () => undefined };
export const quiet: QueryHolding<number> = { ...holdQuery(live, target, listener), release };
`,
      "apps/web/test/own.ts": `import type { QueryHolding } from "./types";
export const count: QueryHolding = { current, refresh, release };
`,
    });
  });
});

describe("admin-services-fields", () => {
  it("finds the lists of services that are written out without them", () => {
    expectPlaces(adminServicesFields, {
      "apps/web/test/services.ts": `import { useAdminServices, type AdminServicesSnapshot, type UseAdminServicesResult } from "@fitzzero/quickdraw-core/client";
export const none: AdminServicesSnapshot = { services: [], isLoading: false }; // here: an \`AdminServicesSnapshot\` without \`error\`
export const whole: AdminServicesSnapshot = { services: [], isLoading: false, error: null };
export const later: AdminServicesSnapshot = { ...held.current(), isLoading: true };
export const listed: UseAdminServicesResult = { services: [], isLoading: false }; // here: a \`UseAdminServicesResult\` without \`error\` and \`refresh\`
export const failed: UseAdminServicesResult = { services: [], isLoading: false, error }; // here: a \`UseAdminServicesResult\` without \`refresh\`
export const loading = (): UseAdminServicesResult => ({ ...useAdminServices(qd), isLoading: true });
`,
      "apps/web/test/own.ts": `import type { AdminServicesSnapshot } from "./types";
export const none: AdminServicesSnapshot = { services: [], isLoading: false };
`,
    });
  });
});

describe("the mock's sign-in redirects by path", () => {
  it("finds what reads one as a whole address, and what a test expects there", () => {
    expectPlaces(mockSignInPath, {
      "apps/api/test/auth.test.ts": `const started = await get(\`\${url}/auth/mock/start\`);
const picker = new URL(started.headers.get("location") ?? ""); // here: \`new URL\` of a redirect
const header = started.headers.get("Location");
const again = new URL(header); // here
const right = new URL(header, url);
await fetch(chosen.headers.get("location"), { redirect: "manual" }); // here: \`fetch\` of a redirect
await fetch(new URL(chosen.headers.get("location"), url));
await fetch(right);
expect(header).toMatch(/^http:\\/\\/localhost:\\d+\\/auth\\/mock\\/provider\\/authorize\\?/u); // here: expects the API's address
expect(header).toMatch(/^\\/auth\\/mock\\/provider\\/authorize\\?/u);
expect(picker.origin + picker.pathname).toBe(\`\${url}/auth/mock/provider/authorize\`); // here
expect(await goesTo(picker)).toContain("http://localhost:4000/auth/mock/callback?code="); // here
`,
    });
  });

  it("leaves the redirect_uri, a real provider and the page's own address alone", () => {
    expectPlaces(mockSignInPath, {
      "apps/api/test/auth.test.ts": `const picker = new URL(locationOf(await get(\`\${url}/auth/mock/start\`)), url);
expect(picker.searchParams.get("redirect_uri")).toBe(\`\${url}/auth/mock/callback\`);
await fetch(\`\${url}/auth/mock/provider/authorize?email=ada\`);
`,
      "apps/api/test/google.test.ts": `const started = await get(\`\${url}/auth/google/start\`);
const consent = new URL(started.headers.get("location"));
`,
      [WEB]: `const here = new URL(window.location.href);
const back = new URL(location.href);
export const demo = \`\${api}/auth/mock/start?returnTo=\${here.origin}\`;
`,
    });
  });
});
