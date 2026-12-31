## quickdraw 5.1.2 to 5.1.6 (check: nothing written)

- Would edit `apps/api/src/index.ts`, `apps/api/test/task.test.ts` (note `connection-recovery`)
- Would edit `apps/api/src/services/message.ts` (note `kit-share-all`)

## Left to do by hand

### A method that takes an `id` checks that row, or says that it doesn't (`rowless-methods`, 5.1.6)

Decide for each one who may reach which row. `access: { entry: L }` lets the service's policy decide about the row that `id` names. `rowless: true` says that everybody whom the form admits may reach any row, or that `id` is the new row's own, made by the client (a kit takes `rowless: ["get"]`). Until then the server doesn't start, and `docs:generate` fails.

- [ ] `apps/api/src/services/message.ts:23` `post` of `messageService` takes an `id`, and its access checks a row of `taskContract`

### Development sign-ins need `NODE_ENV=development` (`dev-sign-in-env`, 5.1.6)

Set it wherever development gets its environment: the env files, a `dev` script or the shell. Without it, `socketAuth` with `devCredentials` stops the start, and the mock provider offers nothing. In production, leave `NODE_ENV=production` as it is and both sign-ins off.

- [ ] `apps/api/src/auth.ts:10` no env file sets `NODE_ENV=development`

### The client refuses Socket.IO's `retries` (`socket-retries`, 5.1.6)

Take `retries` out of `socketOptions`: a connection with it is a `TypeError`. quickdraw sends a call again by itself where that is safe.

- [ ] `apps/web/src/quickdraw.ts:5`

### A `resolver` policy says what its levels depend on (`resolver-reads`, 5.1.6)

Give each one `reads`: the columns and the membership tables that its `levelsFor` reads, or `"none"` when no write changes a level. Without it, a user who loses access keeps the live rows they have open. The server warns about it, and a test app with `strictWarnings` doesn't start.

- [ ] `apps/api/src/services/message.ts:18` `resolver` without `reads`

### The origin of a GitHub Codespace is refused (`codespaces-origin`, 5.1.6)

Take `allowCodespaces` out: `validateRedirectOrigin` ignores it, because anybody can open a Codespace. If development needs one, list a pattern for it in `allowedPatterns`, and never in production.

- [ ] `apps/api/src/auth.ts:15` `allowCodespaces` has no effect any more

### A session that the server ends signs the user out on the screen too (`session-ended-screen`, 5.1.6)

While `isKnown` is false, show the sign-in when `status` is `"disconnected"` or `"refused"`, and the loading screen otherwise, as `AuthGate` in the README does. Once a session is signed out elsewhere, revoked or expired, `isKnown` stays false, and a screen that asks for nothing else never stops loading.

- [ ] `apps/web/src/app/[locale]/page.tsx:4` reads `isKnown`, and nothing here reads `status`

### A user's own list has only the rows that they may read (`self-list-policy`, 5.1.6)

Look whether everybody still sees all of their list: a row that the service's policy gives them no `Read` on is left out now. A budget for opening the list (`expectBudget`) can be a statement higher, for what the policy reads: accept that with `QD_ALLOW_BUDGET_GROWTH=1`.

- [ ] `apps/api/src/services/message.ts:31` `mine` of `messageService`

### A channel says who may send to it (`channel-requires`, 5.1.6)

Declare in the contract what a sender must hold (`requires`). If any user may send, say so on the service: `channels: { name: { access: "authenticated", handler } }`. Without either, the server warns, and a test app with `strictWarnings` doesn't start.

- [ ] `packages/shared/src/contracts/message.ts:31` `typing` of `messageService` has no `requires`, and its service no `access` for it

### Each node of a cluster loads a user's grants itself (`loader-reads-primary`, 5.1.6)

If the app runs on several nodes, pass `auth.loadServiceAccess` on each of them, and let it read the database that takes the writes: no replica that can lag, no cache, and no answer shared with a query that was already on its way. A node that reads an older copy gives back a grant that was just taken away. On one node, only a loader that answers from a cache has to change: there, too, it can give such a grant back.

- [ ] `apps/api/src/admin.ts:13` `loadServiceAccess`: look at what it reads

### The Redis adapter has another key by default (`redis-key-prefix`, 5.1.6)

If the app runs on several nodes, pass `keyPrefix: "socket.io"` for the deploy that upgrades them, or old and new nodes don't hear each other while it runs. Take it out again after that deploy ("Deployments sharing a Valkey" in quickdraw's docs/deploying.md). On one node there is nothing to do.

- [ ] `apps/api/src/cluster.ts:5` `setupRedisAdapter` without `keyPrefix`

### The MCP routes refuse web pages that aren't listed (`mcp-origins`, 5.1.6)

If a web page calls these routes, list its origin in `allowedOrigins`: without that it gets 403. MCP clients and scripts send no `Origin`, so for them there is nothing to do.

- [ ] `apps/api/src/mcp.ts:7` no `allowedOrigins`; the code can't show whether a web page calls it

### The tracked database client has a type of its own (`tracked-type`, 5.1.6)

Give each of these the type `Tracked<PrismaClient>`, or `TrackedTransaction<PrismaClient>` for a transaction's client, both from `@fitzzero/quickdraw-core/prisma`. Prisma's own type also lets the untracked client in, whose writes reach no subscriber, and what has that type can't go where `typeof db` is asked for any more.

- [ ] `apps/api/src/db.ts:4` the tracked client itself, declared with Prisma's type
- [ ] `apps/api/src/services/message.ts:12` `tx` gets the tracked client at `apps/api/src/services/message.ts:26`

### `createMcpHttpRouter` answers `POST /mcp` itself (`own-mcp-route`, 5.1.6)

Take the app's own handler of that path out, or give the router another `path`. The router speaks MCP's Streamable HTTP transport there and answers GET and DELETE with 405, so a handler that comes after it gets no request.

- [ ] `apps/api/src/mcp.ts:9` `post("/mcp")`

### An MCP tool's string goes out as it is, not as JSON (`mcp-text-answers`, 5.1.6)

If the tool answers with a string, take the text as it is: `JSON.parse` throws on it now, or makes something else of a text such as `42`. A filter that unpacked such strings can go. For a tool that answers with anything else, and for an error, there is nothing to do.

- [ ] `apps/api/src/agent.ts:6` parses a text; the code can't show whether the tool answers with a string

### A mock client reads nothing while its session isn't known (`mock-session`, 5.1.6)

Look at what the test or the story expects. With `isKnown: false` no query is read before `$session({ isKnown: true })`, and the same user who is known again reads each query once more, which `calls` counts.

- [ ] `apps/web/test/page.test.tsx:8`

### The mock's sign-in redirects by path, so the browser stays at the address it came by (`mock-sign-in-path`, 5.1.6)

Read the `Location` of `/auth/mock/start` and of the mock's picker as a path of the API: `new URL(location, apiUrl)`. `new URL(location)` and Node's `fetch(location)` throw on it, and a test that expects the API's address there fails. Code of the app's own that cut the address off can go. The `redirect_uri` in it is the whole address as before, and so are the redirects to a real provider and to the app's pages.

- [ ] `apps/api/test/sign-in.test.ts:7` `new URL` of a redirect; the code can't show whether it's one of the mock's
- [ ] `apps/api/test/sign-in.test.ts:10` expects the API's address in a redirect of the mock's

### A sign-in comes back to the page that `returnTo` names (`return-to-page`, 5.1.6)

If each sign-in has to land on `successPath` first, for a page of the app's own that finishes it, send the origin alone: `returnTo: location.origin`. Otherwise there is nothing to do, and code that remembered the page itself, in `sessionStorage` for example, can go. Before, only the origin of `returnTo` counted. An address with a user name in it, or whose path has a backslash or begins with `//`, is refused now.

- [ ] `apps/web/src/login.ts:5`

### A page has no schemas of the kits (`page-asks-a-kit`, 5.1.6)

If a kit made the method (`crud`, `search`, `sharing` or `admin`), check the value in the page with a schema of the app's own, or with a plain condition. In a browser, asking the kit's schema throws "Contract schemas are not sent to the browser". A schema that the app wrote itself, for a method of `query` or `mutation`, works as before, and so does code that only runs on a server or in a test.

- [ ] `apps/web/src/filter.ts:6` reads a schema of `list`; nothing shows that it's the app's own

### Lint asks which fields an admin may change (`admin-editable`, 5.1.6)

Name them in `editable`, or write `editable: []` when there are none. Without the list, `adminCreate` and `adminUpdate` write every field that the kit shows but `id` and the timestamps, an owner or a foreign key too.

- [ ] `packages/shared/src/contracts/task.ts:11` `admin.contract` without `editable`

### Lint's size budgets hold for the web app's plain `.ts` modules (`web-size-budgets`, 5.1.6)

Keep them as they are with `bunx quickdraw-lint baseline`, which takes everything that lint reports now, and lint with `quickdraw-lint check` from then on. Or split them up.

- [ ] `apps/web/src/columns.ts:11` imports 11 modules, over 10 (`import/max-dependencies`)

### `CallRecord` has `stages`, and `SharedData` has `bytes()` (`call-record-stages`, 5.1.6)

Add the field: `stages: { input: 0, access: 0, version: 0, handler: 0, output: 0 }` to a record, and `bytes: () => 0` to shared data. Without it the object doesn't compile, or code that reads the field finds nothing.

- [ ] `apps/api/test/records.test.ts:5` a `CallRecord` without `stages`

### `UseEntityResult` and `EntityStore` have `refresh`, and `CollectionSnapshot` has `pending`, `checking` and `refused` (`live-result-fields`, 5.1.6)

Add what is missing: `refresh: () => Promise.resolve()` to a result or a store, and `pending: new Set(), checking: new Set(), refused: []` to a snapshot. Without it the object doesn't compile. Two kinds of places don't name the type, so they aren't listed here: a mock's `mockReturnValue({ data, ... })` doesn't compile either, and a test that compares the hook's whole result or a whole snapshot fails. Let such a test compare the fields that it's about, with `toMatchObject` for example.

- [ ] `apps/web/test/message.test.tsx:6` a `UseEntityResult` without `refresh`

### `useQuickdraw()` returns `live`, `LiveData` has its `connection`, and `StreamStore` has `refresh` (`page-live-data`, 5.1.6)

Add what is missing, or it doesn't compile. A test does best without such an object: render inside `mock.$Provider`, where the real `useQuickdraw()` has all of it. Else add `live: liveDataOf(connection, queryClient)` to a status, `connection` to live data, and `refresh: () => Promise.resolve()` to a stream store. A mock's `mockReturnValue({ status, ... })` doesn't name the type, so it isn't listed here.

- [ ] `apps/web/test/status.ts:4` a `QuickdrawStatus` without `live`

### What `holdQuery` returns, a `QueryHolding`, has `setData` (`query-holding-set-data`, 5.1.6)

Add `setData: () => undefined` to the object, or it doesn't compile. A stand-in whose answers a test changes can show what it's given instead. An object that doesn't name the type, such as a mock's `mockReturnValue({ current, ... })`, isn't listed here.

- [ ] `apps/web/test/held.ts:4` a `QueryHolding` without `setData`

### What `useAdminServices` and `holdAdminServices` show has `error`, and the hook's result has `refresh` (`admin-services-fields`, 5.1.6)

Add `error: null` to the object, and `refresh: () => Promise.resolve()` to a `UseAdminServicesResult`, or it doesn't compile. Two kinds of places don't name the type, so they aren't listed here: a mock's `mockReturnValue({ services, isLoading })` doesn't compile either, and a test that compares a whole result or snapshot fails. Let such a test compare the fields that it's about, with `toMatchObject` for example.

- [ ] `apps/web/test/services.ts:4` a `UseAdminServicesResult` without `error` and `refresh`

### A hook that returns a Prisma query runs it (`hook-returns-query`, 5.1.6)

If the call is a Prisma query, it did nothing before, and now it runs for each call or read. If that is what the hook is for, there is nothing to do. If not, don't return the query.

- [ ] `apps/api/src/worker.ts:9` `onCall` returns this call; the code can't show whether it's a Prisma query

Everything that changed, also what no code can show: https://github.com/fitzzero/quickdraw/blob/main/CHANGELOG.md
