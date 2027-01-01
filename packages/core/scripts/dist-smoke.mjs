// Smoke test for the built package. Run it after `bun run build`:
//
//   node packages/core/scripts/dist-smoke.mjs
//
// It imports every export in package.json through the package's own name, so
// Node resolves each one through the export map exactly as a consumer would,
// and then checks the output shape:
//
// - each export provides its known symbols, and the root export's declarations
//   provide every public type;
// - the root export and `./prisma` share the one declaration of the tracked
//   client's mark (`Tracked`'s unique symbol), so a client typed by one is
//   the other's too;
// - the root export is browser-safe: its whole import graph is the package's
//   own files, with no Node built-in and no dependency; so is `./utils`, the
//   isomorphic entry React server components import;
// - the root's file for a page (the "browser" condition) has the root's names,
//   and neither it, `./page` nor a client loads a schema of a kit;
// - `./client` opens with the "use client" directive and no other export does
//   (`./utils` in particular), and re-exports `./utils`;
// - `./client/core`, the client without React for scripts, CLIs and workers:
//   its code and its declarations import neither React nor TanStack Query,
//   through every chunk they reach, it exports none of `./client`'s layers
//   that need them, `./client` re-exports it (the same functions), and it
//   runs: scripts/client-core-smoke.mjs, in a process whose module hooks
//   refuse React and TanStack Query (scripts/refuse-react.mjs), calls a
//   built server through it over a v5 socket and over HTTP, holds a stream's
//   seed, a query and a room, sends on a channel, hears an event and sends a
//   mutation through its live store (`liveStoreOf`), and ends once its
//   connection is closed;
// - every source module is emitted into exactly one output file (entries share
//   chunks; with `splitting` off each entry would carry its own copy);
// - no dependency is bundled (every source path is the package's own);
// - the Redis helper's dynamic imports of its optional peers resolve from the
//   built output (both are devDependencies, so they are installed here);
// - the built JSON parser (`./parser`) writes what the stock socket.io-parser
//   encoder writes, reports the size, and refuses a binary argument;
// - the built method runtime (`./server`) defines a service from a contract,
//   runs a call through the dispatcher and its in-process caller, and answers
//   invalid input with VALIDATION;
// - the built read/write kit's halves find each other: `crud.contract` from
//   the root marks the methods it made, and `crud.handlers` from `./server`
//   implements them, so both entries share one copy of the kit's registry;
//   the search kit's halves (`search.contract`, `search.handlers`) likewise,
//   and the sharing kit's (`sharing.contract`, `sharing.handlers`), which
//   also read the policies' columns through accessors `./server` shares, and
//   the admin kit's (`admin.contract`, `admin.handlers`), whose metadata
//   comes from the entity's JSON Schema;
// - so do the push kit's (`push.contract`, `push.service`): its routes serve
//   the service worker to a page at another address, and take a browser's new
//   address from whoever is signed in with a session of `./server/auth`, and
//   `push.deliver` sends there; no entry loads `web-push` with itself;
// - the built server factory, booted by the built test app (`./testing`),
//   serves a call over a v5 socket, over HTTP and through the 4.x shim;
// - the built client (`./client`) calls through its connection over a v5
//   socket, and the built server caller (`./utils`) over HTTP;
// - the built server, through the built test app, answers a stream subscribe
//   with its seed and then pushes, delivers a channel message to its
//   handler, joins an app room through a method (with its `qd:presence`
//   list) and sends that room a typed event; its presence sees the socket;
// - the built MCP bridge (`./server/mcp`) lists a contract's method as a
//   tool and serves a call through its stdio server, and `./server` carries
//   none of the bridge's code;
// - the built OpenTelemetry bridge (`./server/otel`) records a completion
//   record's metrics and span, runs a built dispatcher's call inside its span
//   (`tracing`), ships in that entry only, and no other entry imports
//   `@opentelemetry/api` (`./server/app` does once traces are on);
// - the built app (`./server/app`) is the only entry that imports Express, loads
//   the packages for traces and the MCP bridge only once they are wanted, and
//   serves an app that `defineApp` made: its own route, its sign-in and a call;
//   `./testing`'s `testServer` runs the same app, and neither its code nor its
//   declarations name Express; both refuse one that leaves its sign-in to
//   quickdraw over a database without the tables for it;
// - the built tracked-writes adapter (`./prisma`) imports nothing from Prisma,
//   refuses a value that is not a Prisma client, and shares one storage
//   lookup with `./server`;
// - the built line to PostgreSQL (`./prisma/postgres`) is the only entry that
//   loads `pg` and `@prisma/adapter-pg` with itself (`./testing/prisma` loads
//   them, and `pglite-prisma-adapter`, only once a database opens), opens
//   nothing before it is used, and tracks with `./prisma`'s own code;
// - the built client test helpers (`./testing/client`) carry no "use client"
//   (while `dist/client/index.js` still opens with it), load Testing Library
//   only lazily, import no jsdom and no server code, and the built mock
//   client answers from its stubs with no DOM;
// - the built mock client's own entry (`./testing/mock`, for browser bundles
//   such as Storybook) names Testing Library nowhere, not even lazily, and
//   imports no jsdom, no Node built-in and no server code; the mock it makes
//   is `./testing/client`'s, and the real `useQuickdraw()` of `./client`
//   rendered inside its `$Provider` reads its session (the two entries share
//   one context);
// - the built browser tests (`./testing/browser`) are the only entry whose code
//   or declarations import Playwright, name modules of the package that are
//   there, run the app that `defineApp` made, without a browser, and run a
//   command through the built keeper (`runWatched`);
// - the built auth routes kit (`./server/auth`) imports neither express nor
//   express-rate-limit statically, signs in through the mock provider (start,
//   consent, callback), answers `me`, authenticates a socket by the session
//   cookie through the built `socketAuth`, and after logout refuses both;
// - the built `quickdraw-docs` bin (package.json `bin`) is executable, writes
//   the pages of a contracts module it loads, and passes its own `--check`;
// - the built `quickdraw-stats` bin is executable, and adds up the lines the
//   built server logged with `callStats`, from a log file.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = join(packageDir, "dist");
const pkg = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));

/** The symbols each export must provide, and whether the export is client code. */
const expectations = {
  ".": {
    symbols: [
      "QUICKDRAW_VERSION",
      "ACCESS_LEVELS",
      "isAccessLevel",
      "consoleLogger",
      "validate",
      "isStandardSchema",
      "hasJsonSchema",
      "todoSchema",
      "TODO_SCHEMA_VENDOR",
      "query",
      "mutation",
      "nullable",
      "listOf",
      "via",
      "DEFAULT_COLLECTION_LIMIT",
      "DEFAULT_COLLECTION_MAX_LIMIT",
      "defineContract",
      "entityRoom",
      "collectionRoom",
      "topicRoom",
      "userRoom",
      "CLIENT_EVENTS",
      "SERVER_EVENTS",
      "ERROR_CODES",
      "QuickdrawError",
      "httpStatus",
      "isErrorCode",
      "toWire",
      "fromWire",
      "PROTOCOL_VERSION",
      "PROTOCOL_MISMATCH",
      "isQdHandshake",
      "isProtocolMismatch",
      "isAuthenticationRefused",
      "isAuthenticationUnavailable",
      "isCallEnvelope",
      "isCancel",
      "crud",
      "CRUD_METHODS",
      "CRUD_MAX_IDS",
      "LIST_DEFAULT_LIMIT",
      "LIST_MAX_LIMIT",
      "search",
      "SEARCH_DEFAULT_LIMIT",
      "SEARCH_DEFAULT_MIN_LENGTH",
      "SEARCH_MAX_LIMIT",
      "SEARCH_MAX_QUERY_LENGTH",
      "sharing",
      "SHARING_METHODS",
      "SHARE_LEVELS",
      "admin",
      "ADMIN_METHODS",
      "ADMIN_FIELD_TYPES",
      "ADMIN_NEVER_WRITABLE",
      "ADMIN_DEFAULT_PAGE_SIZE",
      "ADMIN_MAX_PAGE_SIZE",
      "ADMIN_MAX_PAGE",
      "streamRoom",
      "RESERVED_ROOM_PREFIXES",
      "GLOBAL_STREAM",
      "STREAM_MAX_SEED",
      "CHANNEL_DEFAULT_RATE",
      "isScopedStream",
      "push",
      "PUSH_METHODS",
      "PUSH_ADMIN_METHODS",
      "PUSH_SERVICE_HOSTS",
      "isPushServiceUrl",
    ],
    client: false,
  },
  "./server": {
    symbols: [
      "initQuickdraw",
      "createDispatcher",
      "custom",
      "owner",
      "jsonAcl",
      "members",
      "inherit",
      "anyOf",
      "resolver",
      "createBasicAccessEngine",
      "meetsLevel",
      "serviceGrant",
      "toCallReply",
      "DEFAULT_LIMITS",
      "createServer",
      "createHttpRouter",
      "createRateLimiter",
      "storageOf",
      "ANY_FIELD",
      "crud",
      "nextOrdinal",
      "ORDINAL_STEP",
      "requireRow",
      "search",
      "sharing",
      "admin",
      "ADMIN_HIDDEN_FIELDS",
      "displayNameOf",
      "labelOf",
      "MAX_APP_ROOMS",
      "PRESENCE_MAX_LAST_SEEN",
      "STREAM_MAX_SCOPES",
      "MAX_STREAMS_PER_SOCKET",
      "CHANNEL_ABUSE_WINDOW_MS",
      "CHANNEL_ABUSE_MULTIPLIER",
      "DevWarningError",
      "formatDevWarning",
      "N_PLUS_ONE_STATEMENTS",
      "STALL_RESOLUTION_MS",
      "DEFAULT_STALL_THRESHOLD_MS",
      "DEFAULT_STALL_INTERVAL_MS",
      "MIN_STALL_INTERVAL_MS",
      "push",
      "pushWorkerScript",
      "createWebPushTransport",
      "vapidProblems",
      "PushRefusedError",
      "PUSH_TTL_SECONDS",
      "PUSH_TIMEOUT_MS",
      "PUSH_BODY_MAX_CHARS",
      "MAX_SUBSCRIPTIONS_PER_USER",
    ],
    client: false,
  },
  "./server/app": {
    symbols: [
      "defineApp",
      "startMcp",
      "createServerLogger",
      "validateRequest",
      "rawBodyOf",
      "allowedOriginsFromEnv",
      "apiUrl",
      "defaultServiceAccess",
      "isDevelopmentEnv",
      "jwtSecretFromEnv",
      "safeImageUrl",
    ],
    client: false,
  },
  "./server/auth": {
    symbols: [
      "createJWT",
      "createAuthRoutes",
      "socketAuth",
      "bearerAuth",
      "createMemorySessionStore",
      "google",
      "discord",
      "github",
      "githubProvider",
      "fetchGitHubEmails",
      "mock",
      "guest",
      "issueSession",
      "liveSession",
      "requireSession",
      "sessionOf",
      "optionalSession",
      "optionalSessionOf",
      "createRequireAuth",
      "extractBearerOrCookieToken",
      "upsertOAuthUser",
      "withFreeName",
      "prismaSessions",
      "deleteExpiredSessions",
      "createGrantsLoader",
      "listDemoUsers",
      "prismaDevCredentials",
      "safeImageUrl",
    ],
    client: false,
  },
  "./server/express": { symbols: ["createJsonRateLimiter", "createCallLimiter"], client: false },
  "./server/mcp": {
    symbols: [
      "describeTools",
      "createMcpRegistry",
      "toToolResult",
      "createMcpStdioServer",
      "MCP_PROTOCOL_VERSION",
      "bootstrapMcpServer",
      "createMcpHttpRouter",
    ],
    client: false,
  },
  "./server/otel": {
    symbols: ["otelOnCall", "otelOnCollectionRead", "otelOnFlush", "otelTracing", "UNKNOWN_METHOD"],
    client: false,
  },
  "./client": {
    symbols: [
      "createQuickdrawClient",
      "QuickdrawProvider",
      "useQuickdraw",
      "createQuickdrawConnection",
      "call",
      "callData",
      "isNotModified",
      "shouldRetry",
      "reloadOncePerSession",
      "newId",
      "DEFAULT_BACKOFF_MS",
      "createInvalidationCoordinator",
      "DEFAULT_INVALIDATION_WINDOW_MS",
      "RECONNECT_JITTER_MS",
      "overlaysOf",
      "sessionOf",
      "placeholderFromSession",
      "DEFAULT_SUBSCRIPTION_LANE",
      "liveDataOf",
      "emptyCollection",
      "applyCollectionSnapshot",
      "applyCollectionPage",
      "applyCollectionDeltas",
      "applyCollectionFrames",
      "applyCollectionItems",
      "applyCollectionKept",
      "SEARCH_DEBOUNCE_MS",
      "useAdminServices",
      "adminOf",
      "getAuthToken",
      "signInUrl",
      "signOut",
      "signOutEverywhere",
      "createServerCaller",
      "methodKey",
      "entityKey",
      "collectionKey",
      "formatCurrency",
      "parseJWTPayload",
      "usePresence",
      "STREAM_DEFAULT_MAX",
      "STREAM_MAX_ITEMS",
      "PENDING_STREAM",
      "feedKey",
      "pushOf",
      "usePush",
    ],
    client: true,
  },
  "./client/core": {
    symbols: [
      "createQuickdrawConnection",
      "call",
      "callData",
      "callMethod",
      "whyOf",
      "isNotModified",
      "isUnknownOutcome",
      "shouldRetry",
      "reloadOncePerSession",
      "newId",
      "DEFAULT_BACKOFF_MS",
      "DEFAULT_SUBSCRIPTION_LANE",
      "getAuthToken",
      "setAuthToken",
      "clearAuthToken",
      "authProviders",
      "signInUrl",
      "signOut",
      "signOutEverywhere",
      "waysToSignIn",
      "whoIsHere",
      "PushError",
      "pushSupport",
      "registerServiceWorker",
      "isPushOn",
      "switchPushOn",
      "switchPushOff",
      "pushOf",
      "whyOfPush",
      "createPeerLink",
      "onPeerRequest",
      "DEFAULT_ICE_SERVERS",
      "defineHost",
      "hostOf",
      "onHostChange",
      "liveStoreOf",
      "holdCollection",
      "holdEntity",
      "holdEntities",
      "holdQuery",
      "holdSearch",
      "holdAdminServices",
      "adminScreenOf",
      "holdStream",
      "holdJoin",
      "holdPresence",
      "channelOf",
      "onEvent",
      "mutationOf",
      "editsOf",
      "createServerCaller",
      "methodKey",
      "entityKey",
      "collectionKey",
      "formatCurrency",
      "parseJWTPayload",
    ],
    client: false,
  },
  "./utils": {
    symbols: [
      "formatCurrency",
      "buildBreadcrumbs",
      "parseJWTPayload",
      "createServerCaller",
      "methodKey",
      "methodKeyPrefix",
      "serviceKeyPrefix",
      "entityKey",
      "collectionKey",
      "KEY_ROOT",
      "safeImageUrl",
    ],
    client: false,
  },
  "./page": {
    symbols: ["defineContract", "query", "mutation", "crud", "push", "notHere", "refuse"],
    client: false,
  },
  "./bundler": { symbols: ["forPages", "pushWorkerScript"], client: false },
  "./parser": { symbols: ["createJsonParser"], client: false },
  "./prisma": {
    symbols: ["trackPrisma", "storageOf", "findNestedWrites", "isUnknownOutcome", "isTaken"],
    client: false,
  },
  "./prisma/postgres": { symbols: ["openDatabase"], client: false },
  "./testing": {
    symbols: [
      "createTestApp",
      "testServer",
      "emitWithAck",
      "waitForEvent",
      "createRecordingSink",
      "describeAccessMatrix",
      "snapshotAccessMatrix",
      "accessSnapshotFileOf",
      "ACCESS_SNAPSHOT_ENV",
      "expectBudget",
      "budgetFileOf",
      "BUDGET_GROWTH_ENV",
      "BUDGET_BYTES_TOLERANCE",
      "DevWarningError",
    ],
    client: false,
  },
  "./testing/prisma": {
    symbols: [
      "createPrismaTestGlobalSetup",
      "openPgliteFromTemplate",
      "resetDatabase",
      "testDatabase",
      "withSavepoints",
    ],
    client: false,
  },
  "./testing/client": {
    symbols: ["renderWithQuickdraw", "createMockClient", "installJsdomShims"],
    client: false,
  },
  "./testing/mock": { symbols: ["createMockClient"], client: false },
  "./testing/browser": {
    symbols: [
      "browserTests",
      "browserTest",
      "test",
      "expect",
      "BrowserServer",
      "webUrl",
      "runWatched",
    ],
    client: false,
  },
};

/** The type-only names the root export's declarations must provide. */
const rootTypes = [
  "AccessLevel",
  "ACE",
  "ACL",
  "Logger",
  "StandardTypedV1",
  "StandardSchemaV1",
  "StandardJSONSchemaV1",
  "StandardSchemaWithJSON",
  "InferInput",
  "InferOutput",
  "ValidationIssue",
  "ValidationResult",
  "MethodKind",
  "EntityProjection",
  "NullableProjection",
  "ProjectionList",
  "ProjectionRef",
  "MethodOutput",
  "Watch",
  "QueryDef",
  "MutationDef",
  "MethodDef",
  "ViaScope",
  "SortDirection",
  "OrderBy",
  "Viewer",
  "ViewPredicate",
  "CollectionWhere",
  "CollectionDef",
  "RowSchema",
  "StreamDef",
  "ChannelDef",
  "EventDef",
  "StreamAccess",
  "ChannelRequires",
  "PayloadSelector",
  "ContractDefinition",
  "Contract",
  "AnyContract",
  "IndexRow",
  "ReservedMethodName",
  "ContractMap",
  "ServiceNameOf",
  "EntityOf",
  "ProjectionName",
  "ProjectionOf",
  "MethodName",
  "MethodOf",
  "KindOf",
  "InputOf",
  "ParsedInputOf",
  "OutputOf",
  "CollectionName",
  "CollectionOf",
  "ItemOf",
  "ScopeOf",
  "IndexFieldOf",
  "IndexRowOf",
  "ViewName",
  "StreamItemOf",
  "ChannelPayloadOf",
  "EventPayloadOf",
  "StreamName",
  "ChannelName",
  "EventName",
  "IsScopedStream",
  "ChannelInputOf",
  "ClientEventName",
  "ServerEventName",
  // contract/kits: the read/write kit's contract half
  "CrudMethodName",
  "CrudTag",
  "CrudToggle",
  "CrudListOptions",
  "CrudInputOptions",
  "CrudReorderOptions",
  "CrudContractOptions",
  "CrudMethods",
  "CrudGet",
  "CrudGetMany",
  "CrudList",
  "CrudCreate",
  "CrudUpdate",
  "CrudDelete",
  "CrudReorder",
  "CrudBulkUpdate",
  "CrudBulkDelete",
  "ListInput",
  "ScalarFieldOf",
  "NumberFieldOf",
  "IdInput",
  "IdsInput",
  "BulkResult",
  "ReorderInput",
  "WithId",
  "BulkPatch",
  "FilterValue",
  "ListSort",
  "ListQuery",
  "ListPage",
  // contract/kits: the search kit's contract half
  "SearchContractOptions",
  "SearchDef",
  "SearchMethods",
  "SearchTag",
  "TextFieldOf",
  "SearchInput",
  "SearchPage",
  "SearchQuery",
  // contract/kits: the sharing kit's contract half
  "SharingMode",
  "AclMethodName",
  "MembersMethodName",
  "SharingMethodName",
  "SharingByNameMethod",
  "SharingTag",
  "SharingContractOptions",
  "SharingMethods",
  "SharingDefOf",
  "SharingShare",
  "SharingShareByName",
  "SharingUnshare",
  "SharingSetLevel",
  "SharingListShares",
  "SharingInvite",
  "SharingInviteByName",
  "SharingRemove",
  "SharingLeave",
  "SharingSetRole",
  "SharingListMembers",
  "ShareLevel",
  "ShareInput",
  "UnshareInput",
  "UserLookupInput",
  "ShareByNameInput",
  "ShareByNameQuery",
  "InviteInput",
  "InviteQuery",
  "InviteByNameInput",
  "InviteByNameQuery",
  "MemberInput",
  "LeaveInput",
  "SetRoleInput",
  "ListMembersInput",
  "ListMembersQuery",
  "Member",
  "MembersPage",
  // contract/kits: the admin kit's contract half
  "AdminMethodName",
  "AdminTag",
  "AdminMethodsOf",
  "AdminContractOptions",
  "AdminMethods",
  "AdminListDef",
  "AdminGetDef",
  "AdminCreateDef",
  "AdminUpdateDef",
  "AdminDeleteDef",
  "AdminMetaDef",
  "AdminSubscribersDef",
  "AdminReemitDef",
  "AdminFieldType",
  "AdminFieldConfig",
  "AdminServiceMeta",
  "AdminListInput",
  "AdminListQuery",
  "AdminPage",
  "AdminNeverWritable",
  "AdminData",
  "AdminCreateInput",
  "AdminUpdateInput",
  "AdminCreateQuery",
  "AdminUpdateQuery",
  "AdminMetaInput",
  "SubscriberLevel",
  "AdminSubscribers",
  "KitSchema",
  // contract/kits: the push kit's contract half
  "PushMethodName",
  "PushAdminMethodName",
  "PushAdminOptions",
  "PushContractOptions",
  "PushMethods",
  "PushDefOf",
  "PushSubscribe",
  "PushUnsubscribe",
  "PushSendTest",
  "PushDone",
  "PushSubscriptionInput",
  "UnsubscribePushInput",
  "TestPushResult",
  "PushSubscriptionRow",
  // prisma/tracked.ts: the tracked client's type, for shared packages without Prisma
  "Tracked",
  "TrackedTransaction",
  // protocol/errors.ts
  "ErrorCode",
  "WireError",
  "WireIssue",
  "ValidationErrorData",
  "RateLimitedErrorData",
  // protocol/version.ts
  "QdHandshake",
  "HandshakeAuth",
  "ProtocolMismatch",
  "AuthenticationRefused",
  "AuthenticationUnavailable",
  "HelloLimits",
  "HelloFrame",
  // protocol/envelope.ts
  "Revision",
  "Version",
  "CallId",
  "Ok",
  "Failure",
  "CallEnvelope",
  "CallSuccess",
  "CallNotModified",
  "CallReply",
  "CancelFrame",
  "EntitySubscribe",
  "EntityRow",
  "EntityNotModified",
  "EntityResult",
  "EntitySubscribeReply",
  "EntityUnsubscribe",
  "EntityUpdate",
  "EntityPatch",
  "EntityRemove",
  "EntityFrame",
  "CollectionScopeRef",
  "CollectionSubscribe",
  "WireIndexRow",
  "CollectionSnapshot",
  "CollectionResumed",
  "CollectionSubscribeReply",
  "CollectionItemsRequest",
  "CollectionItemsReply",
  "CollectionDelta",
  "CollectionFrame",
  "WatchFrame",
  "ChangedFrame",
  "StreamSubscribe",
  "StreamSubscribeReply",
  "StreamFrame",
  "ChannelFrame",
  "EventFrame",
  "PresenceFrame",
  "RevokeReason",
  "RevokedFrame",
  "RotateFrame",
  "AccessFrame",
  "ClientToServerEvents",
  "ServerToClientEvents",
];

const USE_CLIENT = /^(["'])use client\1;?/;

const exportPaths = Object.keys(pkg.exports).filter((path) => path !== "./package.json");
assert.deepEqual(
  [...exportPaths].sort(),
  Object.keys(expectations).sort(),
  "every export in package.json needs an entry in this script's expectations",
);

for (const exportPath of exportPaths) {
  const target = pkg.exports[exportPath];
  const { symbols, client } = expectations[exportPath];

  for (const file of [target.types, target.import]) {
    assert.ok(existsSync(join(packageDir, file)), `${exportPath}: ${file} is missing`);
  }

  const specifier = exportPath === "." ? pkg.name : `${pkg.name}${exportPath.slice(1)}`;
  const module = await import(specifier);
  for (const symbol of symbols) {
    assert.notEqual(module[symbol], undefined, `${specifier} does not export ${symbol}`);
  }

  const code = readFileSync(join(packageDir, target.import), "utf8");
  assert.equal(
    USE_CLIENT.test(code),
    client,
    `${target.import} ${client ? "must" : "must not"} begin with "use client"`,
  );

  const exported = symbols.length === 1 ? symbols[0] : `${symbols.length} symbols`;
  console.log(
    `ok ${specifier} exports ${exported}${client ? ' and begins with "use client"' : ""}`,
  );
}

// The names in the root declarations' `export { ... }` lists, without `type`
// and taking the exported name of `local as exported`.
const rootDeclarations = readFileSync(join(packageDir, pkg.exports["."].types), "utf8");
const declaredNames = new Set(
  [...rootDeclarations.matchAll(/^export \{([^}]*)\}/gm)].flatMap(([, list]) =>
    list
      .split(",")
      .map((entry) =>
        entry
          .trim()
          .replace(/^type\s+/, "")
          .split(/\s+as\s+/)
          .at(-1),
      )
      .filter(Boolean),
  ),
);
const missingTypes = rootTypes.filter((name) => !declaredNames.has(name));
assert.deepEqual(missingTypes, [], `${pkg.exports["."].types} does not export these types`);
console.log(`ok ${pkg.name} declares ${rootTypes.length} public types`);

// `Tracked<C>` marks a client with a unique symbol: a second declaration of
// it (each entry's declarations carrying their own) would make the root
// export's `Tracked` and `./prisma`'s two types that refuse each other.
const markDeclarations = readdirSync(distDir, { recursive: true })
  .map(String)
  .filter((file) => file.endsWith(".d.ts"))
  .filter((file) =>
    readFileSync(join(distDir, file), "utf8").includes("declare const TRACKED: unique symbol"),
  );
assert.equal(
  markDeclarations.length,
  1,
  `the tracked client's mark is declared in ${markDeclarations.length} files (${markDeclarations.join(", ")}); the root export and ./prisma must share one`,
);
console.log(`ok the root export and ./prisma share one Tracked, from ${markDeclarations[0]}`);

// Browser code imports the root export, so its import graph may hold only the
// package's own files: no Node built-in, no dependency, no server module.
const IMPORT_SPECIFIER = /\bfrom\s*["']([^"']+)["']|\bimport\s*\(?\s*["']([^"']+)["']/g;

/**
 * The files an export's import graph holds, static and dynamic imports alike,
 * and what it imports from outside the package: of its code, or with `types`
 * of its declarations, whose imports name the code's files (`./chunk.js`
 * declared in `./chunk.d.ts`). `condition` is the one of package.json that
 * picks the file.
 */
function importGraph(exportPath, { types = false, condition = "import" } = {}) {
  const files = new Set();
  const target = pkg.exports[exportPath];
  const pending = [join(packageDir, types ? target.types : target[condition])];
  const externals = [];
  while (pending.length > 0) {
    const file = pending.pop();
    if (files.has(file)) {
      continue;
    }
    files.add(file);
    const text = readFileSync(file, "utf8");
    // An example in a declaration's comment imports files of an app
    const code = types ? text.replaceAll(/\/\*\*[\s\S]*?\*\//g, "") : text;
    for (const match of code.matchAll(IMPORT_SPECIFIER)) {
      const imported = match[1] ?? match[2];
      if (imported.startsWith("./") || imported.startsWith("../")) {
        const next = resolve(dirname(file), imported);
        pending.push(types ? next.replace(/\.js$/, ".d.ts") : next);
      } else {
        externals.push(`${relative(packageDir, file)} imports ${imported}`);
      }
    }
  }
  return { files, externals };
}

const rootGraph = importGraph(".");
assert.deepEqual(
  rootGraph.externals,
  [],
  "the root export must not import packages or Node built-ins",
);
console.log(
  `ok ${pkg.name} imports only its own ${rootGraph.files.size} files, so it runs in a browser`,
);

// A bundler gives a page another file for the root export: the same names, and
// nothing from outside of the package either. A page that has no contract of
// its own, and a client, load no schema of a kit (`$schema` stands in each).
const pageGraph = importGraph(".", { condition: "browser" });
assert.deepEqual(pageGraph.externals, [], "the root's file for a page must not import packages");
const { browser } = pkg.exports["."];
assert.deepEqual(
  Object.keys(await import(pathToFileURL(join(packageDir, browser)).href)).sort(),
  Object.keys(await import(pkg.name)).sort(),
  `${browser} must have the names of the root export`,
);
const sources = (graph) => [...graph.files].map((file) => readFileSync(file, "utf8")).join("\n");
assert.ok(sources(rootGraph).includes("$schema"), "the kits' schemas no longer have a $schema");
for (const [name, graph] of [
  [browser, pageGraph],
  ["./page", importGraph("./page")],
  ["./client", importGraph("./client")],
  ["./client/core", importGraph("./client/core")],
]) {
  assert.ok(!sources(graph).includes("$schema"), `${name} must not load the kits' schemas`);
}
console.log(`ok ${browser} has the root's names, and neither it nor a client loads a kit's schema`);

// React server components import ./utils, so it may not pull in React,
// Socket.IO or Node built-ins either; ./client re-exports all of it.
const utilsGraph = importGraph("./utils");
assert.deepEqual(utilsGraph.externals, [], "./utils must not import packages or Node built-ins");
const utilsEntry = await import(`${pkg.name}/utils`);
const clientEntry = await import(`${pkg.name}/client`);
for (const [name, value] of Object.entries(utilsEntry)) {
  assert.equal(clientEntry[name], value, `./client must re-export ${name} from ./utils`);
}
console.log(
  `ok ${pkg.name}/utils imports only its own ${utilsGraph.files.size} files, and ./client re-exports it`,
);

// Node scripts, CLIs and workers import ./client/core where neither React nor
// TanStack Query is installed: it carries no "use client" (checked above),
// and neither its code nor its declarations import them, through any chunk.
// The layers of ./client that need a QueryClient stay out of it, and ./client
// re-exports it, the same functions, so a connection made with either entry
// is one the other's code knows.
const REACT_OR_TANSTACK = /^(react|react-dom)(\/|$)|^@tanstack\//;
for (const types of [false, true]) {
  const graph = importGraph("./client/core", { types });
  const forbidden = graph.externals.filter((line) =>
    REACT_OR_TANSTACK.test(line.split(" imports ")[1]),
  );
  assert.deepEqual(
    forbidden,
    [],
    `./client/core's ${types ? "declarations" : "code"} must not import React or TanStack Query`,
  );
  console.log(
    `ok ${pkg.name}/client/core's ${types ? "declarations" : "code"} (${graph.files.size} files) import neither React nor TanStack Query`,
  );
}
const coreEntry = await import(`${pkg.name}/client/core`);
for (const [name, value] of Object.entries(coreEntry)) {
  assert.equal(clientEntry[name], value, `./client must re-export ${name} from ./client/core`);
}
for (const name of [
  "createQuickdrawClient",
  "QuickdrawProvider",
  "usePush",
  "createInvalidationCoordinator",
  "overlaysOf",
  "sessionOf",
  "placeholderFromSession",
  "liveDataOf",
]) {
  assert.equal(coreEntry[name], undefined, `./client/core must not export ${name}`);
}
console.log(`ok ./client re-exports ${pkg.name}/client/core, which leaves out the React layers`);

const sourceMaps = readdirSync(distDir, { recursive: true })
  .map(String)
  .filter((file) => file.endsWith(".js.map"));
assert.ok(sourceMaps.length > 0, "dist has no source maps; the build must emit them");

const emittedIn = new Map();
for (const mapFile of sourceMaps) {
  const { sources } = JSON.parse(readFileSync(join(distDir, mapFile), "utf8"));
  for (const source of sources) {
    const sourcePath = relative(packageDir, resolve(distDir, dirname(mapFile), source));
    emittedIn.set(sourcePath, [...(emittedIn.get(sourcePath) ?? []), mapFile.slice(0, -4)]);
  }
}

const bundled = [...emittedIn.keys()].filter((source) => !source.startsWith("src/"));
assert.deepEqual(bundled, [], "dependencies were bundled into dist instead of staying external");

const duplicated = [...emittedIn].filter(([, outputs]) => outputs.length > 1);
assert.deepEqual(duplicated, [], "source modules were emitted more than once; is splitting off?");
console.log(`ok ${emittedIn.size} source modules, each emitted once, no bundled dependencies`);

const { isRedisAdapterAvailable } = await import(`${pkg.name}/server`);
assert.equal(await isRedisAdapterAvailable(), true, "the Redis helper could not import its peers");
console.log("ok the Redis helper imports redis and @socket.io/redis-adapter");

// The JSON parser is built on a method that socket.io-parser's declarations
// mark private, so check the built output against the installed stock encoder.
const { createJsonParser } = await import(`${pkg.name}/parser`);
const stockParser = await import("socket.io-parser");
const reported = [];
const jsonParser = createJsonParser({ onEncoded: (_packet, bytes) => reported.push(bytes) });
const sample = {
  type: stockParser.PacketType.ACK,
  nsp: "/admin",
  id: 7,
  data: [{ ok: true, d: { text: "héllo 🎉", list: [1, null, { deep: true }] }, v: 3 }],
};
const written = new jsonParser.Encoder().encode(sample);
assert.deepEqual(written, new stockParser.Encoder().encode(sample), "the JSON encoder must match");
assert.deepEqual(reported, [Buffer.byteLength(written[0], "utf8")], "onEncoded reports bytes");
assert.throws(
  () => new jsonParser.Encoder().encode({ type: 2, nsp: "/", data: ["x", new Uint8Array(1)] }),
  TypeError,
);
assert.equal(jsonParser.Decoder, stockParser.Decoder, "the JSON parser decodes with the stock one");
console.log("ok the built JSON parser writes what the stock encoder writes and refuses binary");

// The method runtime across the built entries: a contract from the root, a
// service and a dispatcher from ./server, called in process and on the wire.
const core = await import(pkg.name);
const server = await import(`${pkg.name}/server`);
const text = {
  "~standard": {
    version: 1,
    vendor: "smoke",
    validate: (value) =>
      typeof value === "string" ? { value } : { issues: [{ message: "Expected a string" }] },
  },
};
const echo = core.defineContract("echoService", {
  methods: { say: core.query({ input: text, output: text }) },
});
const app = server.initQuickdraw();
const echoService = app.defineService(echo, {
  methods: { say: { access: "public", handler: ({ input }) => input.toUpperCase() } },
});
const records = [];
const quiet = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet };
const dispatcher = server.createDispatcher({
  services: [echoService],
  logger: quiet,
  onCall: (record) => records.push(record),
});
assert.equal(await dispatcher.caller(null).echoService.say("hi"), "HI");
const invalid = await dispatcher.call({
  service: "echoService",
  method: "say",
  input: 3,
  principal: null,
  transport: "socket",
});
assert.deepEqual(server.toCallReply(invalid), {
  ok: false,
  e: {
    code: "VALIDATION",
    message: "Invalid input for echoService.say",
    data: { issues: [{ path: [], message: "Expected a string" }] },
  },
});
assert.deepEqual(
  records.map((record) => [record.transport, record.outcome]),
  [
    ["internal", "ok"],
    ["socket", "VALIDATION"],
  ],
);
console.log("ok the built dispatcher runs a call in process and validates input on the wire");

// The read/write kit across the built entries: the methods `crud.contract`
// (root) made are found by `crud.handlers` (./server), and served through a
// database client with the model's delegate.
const anything = {
  "~standard": { version: 1, vendor: "smoke", validate: (value) => ({ value }) },
};
const notes = core.defineContract("noteService", {
  entity: anything,
  methods: { ...core.crud.contract({ entity: anything, get: true, list: {} }) },
});
const note = { id: "n1", title: "Note", body: "not projected" };
const kitDb = {
  note: { findUnique: async () => note, findMany: async () => [note], count: async () => 1 },
};
const noteService = app.defineService(notes, {
  model: "note",
  project: { entity: { keys: ["id", "title"] } },
  methods: { ...server.crud.handlers(notes, { access: { get: "public", list: "public" } }) },
});
const kitCaller = server
  .createDispatcher({ services: [noteService], db: kitDb, logger: quiet })
  .caller(null).noteService;
assert.deepEqual(await kitCaller.get({ id: "n1" }), { id: "n1", title: "Note" });
assert.deepEqual(await kitCaller.list(), {
  items: [{ id: "n1", title: "Note" }],
  nextCursor: null,
});
console.log("ok the built read/write kit's contract and server halves find each other");

// The search kit across the built entries: the method `search.contract`
// (root) made is found by `search.handlers` (./server), and reads its page
// through the database client.
const searchable = core.defineContract("findService", {
  entity: anything,
  methods: { ...core.search.contract({ entity: anything, fields: ["title"] }) },
});
const findService = app.defineService(searchable, {
  model: "note",
  project: { entity: { keys: ["id", "title"] } },
  methods: { ...server.search.handlers(searchable, { access: "public" }) },
});
const findCaller = server
  .createDispatcher({ services: [findService], db: kitDb, logger: quiet })
  .caller(null).findService;
assert.deepEqual(await findCaller.search({ q: "  note " }), {
  items: [{ id: "n1", title: "Note" }],
  nextCursor: null,
});
assert.deepEqual(await findCaller.search({ q: "n" }), { items: [], nextCursor: null });
console.log("ok the built search kit's contract and server halves find each other");

// The sharing kit across the built entries: the methods `sharing.contract`
// (root) made are found by `sharing.handlers` (./server), which reads the
// access list and membership table names from the service's policy through
// the policy builders' own accessors, so a service whose policy has none is
// refused when it is defined.
const shared = core.defineContract("sharedService", {
  entity: anything,
  methods: {
    ...core.sharing.contract({ mode: "acl", methods: ["share", "listShares"] }),
    ...core.sharing.contract({ mode: "members", methods: ["leave"] }),
  },
});
const sharingHandlers = server.sharing.handlers(shared);
assert.deepEqual(Object.keys(sharingHandlers), ["share", "listShares", "leave"]);
assert.deepEqual(
  Object.values(sharingHandlers).map((entry) => entry.access),
  [{ entry: "Admin" }, { entry: "Read" }, "authenticated"],
);
const sharedPolicy = server.anyOf(
  server.jsonAcl("acl", { owner: "ownerId" }),
  server.members({ model: "member", entry: "noteId", user: "userId", level: "role" }),
);
const sharedProject = { entity: { keys: ["id", "title"] } };
assert.equal(
  app.defineService(shared, {
    model: "note",
    access: sharedPolicy,
    project: sharedProject,
    methods: sharingHandlers,
  }).name,
  "sharedService",
);
assert.throws(
  () =>
    app.defineService(shared, {
      model: "note",
      access: server.owner("ownerId"),
      project: sharedProject,
      methods: server.sharing.handlers(shared),
    }),
  /need a jsonAcl\(field\) policy/,
);
assert.throws(
  () => server.sharing.handlers(echo),
  /echoService has no method sharing.contract made/,
);
console.log("ok the built sharing kit's contract and server halves find each other");

// The admin kit across the built entries: the methods `admin.contract` (root)
// made are found by `admin.handlers` (./server), each under a service-wide
// Admin grant, and `adminMeta` answers from the entity's JSON Schema, which
// the contract half requires.
const described = {
  "~standard": {
    version: 1,
    vendor: "smoke",
    validate: (value) => ({ value }),
    jsonSchema: {
      input: () => ({
        type: "object",
        properties: { id: { type: "string" }, title: { type: "string" } },
        required: ["id", "title"],
      }),
      output: () => ({
        type: "object",
        properties: { id: { type: "string" }, title: { type: "string" } },
        required: ["id", "title"],
      }),
    },
  },
};
const administered = core.defineContract("adminService", {
  entity: described,
  methods: { ...core.admin.contract({ entity: described, expose: ["adminGet", "adminMeta"] }) },
});
const adminHandlers = server.admin.handlers(administered);
assert.deepEqual(
  Object.values(adminHandlers).map((entry) => entry.access),
  [{ service: "Admin" }, { service: "Admin" }],
);
const adminService = app.defineService(administered, { model: "note", methods: adminHandlers });
const adminDispatcher = server.createDispatcher({
  services: [adminService],
  db: kitDb,
  logger: quiet,
});
const administrator = adminDispatcher.caller({
  userId: "smoke",
  serviceAccess: { adminService: "Admin" },
}).adminService;
assert.deepEqual(await administrator.adminGet({ id: "n1" }), { id: "n1", title: "Note" });
assert.deepEqual(
  (await administrator.adminMeta()).fields.map((field) => [field.name, field.type, field.editable]),
  [
    ["id", "string", false],
    ["title", "string", true],
  ],
);
await assert.rejects(
  adminDispatcher.caller({ userId: "smoke" }).adminService.adminGet({ id: "n1" }),
  { code: "FORBIDDEN" },
);
assert.throws(() => core.admin.contract({ entity: anything }), /cannot describe itself/);
console.log("ok the built admin kit's contract and server halves find each other");

// The built server factory and its transports, booted by the built test app:
// a v5 call over a real socket, an HTTP call, and a 4.x call through the shim.
const testing = await import(`${pkg.name}/testing`);
const { io: connectClient } = await import("socket.io-client");
const testApp = await testing.createTestApp({
  services: [echoService],
  logger: quiet,
  legacyWire: true,
});
try {
  const connection = await testApp.connect({ userId: "smoke" });
  assert.equal(connection.hello.protocol, core.PROTOCOL_VERSION);
  assert.equal(await connection.call.echoService.say("socket"), "SOCKET");
  const response = await fetch(`${testApp.url}/qd/echoService/say`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify("http"),
  });
  assert.deepEqual(await response.json(), { ok: true, d: "HTTP" });
  const legacy = connectClient(testApp.url, {
    forceNew: true,
    reconnection: false,
    transports: ["websocket"],
  });
  try {
    assert.deepEqual(await legacy.timeout(5000).emitWithAck("echoService:say", "legacy"), {
      success: true,
      data: "LEGACY",
    });
  } finally {
    legacy.disconnect();
  }

  // The built client: its React-free connection and call over a v5 socket,
  // and the server caller from ./utils over HTTP.
  const clientConnection = clientEntry.createQuickdrawConnection({
    url: testApp.url,
    auth: { principal: { userId: "smoke" } },
    transports: ["websocket"],
  });
  clientConnection.open();
  try {
    assert.deepEqual(
      await clientEntry.call(clientConnection, {
        service: "echoService",
        method: "say",
        input: "client",
      }),
      { ok: true, d: "CLIENT" },
    );
  } finally {
    clientConnection.close();
  }
  const httpCaller = utilsEntry.createServerCaller({ echo }, { url: testApp.url });
  assert.equal(await httpCaller.echo.say.call("caller"), "CALLER");
  assert.deepEqual(httpCaller.echo.say.key("caller"), ["qd", "echoService", "m", "say", "caller"]);
} finally {
  await testApp.close();
}
console.log(
  "ok the built server serves a call over a v5 socket, over HTTP and through the 4.x shim",
);
console.log(
  "ok the built client calls over its v5 connection, and the built server caller over HTTP",
);

// Presence, streams, channels and typed events across the built entries: a
// contract from the root, served by ./server through the built test app, and
// a v5 socket that subscribes to a stream (its seed, then a push), sends on a
// channel the handler receives, and joins an app room through a method, which
// answers with the room's presence and lets it hear a typed event.
const lineItem = {
  "~standard": {
    version: 1,
    vendor: "smoke",
    validate: (value) =>
      typeof value === "string" ? { value } : { issues: [{ message: "Expected a string" }] },
  },
};
const lounge = core.defineContract("loungeService", {
  methods: { enter: core.mutation({ input: text, output: anything }) },
  streams: { lines: { item: lineItem, scope: "room", seed: 2, access: "authenticated" } },
  channels: { wave: { payload: text } },
  events: { waved: { payload: text } },
});
const waves = [];
const loungeService = app.defineService(lounge, {
  methods: {
    enter: {
      access: "authenticated",
      handler: ({ input, ctx }) => ctx.rooms.join(input),
    },
  },
  channels: {
    wave: (payload, ctx) => {
      waves.push([ctx.principal.userId, payload]);
      ctx.rooms.emit("lobby", lounge, "waved", payload);
    },
  },
});
const realtimeApp = await testing.createTestApp({ services: [loungeService], logger: quiet });
try {
  const lines = realtimeApp.server.stream(lounge, "lines");
  lines.push("lobby", "one");
  lines.push("lobby", "two");
  lines.push("lobby", "three");
  assert.throws(() => lines.push("lobby", 4), { code: "INTERNAL" });
  const connection = await realtimeApp.connect({ userId: "smoke" });
  const { socket } = connection;
  const seen = [];
  for (const event of ["qd:stream", "qd:event", "qd:presence"]) {
    socket.on(event, (frame) => seen.push([event, frame]));
  }
  assert.deepEqual(
    await socket.timeout(5000).emitWithAck("qd:stream:sub", {
      s: "loungeService",
      stream: "lines",
      scope: "lobby",
    }),
    { ok: true, seed: ["two", "three"] },
  );
  assert.equal(await connection.call.loungeService.enter("lobby"), true);
  lines.push("lobby", "four");
  socket.emit("qd:ch", ["loungeService", "wave", "hello"]);
  await testing.emitWithAck(socket, "qd:unsub", { s: "none", ids: [] });
  assert.deepEqual(waves, [["smoke", "hello"]]);
  assert.deepEqual(seen, [
    ["qd:presence", { room: "lobby", users: ["smoke"] }],
    ["qd:stream", ["loungeService", "lines", "lobby", "four"]],
    ["qd:event", ["loungeService", "waved", "hello"]],
  ]);
  assert.equal(await realtimeApp.server.presence.isOnline("smoke"), true);
  assert.deepEqual(await realtimeApp.server.presence.users("lobby"), ["smoke"]);
} finally {
  await realtimeApp.close();
}
console.log(
  "ok the built server serves stream seeds and pushes, channel messages, typed events and presence",
);

// The built MCP bridge: its own entry, a contract's method as a tool, and a
// call through the stdio server over in-memory streams, through the built
// dispatcher with transport "mcp".
const mcp = await import(`${pkg.name}/server/mcp`);
assert.equal(server.createMcpRegistry, undefined, "./server must not export the MCP bridge");
for (const [source, outputs] of emittedIn) {
  if (source.startsWith("src/server/mcp/")) {
    assert.deepEqual(outputs, ["server/mcp/index.js"], `${source} must ship in ./server/mcp only`);
  }
}
const { z } = await import("zod");
const { PassThrough } = await import("node:stream");
const { createInterface } = await import("node:readline");
const greet = core.defineContract("greetService", {
  methods: {
    hello: core.query({
      input: z.object({ name: z.string() }),
      output: z.string(),
      describe: "Greets someone.",
    }),
  },
});
const greetService = app.defineService(greet, {
  methods: {
    hello: {
      access: "authenticated",
      handler: ({ input, ctx }) =>
        `hello ${input.name} from ${ctx.principal.userId} via ${ctx.transport}`,
    },
  },
});
const registry = mcp.createMcpRegistry({
  services: [greetService],
  dispatcher: server.createDispatcher({ services: [greetService], logger: quiet }),
  principal: () => ({ userId: "agent" }),
  logger: quiet,
});
assert.deepEqual(registry.tools, [
  {
    name: "greetService_hello",
    description: "Greets someone.",
    inputSchema: {
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
    },
    annotations: { readOnlyHint: true },
  },
]);
const stdin = new PassThrough();
const stdout = new PassThrough();
const stdio = mcp.createMcpStdioServer({
  registry,
  name: "smoke",
  version: "0.0.0",
  input: stdin,
  output: stdout,
  logger: quiet,
});
const replies = [];
const replied = new Promise((resolveReplies) => {
  createInterface({ input: stdout }).on("line", (line) => {
    replies.push(JSON.parse(line));
    if (replies.length === 2) {
      resolveReplies();
    }
  });
});
for (const message of [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
  {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "greetService_hello", arguments: { name: "smoke" } },
  },
]) {
  stdin.write(`${JSON.stringify(message)}\n`);
}
await replied;
stdin.end();
await stdio.closed;
assert.equal(replies[0].result.protocolVersion, mcp.MCP_PROTOCOL_VERSION);
assert.deepEqual(replies[1], {
  jsonrpc: "2.0",
  id: 2,
  result: { content: [{ type: "text", text: "hello smoke from agent via mcp" }] },
});
console.log("ok the built MCP bridge lists a contract's tools and serves a call over stdio");

// The built OpenTelemetry bridge: its own entry, the only one that imports
// @opentelemetry/api (an optional peer), and an `onCall` handler that records
// a completion record on the meter and tracer it is given.
const otel = await import(`${pkg.name}/server/otel`);
assert.equal(server.otelOnCall, undefined, "./server must not export the OpenTelemetry bridge");
for (const [source, outputs] of emittedIn) {
  if (source === "src/server/observability/otel.ts") {
    assert.deepEqual(outputs, ["server/otel.js"], `${source} must ship in ./server/otel only`);
  }
}
// ./server/app loads them once traces are on, which has a check of its own below.
const withoutTraces = exportPaths.filter(
  (path) => path !== "./server/otel" && path !== "./server/app",
);
for (const exportPath of withoutTraces) {
  const otelImports = importGraph(exportPath).externals.filter((imported) =>
    imported.endsWith(" imports @opentelemetry/api"),
  );
  assert.deepEqual(otelImports, [], `${exportPath} must not import @opentelemetry/api`);
}
const points = [];
const spans = [];
const instrument = (name) => ({
  add: (value, attributes) => points.push([name, value, attributes]),
  record: (value, attributes) => points.push([name, value, attributes]),
});
const onCall = otel.otelOnCall({
  meter: { createCounter: instrument, createHistogram: instrument },
  tracer: {
    startSpan: (name, options) => ({
      setStatus: () => undefined,
      end: (endTime) => spans.push([name, endTime - options.startTime, options.kind]),
    }),
  },
});
onCall({
  service: "echoService",
  method: "echo",
  kind: "query",
  transport: "socket",
  requestId: "smoke",
  outcome: "ok",
  durationMs: 250,
  queueMs: 0,
  bytes: 64,
  shared: false,
  sqlStatements: 2,
});
const echoAttributes = {
  "quickdraw.service": "echoService",
  "quickdraw.method": "echo",
  "quickdraw.outcome": "ok",
  "quickdraw.transport": "socket",
};
assert.deepEqual(points, [
  ["quickdraw.calls", 1, echoAttributes],
  ["quickdraw.call.duration", 0.25, echoAttributes],
  ["quickdraw.call.response.size", 64, echoAttributes],
  ["quickdraw.call.sql_statements", 2, echoAttributes],
]);
assert.deepEqual(spans, [["echoService.echo", 250, 1]]);
const drawn = [];
const tracedDispatcher = server.createDispatcher({
  services: [echoService],
  logger: quiet,
  tracing: otel.otelTracing({
    tracer: {
      startActiveSpan: (name, _options, work) =>
        work({
          isRecording: () => true,
          setAttributes: () => undefined,
          setAttribute: () => undefined,
          setStatus: () => undefined,
          addEvent: (event) => drawn.push(event),
          end: () => drawn.push(name),
        }),
    },
  }),
});
assert.equal(await tracedDispatcher.caller(null).echoService.say("hi"), "HI");
assert.equal(drawn.at(-1), "echoService.say");
assert.ok(drawn.includes("quickdraw.handler"));
console.log(
  `ok ${pkg.name}/server/otel records a call's metrics and span, runs one inside its span, and no other entry imports @opentelemetry/api`,
);

// The built tracked-writes adapter: its own entry, with no import of Prisma
// (the app passes its client in), and the storage lookup `./server` uses.
const prisma = await import(`${pkg.name}/prisma`);
const prismaImports = importGraph("./prisma").externals.filter(
  (imported) => !isBuiltin(imported.split(" imports ")[1]),
);
assert.deepEqual(prismaImports, [], "./prisma must import nothing but Node built-ins");
assert.throws(() => prisma.trackPrisma({}), TypeError, "trackPrisma must refuse a non-client");
assert.equal(prisma.storageOf, server.storageOf, "./prisma and ./server share storageOf");
assert.equal(prisma.storageOf({ $quickdrawStorage: {} }), undefined);
console.log(
  "ok the built ./prisma entry imports no Prisma and refuses a value that is not a client",
);

// The built client test helpers: no "use client" (checked above, with
// ./client still opening with it), Testing Library imported only when
// `renderWithQuickdraw` runs, and no jsdom and no server code anywhere in the
// entry's static import graph, so a component test that uses
// `createMockClient` alone loads neither.
const STATIC_SPECIFIER = /\bfrom\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']/g;
const DYNAMIC_SPECIFIER = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
const testingClientFiles = new Set();
const testingClientStatic = [];
const testingClientDynamic = [];
const testingClientPending = [join(packageDir, pkg.exports["./testing/client"].import)];
while (testingClientPending.length > 0) {
  const file = testingClientPending.pop();
  if (testingClientFiles.has(file)) {
    continue;
  }
  testingClientFiles.add(file);
  const code = readFileSync(file, "utf8");
  for (const match of code.matchAll(STATIC_SPECIFIER)) {
    const imported = match[1] ?? match[2];
    if (imported.startsWith("./") || imported.startsWith("../")) {
      testingClientPending.push(resolve(dirname(file), imported));
    } else {
      testingClientStatic.push(imported);
    }
  }
  for (const match of code.matchAll(DYNAMIC_SPECIFIER)) {
    testingClientDynamic.push(match[1]);
  }
}
const forbidden = testingClientStatic.filter(
  (imported) =>
    isBuiltin(imported) ||
    imported.startsWith("@testing-library/") ||
    ["jsdom", "socket.io", "express"].includes(imported),
);
assert.deepEqual(forbidden, [], "./testing/client must not statically import these");
assert.ok(
  testingClientDynamic.includes("@testing-library/react"),
  "./testing/client must import @testing-library/react lazily",
);
const serverSources = [...testingClientFiles].flatMap((file) =>
  JSON.parse(readFileSync(`${file}.map`, "utf8"))
    .sources.map((source) => relative(packageDir, resolve(dirname(file), source)))
    .filter((source) => source.startsWith("src/server/")),
);
assert.deepEqual(serverSources, [], "./testing/client must not carry server code");

// The built mock client, under plain Node: stubs answer calls, and keys are
// the real client's.
const testingClient = await import(`${pkg.name}/testing/client`);
const mock = testingClient.createMockClient({ echo });
mock.echo.say.mockResolvedValue("MOCKED");
assert.equal(await mock.echo.say.call("hi"), "MOCKED");
assert.deepEqual(mock.echo.say.calls, ["hi"]);
assert.deepEqual(mock.echo.say.key("hi"), ["qd", "echoService", "m", "say", "hi"]);
console.log(
  `ok ${pkg.name}/testing/client loads Testing Library lazily, imports no jsdom or server code, and its mock client answers from stubs`,
);

// The built mock entry (./testing/mock): what a browser bundle (Storybook)
// takes, so Testing Library is named nowhere in its graph, not even in a
// lazy import a bundler would try to resolve, and nothing of Node or the
// server is either. Its `$Provider` fills the context the real hooks of
// ./client read: rendered on the server here, the real `useQuickdraw()`
// shows the mock's session.
const mockGraph = staticGraph(join(packageDir, pkg.exports["./testing/mock"].import));
const mockForbidden = [...mockGraph.externals, ...mockGraph.dynamic].filter(
  (imported) =>
    isBuiltin(imported) ||
    imported.startsWith("@testing-library/") ||
    ["jsdom", "socket.io", "express"].includes(imported),
);
assert.deepEqual(mockForbidden, [], "./testing/mock must not import these");
const mockServerSources = [...mockGraph.files].flatMap((file) =>
  JSON.parse(readFileSync(`${file}.map`, "utf8"))
    .sources.map((source) => relative(packageDir, resolve(dirname(file), source)))
    .filter((source) => source.startsWith("src/server/")),
);
assert.deepEqual(mockServerSources, [], "./testing/mock must not carry server code");
const mockEntry = await import(`${pkg.name}/testing/mock`);
assert.equal(mockEntry.createMockClient, testingClient.createMockClient);
const { createElement } = await import("react");
const { renderToString } = await import("react-dom/server");
const sessionMock = mockEntry.createMockClient({ echo }, { session: { userId: "ada" } });
sessionMock.$session({ serviceAccess: { echoService: "Admin" } });
function MockStatus() {
  const { userId, isKnown, serviceAccess } = clientEntry.useQuickdraw();
  return createElement(
    "p",
    null,
    `${String(userId)} ${String(isKnown)} ${serviceAccess.echoService}`,
  );
}
assert.equal(
  renderToString(createElement(sessionMock.$Provider, null, createElement(MockStatus))),
  "<p>ada true Admin</p>",
);
console.log(
  `ok ${pkg.name}/testing/mock names no Testing Library, Node or server code, and the real useQuickdraw() reads its session`,
);

// The built auth routes kit (./server/auth): its static import graph holds
// neither express nor express-rate-limit (the default rate limiters are
// imported lazily, and that import resolves from the built output when a
// request first needs it); a mock sign-in on an Express app (start, the mock
// provider's consent, the callback), `me` with the session cookie, a v5
// socket authenticated by that cookie through the built server's
// `socketAuth`, and logout, after which neither `me` nor a new socket is let in.
/** What a built file's static import graph imports from outside the package, and imports lazily. */
function staticGraph(entryFile) {
  const files = new Set();
  const externals = [];
  const dynamic = [];
  const pending = [entryFile];
  while (pending.length > 0) {
    const file = pending.pop();
    if (files.has(file)) {
      continue;
    }
    files.add(file);
    const code = readFileSync(file, "utf8");
    for (const match of code.matchAll(STATIC_SPECIFIER)) {
      const imported = match[1] ?? match[2];
      if (imported.startsWith("./") || imported.startsWith("../")) {
        pending.push(resolve(dirname(file), imported));
      } else {
        externals.push(imported);
      }
    }
    for (const match of code.matchAll(DYNAMIC_SPECIFIER)) {
      dynamic.push(match[1].startsWith(".") ? resolve(dirname(file), match[1]) : match[1]);
    }
  }
  return { files, externals, dynamic };
}

// The built line to PostgreSQL: whoever imports another entry needs neither
// `pg` nor Prisma's adapters, and the entry itself needs no DATABASE_URL.
const DRIVERS = ["pg", "@prisma/adapter-pg", "pglite-prisma-adapter", "@electric-sql/pglite"];
const driversOf = (exportPath) => {
  const { externals } = staticGraph(join(packageDir, pkg.exports[exportPath].import));
  return DRIVERS.filter((driver) => externals.includes(driver));
};
for (const exportPath of exportPaths) {
  const expected = exportPath === "./prisma/postgres" ? ["pg", "@prisma/adapter-pg"] : [];
  assert.deepEqual(driversOf(exportPath), expected, `${exportPath} loads other database drivers`);
}
const { openDatabase } = await import(`${pkg.name}/prisma/postgres`);
let clientsMade = 0;
const line = openDatabase(
  (options) => {
    clientsMade += 1;
    assert.ok(options.adapter);
    const client = { $extends: () => client };
    return client;
  },
  { url: "postgresql://nobody@127.0.0.1:1/none" },
);
assert.equal(line.problem({}), null);
assert.match(line.problem({ DB_POOL_MAX: "none" }), /^DB_POOL_MAX has to be a whole number/);
assert.equal(clientsMade, 0, "openDatabase must open nothing before the first use");
assert.equal(typeof line.prisma.$extends, "function");
assert.equal(clientsMade, 1);
await line.close();
console.log(
  `ok ${pkg.name}/prisma/postgres alone loads pg and Prisma's adapter, and opens with the first use`,
);

// The built app: the one entry that loads Express with itself. What only some
// apps want, it loads once they do. And one that is as small as can be runs,
// on the server of `build` and on `testServer`'s.
for (const exportPath of exportPaths) {
  const { externals } = staticGraph(join(packageDir, pkg.exports[exportPath].import));
  assert.equal(
    externals.includes("express"),
    exportPath === "./server/app",
    `./server/app and no other entry imports express: ${exportPath}`,
  );
}
const appGraph = staticGraph(join(packageDir, pkg.exports["./server/app"].import));
const FOR_TRACES = /^@opentelemetry\/|^@prisma\//;
assert.deepEqual(
  appGraph.externals.filter((imported) => FOR_TRACES.test(imported)),
  [],
  "./server/app must load what traces need only once they are on",
);
for (const lazy of ["server/mcp/index.js", "server/otel.js"]) {
  const file = join(distDir, lazy);
  assert.ok(!appGraph.files.has(file), `./server/app must not load ${lazy} with itself`);
  assert.ok(appGraph.dynamic.includes(file), `./server/app must load ${lazy} once it is wanted`);
}
assert.deepEqual(
  importGraph("./testing", { types: true }).externals.filter((line) => line.endsWith(" express")),
  [],
  "the declarations of ./testing must not import express",
);
const { defineApp } = await import(`${pkg.name}/server/app`);
const { createMemorySessionStore: createSessions } = await import(`${pkg.name}/server/auth`);
const smallDatabase = { db: undefined, close: () => Promise.resolve() };
const smallApp = defineApp(app, {
  name: "smoke",
  version: "1.2.3",
  database: smallDatabase,
  services: [echoService],
  signIn: () => ({
    with: ["demo"],
    sessions: createSessions(),
    onLogin: () => null,
    grants: () => ({}),
    demoUsers: () => Promise.resolve([]),
  }),
  routes: (express) => express.get("/own", (_req, res) => res.json("the app's")),
  logger: quiet,
});
const builtEnv = process.env.NODE_ENV;
// The sign-in wants a secret anywhere but in development and in tests.
process.env.NODE_ENV = "test";
const builtApp = await smallApp.build({ database: smallDatabase });
await new Promise((resolveListen) => {
  builtApp.server.httpServer.listen(0, "127.0.0.1", resolveListen);
});
const builtUrl = `http://127.0.0.1:${builtApp.server.httpServer.address().port}`;
const jsonOf = async (path, init) => (await fetch(`${builtUrl}${path}`, init)).json();
assert.equal((await jsonOf("/api")).version, "1.2.3");
assert.equal(await jsonOf("/own"), "the app's");
assert.deepEqual(await jsonOf("/auth/providers"), { providers: [] });
assert.deepEqual(
  await jsonOf("/qd/echoService/say", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify("over HTTP"),
  }),
  { ok: true, d: "OVER HTTP" },
);
await builtApp.close();
const testedApp = await testing.testServer(smallApp, { database: smallDatabase });
assert.equal(await testedApp.as(null).echoService.say("in process"), "IN PROCESS");
await testedApp.close();
// The browser tests' server is the same app, on a port. What runs beside it is named by its address.
const PLAYWRIGHT = /^(?:@playwright\/|playwright(?:-core)?(?:\/|$))/;
for (const exportPath of exportPaths) {
  const named = [{}, { types: true }].map((options) =>
    importGraph(exportPath, options).externals.some((line) =>
      PLAYWRIGHT.test(line.split(" ").at(-1)),
    ),
  );
  const isBrowser = exportPath === "./testing/browser";
  assert.deepEqual(
    named,
    [isBrowser, isBrowser],
    `./testing/browser and no other entry imports Playwright: ${exportPath}`,
  );
}
const browserTesting = await import(`${pkg.name}/testing/browser`);
const settings = { ...process.env };
const browserConfig = browserTesting.browserTests({
  app: "scripts/dist-smoke.mjs",
  database: "scripts/dist-smoke.mjs",
  web: { command: "true", cwd: "." },
  rootDir: packageDir,
});
for (const file of [
  browserConfig.globalSetup[0],
  fileURLToPath(browserConfig.webServer.env.NODE_OPTIONS.split("--import=").at(-1)),
]) {
  assert.ok(existsSync(file), `./testing/browser names ${file}, which isn't there`);
}
const browserServer = await browserTesting.BrowserServer.open({
  app: smallApp,
  database: smallDatabase,
});
assert.equal(await (await fetch(`${browserServer.url}/own`)).json(), "the app's");
assert.equal(await browserServer.as("ada").echoService.say("by name"), "BY NAME");
await browserServer.close();
assert.equal(await browserTesting.runWatched(process.execPath, ["-e", "process.exit(3)"]), 3);
for (const name of Object.keys(process.env)) {
  delete process.env[name];
}
Object.assign(process.env, settings);
console.log(
  `ok ${pkg.name}/testing/browser alone loads Playwright, and runs the same app on a port`,
);
// Left to quickdraw, the sign-in wants its tables, and says so before anybody signs in.
const peopleApp = defineApp(app, {
  name: "smoke-people",
  database: smallDatabase,
  services: [echoService],
  signIn: { with: ["demo"] },
  logger: quiet,
});
const noTables = /^The database has no Prisma client, as `prisma`\. Add it/;
await assert.rejects(peopleApp.build({ database: smallDatabase }), { message: noTables });
await assert.rejects(testing.testServer(peopleApp, { database: smallDatabase }), {
  message: noTables,
});
if (builtEnv === undefined) {
  delete process.env.NODE_ENV;
} else {
  process.env.NODE_ENV = builtEnv;
}
console.log(
  `ok ${pkg.name}/server/app alone loads Express, and serves the app that defineApp made, as ./testing's testServer does`,
);

const authGraph = staticGraph(join(packageDir, pkg.exports["./server/auth"].import));
assert.deepEqual(
  authGraph.externals.filter((imported) => ["express", "express-rate-limit"].includes(imported)),
  [],
  "./server/auth must not statically import express or express-rate-limit",
);
assert.ok(
  authGraph.dynamic.some(
    (file) => file.startsWith("/") && staticGraph(file).externals.includes("express-rate-limit"),
  ),
  "./server/auth must import the Express rate limiters lazily",
);

const auth = await import(`${pkg.name}/server/auth`);
const { default: createExpressApp } = await import("express");
const authSecret = "a-smoke-secret-of-at-least-thirty-two-characters";
const appOrigin = "http://app.smoke";
const authSessions = auth.createMemorySessionStore();
const authApp = createExpressApp();
const authServer = server.createServer({
  app: authApp,
  services: [echoService],
  logger: quiet,
  auth: {
    authenticate: auth.socketAuth({
      sessions: authSessions,
      jwtSecret: authSecret,
      allowedOrigins: [appOrigin],
    }),
  },
});
await new Promise((resolveListen) => {
  authServer.httpServer.listen(0, "127.0.0.1", resolveListen);
});
const authUrl = `http://127.0.0.1:${authServer.httpServer.address().port}`;
process.env.ENABLE_MOCK_OAUTH = "true";
// The mock signs in only when NODE_ENV is development or test.
const smokeNodeEnv = process.env.NODE_ENV;
process.env.NODE_ENV = "development";
authApp.use(
  auth.createAuthRoutes({
    providers: [
      auth.mock({
        listUsers: () => Promise.resolve([{ id: "u1", email: "smoke@demo.local", name: "Smoke" }]),
      }),
    ],
    sessions: authSessions,
    jwtSecret: authSecret,
    onLogin: (profile) => `user:${profile.email}`,
    allowedOrigins: [appOrigin],
    publicUrl: authUrl,
    logger: quiet,
  }),
);
const firstCookie = (response, name) =>
  response.headers
    .getSetCookie()
    .map((header) => header.split(";", 1)[0])
    .find((pair) => pair.startsWith(`${name}=`));
const openSocket = (cookie) => {
  const socket = connectClient(authUrl, {
    forceNew: true,
    reconnection: false,
    transports: ["websocket"],
    auth: { qd: { protocol: core.PROTOCOL_VERSION, client: "smoke" } },
    extraHeaders: { cookie, origin: appOrigin },
  });
  const outcome = new Promise((resolveOutcome) => {
    socket.once("qd:hello", (hello) => resolveOutcome({ hello }));
    socket.once("connect_error", (error) => resolveOutcome({ refused: error.data }));
  });
  return outcome.finally(() => socket.disconnect());
};
try {
  const manual = { redirect: "manual" };
  const page = `${appOrigin}/chats/abc?tab=files#msg-4`;
  const started = await fetch(
    coreEntry.signInUrl("mock", { apiUrl: authUrl, returnTo: page }),
    manual,
  );
  assert.equal(started.status, 302);
  const authorize = new URL(started.headers.get("location"), authUrl);
  authorize.searchParams.set("email", "smoke@demo.local");
  const consented = await fetch(authorize, manual);
  const callback = await fetch(new URL(consented.headers.get("location"), authUrl), {
    ...manual,
    headers: { cookie: firstCookie(started, "qd_oauth") },
  });
  assert.equal(callback.headers.get("location"), page);
  assert.deepEqual(await coreEntry.waysToSignIn({ apiUrl: authUrl }), {
    all: [{ id: "mock", name: "Mock", kind: "mock" }],
    oauth: [],
    hasDemo: true,
    hasGuest: false,
  });
  const sessionCookie = firstCookie(callback, "session");
  assert.ok(sessionCookie, "the callback must set the session cookie");
  const me = await fetch(`${authUrl}/auth/me`, { headers: { cookie: sessionCookie } });
  assert.deepEqual(await me.json(), { userId: "user:smoke@demo.local" });
  const signedIn = await openSocket(sessionCookie);
  assert.equal(signedIn.hello?.userId, "user:smoke@demo.local");

  const loggedOut = await fetch(`${authUrl}/auth/logout`, {
    method: "POST",
    headers: { cookie: sessionCookie, "content-type": "application/json" },
  });
  assert.equal(loggedOut.status, 204);
  const after = await fetch(`${authUrl}/auth/me`, { headers: { cookie: sessionCookie } });
  assert.equal(after.status, 401);
  assert.deepEqual(await openSocket(sessionCookie), { refused: { code: "UNAUTHENTICATED" } });
} finally {
  delete process.env.ENABLE_MOCK_OAUTH;
  if (smokeNodeEnv === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = smokeNodeEnv;
  }
  await authServer.close();
}
console.log(
  `ok ${pkg.name}/server/auth imports express-rate-limit lazily, signs in through the mock provider, authenticates a socket by its cookie, and refuses it after logout`,
);

// The push kit across the built entries, over one table in memory: the methods
// `push.contract` (root) made are found by `push.service` (./server). Its
// routes, on an app whose every answer is for its own address, serve the
// service worker to a page at another one, and store a browser's new address
// for whoever a session of ./server/auth says is there; a push then goes to it.
// `web-push` is another package's, and nobody needs it before the app has keys.
for (const exportPath of exportPaths) {
  const { externals } = staticGraph(join(packageDir, pkg.exports[exportPath].import));
  assert.ok(!externals.includes("web-push"), `${exportPath} must not load web-push with itself`);
}
assert.ok(
  staticGraph(join(packageDir, pkg.exports["./server"].import)).dynamic.includes("web-push"),
  "./server must load web-push once the app has keys",
);
const browsers = new Map();
const pushTable = {
  upsert: async ({ where, create, update }) => {
    browsers.set(where.endpoint, { id: where.endpoint, ...create, ...update });
    return { id: where.endpoint };
  },
  findMany: async ({ where }) =>
    [...browsers.values()].filter(({ userId, endpoint }) =>
      where.userId === undefined ? endpoint === where.endpoint : where.userId.in?.includes(userId),
    ),
  deleteMany: async () => ({ count: 0 }),
};
const pushes = core.defineContract("pushService", {
  entity: core.push.entity,
  methods: { ...core.push.contract({ admin: true }) },
});
const pushed = [];
const pushService = app.defineService(
  pushes,
  server.push.service(pushes, {
    transport: async ({ endpoint }, payload) => {
      pushed.push([endpoint, JSON.parse(payload).title]);
    },
  }),
);
const pushApp = createExpressApp();
pushApp.use((_req, res, next) => {
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  next();
});
const pushServer = server.createServer({
  app: pushApp,
  services: [pushService],
  logger: quiet,
  db: { pushSubscription: pushTable },
  storage: {
    findMany: async () => [],
    count: async () => 0,
    countStatements: async (read) => ({ value: await read(), statements: 1 }),
    onWrite: () => () => {},
    registerInterest: () => {},
    interestOf: () => [],
    unitOfWork: { begin: () => ({ run: async (fn) => await fn(), flush: async () => {} }) },
  },
});
const pushKeys = { sessions: auth.createMemorySessionStore(), jwtSecret: authSecret };
pushApp.use(server.push.routes({ server: pushServer, keys: pushKeys, logger: quiet }));
await pushServer.ready;
await new Promise((resolveListen) => {
  pushServer.httpServer.listen(0, "127.0.0.1", resolveListen);
});
try {
  const pushUrl = `http://127.0.0.1:${pushServer.httpServer.address().port}/api/push`;
  const worker = await fetch(`${pushUrl}/sw.js`);
  assert.equal(worker.headers.get("cross-origin-resource-policy"), "cross-origin");
  const { pushWorkerScript } = await import(`${pkg.name}/bundler`);
  assert.equal(await worker.text(), pushWorkerScript());
  const { token } = await auth.issueSession(pushKeys, "ada", { provider: "smoke" });
  const endpoint = "https://fcm.googleapis.com/fcm/send/smoke";
  const renew = async (authorization, address) => {
    const { status } = await fetch(`${pushUrl}/resubscribe`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(authorization && { authorization }) },
      body: JSON.stringify({ endpoint: address, keys: { p256dh: "key", auth: "secret" } }),
    });
    return status;
  };
  assert.deepEqual(
    [
      await renew(undefined, endpoint),
      await renew(`Bearer ${token}`, "https://push.example.com/smoke"),
      await renew(`Bearer ${token}`, endpoint),
    ],
    [401, 400, 200],
  );
  const message = { to: ["ada", "bo"], title: "Hello", body: "From the smoke test", url: "/" };
  assert.equal(await server.push.deliver(pushServer, message), 1);
  assert.deepEqual(pushed, [[endpoint, "Hello"]]);
} finally {
  await pushServer.close();
}
console.log(
  "ok the built push kit's halves find each other, its routes serve the service worker and renew an address, and nothing loads web-push before there are keys",
);

const { spawnSync } = await import("node:child_process");
const { closeSync, mkdtempSync, openSync, rmSync, statSync, writeFileSync } =
  await import("node:fs");
const { tmpdir } = await import("node:os");

/** The path of a bin a shell can run: it has its shebang and its executable bit. */
function binOf(name) {
  const path = join(packageDir, pkg.bin[name]);
  assert.ok(
    readFileSync(path, "utf8").startsWith("#!/usr/bin/env node\n"),
    `the ${name} bin needs its shebang`,
  );
  assert.ok((statSync(path).mode & 0o111) !== 0, `the ${name} bin must be executable`);
  return path;
}

// The `quickdraw-docs` bin, as a consumer's shell runs it: a contracts module
// (plain JavaScript importing the built root by path) documented into a
// temporary directory, then checked.
const binPath = binOf("quickdraw-docs");
const docsDir = mkdtempSync(join(tmpdir(), "quickdraw-docs-smoke-"));
try {
  writeFileSync(
    join(docsDir, "contracts.mjs"),
    `import { defineContract, query } from ${JSON.stringify(pathToFileURL(join(distDir, "index.js")).href)};
const anyValue = { "~standard": { version: 1, vendor: "smoke", validate: (value) => ({ value }) } };
export const contracts = { echo: defineContract("echoService", { methods: { echo: query({ input: anyValue, output: anyValue }) } }) };
`,
  );
  const runDocs = (...args) =>
    spawnSync(binPath, [join(docsDir, "contracts.mjs"), "--out", join(docsDir, "api"), ...args], {
      encoding: "utf8",
    });
  const written = runDocs();
  assert.equal(written.status, 0, written.stderr);
  assert.match(
    readFileSync(join(docsDir, "api", "echoService.md"), "utf8"),
    /^<!-- Generated by quickdraw-docs/,
  );
  const checked = runDocs("--check");
  assert.equal(checked.status, 0, checked.stderr);
} finally {
  rmSync(docsDir, { recursive: true, force: true });
}
console.log(
  `ok ${pkg.name}'s quickdraw-docs bin documents a contracts module and passes its own --check`,
);

// The `quickdraw-stats` bin, reading the log of a built server that counts
// its calls: one JSON line per entry behind a timestamp, as pm2 writes them.
const logged = [];
const jsonLogger = {
  ...quiet,
  info: (message, meta) =>
    logged.push(`2026-12-24T12:00:00: ${JSON.stringify({ message, ...meta })}`),
  child: () => jsonLogger,
};
const countingServer = server.createServer({
  services: [echoService],
  logger: jsonLogger,
  callStats: true,
});
await countingServer.dispatcher.caller(null).echoService.say("hi");
await countingServer.dispatcher.caller(null).echoService.say("again");
await countingServer.close();
const statsDir = mkdtempSync(join(tmpdir(), "quickdraw-stats-smoke-"));
try {
  const logFile = join(statsDir, "api.log");
  writeFileSync(logFile, `${logged.join("\n")}\n`);
  const log = openSync(logFile, "r");
  const printed = spawnSync(binOf("quickdraw-stats"), [], {
    stdio: [log, "pipe", "pipe"],
    encoding: "utf8",
  });
  closeSync(log);
  assert.equal(printed.status, 0, printed.stderr);
  assert.match(
    printed.stdout,
    /^Calls +count +p50 ms +p95 ms +p99 ms +slowest ms +size p95 +total s\n/,
  );
  assert.match(printed.stdout, /^echoService\.say +2 /m);
} finally {
  rmSync(statsDir, { recursive: true, force: true });
}
console.log(`ok ${pkg.name}'s quickdraw-stats bin adds up what a built server logged`);

// ./client/core at run time, where React and TanStack Query cannot load: its
// own process, since the module hook that refuses them stays for good.
const coreSmoke = spawnSync(process.execPath, [join(packageDir, "scripts/client-core-smoke.mjs")], {
  encoding: "utf8",
});
assert.equal(coreSmoke.status, 0, `${coreSmoke.stdout}${coreSmoke.stderr}`);
process.stdout.write(coreSmoke.stdout);
