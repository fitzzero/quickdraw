// What each upgrade note that ships finds, and what it leaves alone: the edges that
// the fixture app (test/notes.test.ts) doesn't have. The code marks the places with
// `// here` (noteApp.ts).

import { describe, expect, it } from "vitest";
import { NOTES } from "../src/upgrade/notes";
import { adminEditable } from "../src/upgrade/notes/admin-editable";
import { callRecordStages } from "../src/upgrade/notes/call-record-stages";
import { channelRequires } from "../src/upgrade/notes/channel-requires";
import { codespacesOrigin } from "../src/upgrade/notes/codespaces-origin";
import { connectionRecovery } from "../src/upgrade/notes/connection-recovery";
import { devSignInEnv } from "../src/upgrade/notes/dev-sign-in-env";
import { hookReturnsQuery } from "../src/upgrade/notes/hook-returns-query";
import { kitShareAll } from "../src/upgrade/notes/kit-share-all";
import { loaderReadsPrimary } from "../src/upgrade/notes/loader-reads-primary";
import { mcpOrigins } from "../src/upgrade/notes/mcp-origins";
import { mockSession } from "../src/upgrade/notes/mock-session";
import { ownMcpRoute } from "../src/upgrade/notes/own-mcp-route";
import { redisKeyPrefix } from "../src/upgrade/notes/redis-key-prefix";
import { resolverReads } from "../src/upgrade/notes/resolver-reads";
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
import { shared } from "@acme/access";
export const policy = (options: Options) => resolver(options); // here: look inside
export const spread = resolver({ levelsFor, ...shared }); // here: built outside of the call
export const either = resolver(isStrict ? { levelsFor } : { levelsFor, reads: "none" });
let later = { levelsFor };
export const changing = resolver(later); // here: look inside
// Written out beside the spread, so it's there whatever that holds
export const sure = resolver({ ...shared, reads: "none" });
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

describe("codespaces-origin", () => {
  it("finds the option in the call, and says so when it can't see where it goes", () => {
    expectPlaces(codespacesOrigin, {
      [API]: `import { validateRedirectOrigin } from "@fitzzero/quickdraw-core/server/auth";
import { options } from "./options";
validateRedirectOrigin(origin, { allowCodespaces: isDev }); // here: has no effect any more
validateRedirectOrigin(origin, options);
validateRedirectOrigin(origin, { allowCodespaces: false });
`,
      "apps/api/src/options.ts": `export const options = { allowCodespaces: true }; // here: has no effect any more
export const others = { allowCodespaces: true }; // here: doesn't show
`,
    });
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

  it("names the adapter when the code doesn't show which call makes the server", () => {
    const HIDDEN = "the code doesn't show its server: look at its `auth.loadServiceAccess`";
    // An alias of the app's own, which nothing here follows
    expectPlaces(
      loaderReadsPrimary,
      `import { qd } from "@server/quickdraw";
import { createAdapter } from "@socket.io/redis-adapter"; // here: ${HIDDEN}
qd.createServer({ services, socket: { adapter: createAdapter(pub, sub) }, auth: { loadServiceAccess } });
`,
    );
    expectPlaces(
      loaderReadsPrimary,
      `import { setupRedisAdapter } from "@fitzzero/quickdraw-core/server";
const makeServer = qd.createServer;
const server = makeServer({ services, auth: { loadServiceAccess } });
await setupRedisAdapter(server.io); // here: ${HIDDEN}
const { createAdapter } = await import("@socket.io/cluster-adapter"); // here: ${HIDDEN}
`,
    );
    // Neither a test, nor an adapter of another library
    expectPlaces(loaderReadsPrimary, {
      [API]: `import { qd } from "@server/quickdraw";
import { instrument } from "@socket.io/admin-ui";
import { PrismaPg } from "@prisma/adapter-pg";
qd.createServer({ services, auth: { loadServiceAccess } });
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
    [API]: `import { admin, crud, custom, inherit, sharing } from "@fitzzero/quickdraw-core/server";
import { outside } from "@acme/methods";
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
  });

  it("leaves a method alone that checks its row, says that it doesn't, or takes no `id`", () => {
    for (const access of [
      '{ entry: "Read" }',
      '{ entry: "Read", id: "id" }',
      '{ entry: "Read", id: (input) => input.chatId }',
      '{ scope: "Read", of: messageContract, id: "id" }',
      '{ service: "Admin", entry: "Admin" }',
      '{ service: "Admin" }',
      '"authenticated"',
    ]) {
      expectPlaces(rowlessMethods, service(`post: { access: ${access}, handler },`));
    }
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

  it("follows a kit's method that the service takes by itself, unless something replaces it", () => {
    const own = '{ access: { entry: "Read" }, handler }';
    const kit = (mark: string): string => `const kit = crud.handlers(messageContract, {
  access: { get: custom(isMember), list: custom(isMember) },${mark}
});
const { get, get: taken } = kit;
const all = { ...kit, get: ${own} };`;
    const before = kit(
      " // here: `get` of `messageService` takes an `id`, and its access is `custom(...)`",
    );
    for (const methods of [
      "get: kit.get,",
      'get: { ...kit.get, share: "caller" },',
      "get,",
      "get: taken,",
      `get: ${own}, ...kit,`,
    ]) {
      expectPlaces(rowlessMethods, service(methods, { before }));
    }
    for (const methods of [
      `...kit, get: ${own},`,
      `...kit, ...{ get: ${own} },`,
      "...all,",
      'get: { ...kit.get, access: { entry: "Read" } },',
      "get: { ...kit.get, rowless: true },",
      // The kit checks these itself
      "list: kit.list,",
    ]) {
      expectPlaces(rowlessMethods, service(methods, { before: kit("") }));
    }
    // Only the method that it takes counts
    const sharing = `const kit = sharing.handlers(messageContract, {
  access: { share: { entry: "Admin" }, unshare: custom(isMember) },
});`;
    expectPlaces(rowlessMethods, service("share: kit.share,", { before: sharing }));
  });

  it("follows a function of the app's that makes a method", () => {
    const form = '{ scope: "Read", of: chatContract, id: "chatId" }';
    const found =
      "// here: `post` of `messageService` takes an `id`, and its access checks a row of";
    for (const [before, method] of [
      [`const make = () => ({ access: ${form}, handler }); ${found}`, "post: make(),"],
      [
        "const method = <T>(definition: T): T => definition;",
        `post: method({ access: ${form}, handler }), ${found}`,
      ],
    ] as const) {
      expectPlaces(rowlessMethods, service(method, { before }));
    }
  });

  it("says so when the code doesn't show a method, its access or its `rowless`", () => {
    const before = `function either(isOpen: boolean) {
  if (isOpen) return { access: { entry: "Read" }, handler };
  return outside;
}`;
    for (const method of [
      "post: outside.post,",
      "post: outside(handler),",
      "post: either(isOpen),",
      "post: { ...outside, handler },",
      "post: { access: { ...outside }, handler },",
      'post: { access: { entry: "Read", ...outside }, handler },',
      "...crud.handlers(messageContract, { access: outside }),",
      "...crud.handlers(messageContract, outside),",
    ]) {
      const mark = "// here: takes an `id`, and its access stands where the code doesn't show it";
      expectPlaces(rowlessMethods, service(`${method} ${mark}`, { before }));
    }
    for (const method of [
      "post: { ...outside, access: custom(isMember), handler },",
      "...crud.handlers(messageContract, { access: { get: custom(isMember) }, rowless: outside }),",
    ]) {
      const mark = "// here: no row, unless a `rowless` that the code doesn't show allows it";
      expectPlaces(rowlessMethods, service(`${method} ${mark}`));
    }
  });

  it("has no doubt about a method that takes no `id`, or that the contract doesn't have", () => {
    expectPlaces(rowlessMethods, service("list: outside.list,"));
    const contract = (
      half: string,
    ): string => `import { admin, sharing } from "@fitzzero/quickdraw-core";
export const messageContract = defineContract("messageService", { methods: { ...${half} } });`;
    const handlers = (kit: string): string => `...${kit}.handlers(messageContract, outside),`;
    for (const [kit, half] of [
      ["crud", "crud.contract({ entity: base, list: {} }), ...sharing.contract(outside)"],
      ["sharing", 'sharing.contract({ mode: "members" })'],
      ["admin", 'admin.contract({ entity: base, expose: ["adminList"] })'],
    ] as const) {
      expectPlaces(rowlessMethods, service(handlers(kit), { contract: contract(half) }));
    }
    for (const [kit, half, name] of [
      ["crud", "crud.contract(outside)", "get"],
      ["sharing", 'sharing.contract({ mode: "acl", methods: ["share"] })', "share"],
      ["admin", 'admin.contract({ entity: base, expose: ["adminGet"] })', "adminGet"],
    ] as const) {
      const files = service(`${handlers(kit)} // here: \`${name}\` of`, {
        contract: contract(half),
      });
      expectPlaces(rowlessMethods, files);
    }
    // All that the kit can have, and a contract that isn't shown
    const all = { contract: contract('sharing.contract({ mode: "acl" })') };
    expectPlaces(rowlessMethods, service(`${handlers("sharing")} // here: takes an \`id\``, all));
    expectPlaces(
      rowlessMethods,
      `import { crud } from "@fitzzero/quickdraw-core/server";
import { outside } from "@acme/methods";
qd.defineService(outside, { access, methods: { ...crud.handlers(outside, options) } }); // here: \`get\` of \`outside\` may take
`,
    );
  });

  it("reads the input's keys as the schema is written", () => {
    const form = '{ scope: "Read", of: chatContract, id: "chatId" }';
    const contract = (input: string): string =>
      `const id = { id: z.string() };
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
    ];
    for (const input of takesNone) {
      expectPlaces(
        rowlessMethods,
        service(`post: { access: ${form}, handler },`, { contract: contract(input) }),
      );
    }
    const unclear = ["inputOf(base)", "z.object({ ...rest })", "base.omit(keys)"];
    for (const input of unclear) {
      expectPlaces(
        rowlessMethods,
        service(`post: { access: ${form}, handler }, // here: may take an \`id\``, {
          contract: contract(input),
        }),
      );
    }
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
import { extra, methodsOf } from "@acme/methods";
import { posting } from "./posting";
qd.defineService(messageContract, {
  access,
  methods: {
    ...posting("Read"),
    ...extra, // here: doesn't show which methods of \`messageService\` are here
    ...methodsOf("post"), // here
  },
});
export const define = (definition: Definition) => qd.defineService(messageContract, definition); // here
`,
    });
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
    // The tests may have the sign-in, and development still has no `NODE_ENV`
    expectPlaces(devSignInEnv, {
      [API]: found,
      ".env.test": "NODE_ENV=test\nENABLE_DEV_CREDENTIALS=true\n",
    });
  });

  it("does not count a script that isn't for development, or a comment", () => {
    expectPlaces(devSignInEnv, {
      [API]: found,
      "package.json": '{ "name": "app", "scripts": { "start": "NODE_ENV=production node ." } }',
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
    // Its own hook hands the session on
    expectPlaces(sessionEndedScreen, {
      [WEB]: `import { useSession } from "./useSession";
export function Gate() {
  const { isKnown, status } = useSession();
  return isKnown ? <p /> : <p>{status}</p>;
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
    const sure = selfListPolicy.detect(noteApp(lists("access,")));
    expect(sure.map(({ detail }) => detail)).toEqual([
      "`mine` of `chatService`",
      "`starred` of `chatService`",
    ]);
  });

  /** A service with `definition`, over a contract with `declared` as its lists. */
  const over = (definition: string, declared = "mine: {}", mark = ""): Files => ({
    [SHARED]: `import { defineContract } from "@fitzzero/quickdraw-core";
export const chatContract = defineContract("chatService", { methods: {}, collections: { ${declared} } });
`,
    [API]: `import { owner } from "@fitzzero/quickdraw-core/server";
import { outside } from "@acme/lists";
import { chatContract } from "@project/shared";
qd.defineService(chatContract, { methods, ${definition} });${mark}
`,
  });

  it("says so when the code doesn't show the lists, or one of them", () => {
    const unseen = "doesn't show which lists of `chatService` are here";
    const unclear = "`mine` of `chatService`: the code doesn't show whether it has";
    for (const [collections, words] of [
      ["outside", unseen],
      ["{ ...outside }", unseen],
      ["{ mine: outside }", unclear],
      ["{ mine: { ...outside } }", unclear],
      ["{ mine: { scopeAccess: outside } }", "`mine` of `chatService`"],
    ] as const) {
      const files = over(`access, collections: ${collections}`, "mine: {}", ` // here: ${words}`);
      expectPlaces(selfListPolicy, files);
    }
    const some = "access, collections: { ...outside, mine: { anchor: team } }";
    expectPlaces(selfListPolicy, over(some, "mine: {}, ...more", ` // here: ${unseen}`));
  });

  it("has no doubt about what the code shows to be right", () => {
    // A list has either an anchor or the user's own rows
    expectPlaces(
      selfListPolicy,
      over("access, collections: { mine: { ...outside, anchor: team } }"),
    );
    // No other list of the contract can be out of sight
    expectPlaces(
      selfListPolicy,
      over("access, collections: { ...outside, mine: { anchor: team } }"),
    );
    expectPlaces(selfListPolicy, over("access, collections: outside", ""));
    const byOwner = 'access: owner("userId"), collections: outside';
    expectPlaces(selfListPolicy, over(byOwner, 'mine: { scope: "userId" }'));
    // A list that has neither doesn't start, before the upgrade too
    expectPlaces(selfListPolicy, over("access, collections: { mine: {} }"));
    // Without a policy there's nothing to follow
    expectPlaces(selfListPolicy, over("collections: outside"));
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
`,
      "apps/api/src/socket.ts": `const connectionStateRecovery = {};
export const socket = { cors, connectionStateRecovery }; // here
export const other = { connectionStateRecovery: {} }; // here: doesn't show which server
`,
    });
  });

  it("takes it out where the code shows the server, and `socket` with it when that is empty then", () => {
    const code = `import { Server } from "socket.io";
qd.createServer({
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
  });

  it("says so when a channel, or all of them, are built somewhere else", () => {
    expectPlaces(channelRequires, {
      [SHARED]: `import { defineContract } from "@fitzzero/quickdraw-core";
import { typing } from "@acme/channels";
export const chatContract = defineContract("chatService", {
  methods: {},
  channels: { typing }, // here: is built somewhere else
});
export const make = (channels: Channels) =>
  defineContract("other", { methods: {}, channels }); // here: doesn't show which channels of \`other\`
`,
    });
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

  it("leaves a limiter alone, a handler before the router, and an app without one", () => {
    expectPlaces(
      ownMcpRoute,
      `${router}app.post("/mcp", handle);
app.use("/mcp", limiter);
app.use("/mcp", (req, res, next) => { next(); });
app.use(createMcpHttpRouter({ registry }));
app.use("/mcp", createPublicApiLimiter({ max: 600 }));
app.use("/mcp", (req, res, next) => { next(); });
`,
    );
    expectPlaces(ownMcpRoute, 'app.post("/mcp", handle);\n');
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
`,
    });
  });

  it("has no doubt where the code shows the mock", () => {
    for (const code of [
      "createMockClient(contracts, { session: { isKnown: false } });",
      "createMockClient(contracts).$session({ isKnown: false });",
      "render(<mock.$Provider session={{ isKnown: false }} />);",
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
import * as meters from "@acme/meters";
const meter = meters.create();
export const start = (options: Options, record: Record) => [
  qd.createServer({ ...options, services }), // here: \`onCall\` may be there: look inside
  qd.createServer({ services, onCall: record }), // here: doesn't show what \`onCall\` returns
  qd.createServer({ services, onCall: otelOnCall({ meter }), onCollectionRead: meter.read }),
];
`,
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
qd.createServer({ services, onCall: (record) => console.log(record) });
qd.createServer({ services, onCall: (record) => records.push(record) });
qd.createServer({ services, onCall: (record) => { rows.map((row) => { return db.a.create(row); }); } });
qd.createServer({ services, onFlush: (flush) => db.flush.create({ data: flush }) });
createServer({ onCall: (record) => db.call.create({ data: record }) });
`,
    );
  });
});
