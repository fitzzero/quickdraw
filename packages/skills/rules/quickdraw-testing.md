---
paths:
  - "apps/**/*.test.ts"
  - "apps/**/*.test.tsx"
  - "apps/**/__tests__/**"
  - "apps/**/__budgets__/**"
  - "apps/**/__access__/**"
  - "packages/**/*.test.ts"
  - "**/testing.ts"
  - "**/vitest*.config.ts"
  - "apps/**/*.spec.ts"
  - "**/playwright*.config.ts"
---

# quickdraw 5.0: testing

> From `@fitzzero/quickdraw-skills` (`quickdraw-skills link`). `paths` follow
> the quickdraw template: integration tests in `apps/*/src/__tests__/`, unit
> tests beside the code (in `packages/*` too), test helpers in a
> `testing.ts`, and vitest configs. Another layout replaces this link with a copy and
> edits them; when the app's own rules name other paths, theirs win.

Test through the real server: the same dispatcher, access engine, tracked
writes and frames production runs. Helpers come from
`@fitzzero/quickdraw-core/testing`, `@fitzzero/quickdraw-core/testing/client`,
`@fitzzero/quickdraw-core/testing/prisma` and
`@fitzzero/quickdraw-core/testing/browser`.

## Where a test goes

The template runs three lanes, and a file's name picks its lane:

| Test                                                                            | File (template)                                      | Lane                                                                  |
| ------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------- |
| a service: `createTestApp`, `describeAccessMatrix`, `expectBudget`, live frames | `apps/api/src/__tests__/services/<name>.int.test.ts` | integration (`vitest.int.config.ts`): a test database                 |
| a component against the real server (`renderWithQuickdraw`)                     | `apps/web/src/__tests__/<name>.int.test.tsx`         | the web app's integration lane, under jsdom                           |
| pure logic: a helper, a reducer, a game's simulation step                       | beside it, `<file>.test.ts`                          | unit (`vitest.config.ts`): no database                                |
| a whole page in a browser (`browserTests`)                                      | `apps/browser-tests/tests/<name>.spec.ts`            | browser (Playwright): the built web app, and a server for each worker |

A test that boots the app but is named `<name>.test.ts` runs in the unit
lane and fails at its first query. Budgets go to `__budgets__/` beside the
test file that measures them, and access snapshots to `__access__/`.

## The test app

```ts
const app = await createTestApp({ services: [projectService, taskService], db });
const task = await app.as(ada).taskService.create({ projectId, title: "Write the docs" });
const { call, close } = await app.connect(bo); // a real protocol 5 socket
await call.taskService.get({ id: task.id });
await app.frames.waitFor({ event: "qd:e", userId: bo.userId });
await app.close();
```

- An app that `defineApp` made is tested as it is:
  `testServer(app, { database })`, from the same door, is `createTestApp` with its
  services, grants and `server` options, strict, and without its limits.
  `database` is what `testDatabase` gives. In a browser it's `browserTests` (below). For a
  test over HTTP, `await app.build({ database })` gives the whole server with the app's `routes`,
  and the test listens itself (`server.httpServer.listen(0)`). Never put a server
  together by hand for a test.
- `createTestApp` takes `createServer`'s options plus `strictWarnings`. A
  socket acts as the principal it connects as, the rate limiter is off, and
  the server listens on a free port of 127.0.0.1 (`app.url`).
- `app.as(principal)` calls in process; `app.connect(principal)` resolves
  `{ call, socket, hello, close }` once the server said hello. Pass `null`
  for an anonymous caller. Both callers are keyed by service name
  (`taskService`), where the web client uses the contract map's keys.
- Test a guard that reads `ctx.mcp` (an agent token's scopes) or
  `ctx.transport` in process too, never through `app.server.dispatcher.call`:
  `app.as(agent, { transport: "mcp", mcp: { scopes: [] } })` calls as an
  MCP tool call arrives, its `mcp` typed by the app's
  `QuickdrawTypes["mcp"]`, and `{ mcp }` alone as a call an MCP call made
  through `ctx.services`. `transport` takes `"internal"` (the default),
  `"http"` or `"mcp"`; a socket's call is `app.connect`'s. Bound arguments
  and the registry's `principal` and `context` hooks belong to the MCP
  registry: test them through
  `registry.callMethod(service, method, input, { request })`.
- `app.frames(match?)` lists every frame the server sent, each with its
  `event`, `data`, `socketId`, `userId` and `at`;
  `frames.waitFor(match, timeoutMs?)` waits for one, `frames.clear()`
  forgets them. Assert on frames, not internals. For realtime frames use
  the typed matchers, never a cast of `data`:
  `waitFor({ ...streamFrames(game, "world", (snap) => snap.tick === tick), socketId })`,
  `eventFrames(game, "death", (death) => death.id === id)`, or an event
  query's `where` (`{ event: "qd:presence", where: ({ data }) => ... }`).
- The app's dispatcher becomes current for the services' `qd`, so
  `qd.run`, `qd.stream(...).push` and `qd.presence` reach it.
- Each app runs the services' `onStart` before `createTestApp` resolves, and
  `app.close()` ends what they opened: a test opens and stores nothing by hand.
  A service that cannot start rejects `createTestApp`, which names it.
- `db` is the tracked client over a test database. `testDatabase` from
  `./testing/prisma` makes it, with the function that `openDatabase` takes:
  `testDatabase((options) => new PrismaClient(options), { migrations, name })`
  gives `db`, `prisma` (untracked), `setup` (vitest's `globalSetup`: it migrates
  once for each run) and `eachTest({ beforeAll, beforeEach, afterAll })` for the
  set-up file. Each worker has a database of its own, empty before each test:
  PostgreSQL with `TEST_DATABASE_URL`, else PGlite, also under jsdom.
- `reset()` empties the database that `open()` or `use()` gave it and no other.
  Never call `resetDatabase` on a client that may be on `DATABASE_URL`.
- Seed rows with the untracked client (`prisma`), or inside `qd.run` (before
  the app starts too, when its writes reach no one): a tracked write outside
  any unit of work flushes on its own with an `ambient-write` warning.
- An app's own REST route is tested over HTTP against the app's Express app,
  signed in as the auth routes sign in: its call runs with the grants a
  socket of the same user gets (`qd.caller` loads them), so a method behind
  a service grant passes or answers 403 as it does over a socket.

## Every service gets an access matrix

```ts
await describeAccessMatrix(app, {
  service: taskService,
  principals: { owner: ada, member: bo, stranger: ed },
  cases: [
    { method: "get", input: { id }, allow: ["owner", "member"] },
    { method: "remove", input: { id }, expect: { owner: "allow", member: "FORBIDDEN" } },
  ],
});
```

- Each case runs as each principal and anonymously (`"deny"` means
  `UNAUTHENTICATED` without a principal, `FORBIDDEN` with one). It rejects
  listing every cell that differs; `via: "socket"` runs it over sockets.
- Mutations run for real, once per allowed principal: give inputs that can
  run again, or `input` as a function of the cell
  (`input: async () => ({ id: await newTask() })`), which makes a fresh row
  for every cell; never order the principals so the allowed one goes last.

## Pin the whole matrix with a snapshot

Before a migration, a policy refactor or a new kind of principal, record
every cell once and let each change fail until someone accepts it:

```ts
const report = await snapshotAccessMatrix(app, {
  principals: (seeded) => ({ owner: seeded.ada, member: seeded.bo, stranger: seeded.ed }),
  reset: async () => {
    await reset(); // testDatabase's, or resetDatabase(prisma) from ./testing/prisma
    return await seed(); // the app's seed: users, a project, a task in it and one outside it
  },
  rows: (seeded) => ({
    projectService: seeded.projectId,
    taskService: { own: seeded.taskId, other: seeded.otherTaskId },
  }),
});
expect(report.inconclusive).toEqual([]);
```

- It runs every method of the app's services (or `services`), each entity
  subscribe, each collection scope and each stream with `kinds` of its own
  (not one open to an app room), as every principal and anonymously,
  and writes `__access__/<test file>.json` beside the test on the first run:
  commit it. Each cell is the exact outcome (`"ok"` or the error code).
- `reset` runs first and after every mutation access let through, so no cell
  sees another's writes. `principals` may be a function of what `reset`
  returned, for ids the seed makes. `rows` names every service a form,
  subscribe or anchor reads (a row id, or variants such as `{ own, other }`).
- Inputs are made from each input's JSON Schema with the row where the form
  reads it; give the ones that cannot be made with
  `inputs: (ref, board) => ...` (`ref.service`, `ref.method`, `ref.row`).
  Cells never called are `VALIDATION` and listed in `report.inconclusive`:
  keep it empty.
- A made input passes a dummy string (`"a"`) for every other id, which an
  `entry` or `service` form lets through, and the handler then fails on it
  with `NOT_FOUND` or `VALIDATION` (an `invite` or `share` naming a user
  that does not exist). The snapshot then pins that code where access says
  `"ok"`, and nothing lists the cell as inconclusive: read every
  `NOT_FOUND` and `VALIDATION` cell of an allowed principal, and give such
  methods a real target from the seed with `inputs: (ref, seeded) => ...`.
- A changed cell fails, saying whether it opens or closes access. When the
  change is meant, rerun with `QD_UPDATE_ACCESS_SNAPSHOT=1` and commit the
  file; never set it in CI, which also fails a missing file and added or
  removed cells. Leave out methods whose outcome varies with
  `exclude: ["<service>.<method>"]`. One snapshot per test file.

## Hot methods get a budget

```ts
await expectBudget(() => app.as(ada).taskService.list({ limit: 20 }), { name: "list a page" });
```

- It records SQL statements and bytes (never time) per call and for the
  whole step, in `__budgets__/<test file>.json` beside the test: commit it.
  A missing entry is written, a cheaper step rewrites its entry (under CI it
  fails: rerun locally and commit), a costlier one fails naming each number
  that grew. Statements must match exactly; bytes may move 5%.
- Accept a deliberate rise with `QD_ALLOW_BUDGET_GROWTH=1` (every budget) or
  `QD_ALLOW_BUDGET_GROWTH="list a page"` (the ones named), then commit the
  file. Give each step of a test file its own name. Await everything the
  step should cost inside `run`, measure one step at a time, and run a step
  once first when it may pay a one-time read.

## Development warnings

`createTestApp({ strictWarnings: true })` (under vitest or jest) throws each
development warning raised in that app's method calls (`n-plus-one`,
`unbounded-read`, `oversized-response`, `nested-write`, `batch-read`,
`batch-create-many`, `shared-principal`) as a `DevWarningError` where it
happens, failing the test that caused it (an oversized reply fails an
in-process `app.as(...)` call; over a socket or HTTP the reply was already
sent, so it is logged, not thrown). Warnings outside its calls (an `ambient-write` while seeding) are
logged, and `app.close()` ends it. `tiered-field-in-output` (a method's own
output schema declares a tiered field, at any depth),
`resolver-without-reads` (a `resolver` policy declares no `reads`),
`untracked-access-model` (a membership or junction table without an `id`)
and `channel-without-requires` (a channel with neither `requires` nor a
declared `access`) are thrown by `createTestApp` itself: answer `"entity"`
from that method, declare the resolver's `reads`, give the table an `id`,
or give the channel a `requires` (or `access: "authenticated"` when any
signed-in user may send it), rather than turning strictness off.
Turn it on for service suites. `authenticate-threw` (the app's
`authenticate` threw anything but a `QuickdrawError`) comes from a
handshake or an HTTP request, before any call, so it is logged, never
thrown, strict or not: refuse with `QuickdrawError("UNAUTHENTICATED")`
instead, unless the test means an outage. `mcp-principal-threw` (an MCP
registry's `principal` hook did the same) is logged, never thrown, in the
same way, even from a registry over a strict test app's dispatcher.
`createRecordingSink()` passed as `flushSink` records what each flush wrote.

## Components

- Against the real server:
  `const view = await renderWithQuickdraw(<Board projectId={id} />, { app, as: ada, client: qd })`
  from `./testing/client` returns Testing Library's result plus
  `connection`, `queryClient`, `disconnect()` and `reconnect()`. Change
  data with `app.as(...)` and wait for the screen (`findByText`). Run these
  in a jsdom project of their own, with the API's global setup (its test
  database template) and a setup file calling `installJsdomShims()` from
  `./testing/client` (element scrolling, `Blob.arrayBuffer`); they import
  the API's services across apps.
- Without a server: `createMockClient({ task, project })` has the typed
  client's shape with stubs: `qd.task.get.mockResolvedValue(row)`,
  `mockRejectedValue(error)`, `mockImplementation(fn)`, `calls`;
  `qd.task.useEntity.mockRow(row)` (and `mockRemoved`, `mockError`);
  `qd.task.board.mockScope(scope, items)`; `mockItems` for a stream, `sent`
  for a channel, `mockEmit` for an event. Everything set is forgotten
  after each test only when the runner has a global `afterEach` (vitest
  with `globals: true`, or jest); otherwise add
  `afterEach(() => mock.$reset())`. It shows no optimistic updates.
- A component that reads the connection (`useQuickdraw()`,
  `usePresence(room)`) renders inside the mock's provider:
  `render(<UserMenu />, { wrapper: mock.$Provider })`, with
  `mock.$session({ userId, serviceAccess, isConnected, isKnown })` (fields
  left out keep the starting session, `createMockClient(contracts, { session })`)
  and `mock.$presence(room, userIds)`. Never re-export `useQuickdraw` from
  the module you mock to fake it. `useAdminServices(mock)` asks only the
  services the session's `serviceAccess` allows.
- The mock follows its session as the real client does, so a switch of
  users tests what production shows: a `$session` naming another user
  empties its quickdraw queries and mutations, a mutation hook shows a
  call only to the user it was made as and refuses one whose user changed
  before its attempt (`CANCELLED`, its stub never called), and a query
  reads only once a hello names the user. `$session({ isKnown: false })`
  after a known session stands for new credentials awaiting their hello:
  the hooks show nothing cached, and the same user's hello reads every
  query again. Set a stub's answer for the next user before the switch
  (or `mockReset()` it) when a test checks what they read. It does not
  model two of the real client's rules: a mutation made before new
  credentials whose attempt starts while they await their hello
  (`$session({ isKnown: false })` after a known session) calls its stub
  where the real client refuses it `CANCELLED`, and calls are not held
  until the socket's hello. Test those against `createTestApp` and the
  real client.
- Storybook and other browser bundles import the mock from
  `@fitzzero/quickdraw-core/testing/mock`, which names no Testing Library:
  a decorator wraps every story in `qd.$Provider`, and a story's
  `beforeEach` sets its session beside its data. Stories rendered side by
  side (a docs page) each pass their own:
  `<qd.$Provider session={{ userId: null }}>`, laid over the mock's for
  that subtree alone.

## Browser tests

`playwright.config.ts` is one call, and `test` and `expect` come from the same door. The
folder's `package.json` needs `"type": "module"`:

```ts
// apps/browser-tests/playwright.config.ts
export default browserTests({ app: "../api/src/app.ts", web: "quickdraw-ui start", seed });

// apps/browser-tests/tests/tasks.spec.ts
import { expect, test } from "@fitzzero/quickdraw-core/testing/browser";
test("shows a task that somebody else adds", async ({ open, seeded, server }) => {
  const page = await open("ada", `/projects/${seeded.projectId}`);
  await server.as("bo").taskService.create({ projectId: seeded.projectId, title: "Ship it" });
  await expect(page.getByText("Ship it")).toBeVisible();
});
```

- Each worker has the app's whole server and a PGlite database of its own. Never
  write a server, a session cookie or a reset for browser tests by hand.
- A name that `seed` didn't return is somebody new, without more rights than
  everybody has: `open("admin", …)` opens an admin's page only when the seed made one.
- Rows that a page has to hear of are written with `server.as(who)`, and those from
  before it opens with `server.database.prisma`.
- A page that logs an error fails its test. When it has to, name words of it as
  `open`'s third argument, and never filter errors.
- To prepare a page before its first load (a route, a clock, an init script), call
  `open(who)` without a path, and then `page.goto`. Never open a page that nobody looks at.
- `database` in the config may name a package's export, `"@project/db/testing"`.
- A script that builds and then runs the tests starts each command with
  `await runWatched("turbo", ["run", "build"])`, which gives its exit code, and never 0
  once the script got a Ctrl+C or a `kill`. The command ends with the script, also when
  somebody kills it. Never write that by hand.
- The server has no rate limits, neither quickdraw's nor those under `server`. A limiter
  in the app's own `routes` counts across all tests of a worker: switch it off with a
  setting in `env`.
- `server.stop()` and `start()` are a deploy; `refuseNext("taskService.rename")`,
  `failRows()` and `failLists()` are a server that fails.
- A test file imports types of the app and no values: the app's modules load once the
  worker's settings are there (`env` in the config).
- Say once what the tests are typed by, beside the config: `declare module
"@fitzzero/quickdraw-core/testing/browser" { interface BrowserTestRegister { app: typeof
app; seed: typeof seed } }`.

## What a new service's tests cover

1. The access matrix of every method (`describeAccessMatrix`), or its
   snapshot (`snapshotAccessMatrix`).
2. Live behavior: a write by one user reaches another's entity or
   collection (`frames.waitFor`, or a rendered component).
3. A budget for each method a page calls on load, or in a loop.
4. Errors callers rely on (`NOT_FOUND`, `CONFLICT`, `VALIDATION`) by code.
