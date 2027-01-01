---
paths:
  - "apps/web/**"
  - "packages/shared/src/contracts/**"
  - "packages/shared/src/types/**"
  - "packages/shared/src/index.ts"
---

# quickdraw 5.0: the typed client

> From `@fitzzero/quickdraw-skills` (`quickdraw-skills link`). `paths` follow
> the quickdraw template: the web app in `apps/web`, contracts in
> `packages/shared/src/contracts`. The shared package's other modules (game
> logic, math or codec helpers) do not load it. Another layout replaces this
> link with a copy and edits them.

## One client, one provider

```tsx
// apps/web/src/lib/quickdraw.ts: the keys of this map become qd.<key>
export const qd = createQuickdrawClient({ task, project });

// apps/web/src/providers/index.tsx, a "use client" module
export function Providers({ children }: { readonly children: React.ReactNode }) {
  return (
    <QuickdrawProvider client={qd} url={API_URL}>
      {children}
    </QuickdrawProvider>
  );
}
```

- `createQuickdrawClient` and `QuickdrawProvider` come from
  `@fitzzero/quickdraw-core/client`; the contracts from the shared package.
  Every member is typed from them: no wrapper hooks, no codegen. The
  template passes the shared `contracts` map, keyed by service name
  (`qd.taskService.board`); the examples here key theirs short (`qd.task`).
- `auth` is a token (sent as `auth.token`) or handshake fields; leave it out
  for cookie sessions. Changing it reconnects, and a hello naming another
  user empties everything quickdraw cached, the placeholder a member's
  `useQuery` or `useSearch` would make from it (`keepPreviousData`, the
  last results) included. Live entries never take a placeholder, whatever
  the `QueryClient`'s defaults: `useEntity` and `useCollection` show nothing
  of another row, scope or user while a new one loads. A mounted
  `useMutation` shows none of the last user's calls, and TanStack's
  `useMutationState` and `useIsMutating` find none of quickdraw's but a
  call TanStack holds paused (offline, or queued in its `scope`), until it
  resumes and is refused, never sent as the next user. After a session the
  server ended, the next hello decides: the same user keeps them.
- `socketOptions` pass through to Socket.IO's `io()`, but `retries`, which
  the connection refuses (`TypeError`): Socket.IO would send an unanswered
  call again on the next connect, before that socket's hello, as whoever it
  then speaks for, and after a timeout the server may still be running.
  Never add retries around calls: the query hooks retry a read once after
  `INTERNAL`, and a write is retried only by its own `retry` option.
- `useQuickdraw()` gives
  `{ connection, live, status, isConnected, isKnown, reconnecting, userId, serviceAccess, hello, refusal, isRateLimited }`.
  Gate on `isKnown` (the server's hello named the user; `userId` is then
  final, `null` meaning signed out), never on `isConnected` or `userId`
  alone: `userId` is `null` before the hello too, `isConnected` turns true
  before it and false while reconnecting, and `reconnecting` keeps the user.
  While `isKnown` is false, `status` `"disconnected"` or `"refused"` means
  signed out: the server ended the session (signed out elsewhere, revoked,
  expired) or refused a connect for it, the hello is gone and quickdraw's
  cache is empty; any other status is still connecting. Never keep showing
  data the app holds itself once `isKnown` turns false. A server that could
  not check the credentials (its session store down: the handshake is
  refused `INTERNAL`) signs nobody out: the connection keeps the user and
  the cache, stays `connecting` (`reconnecting` once it had connected) and
  connects again by itself, so never treat that as a sign-out. On the
  server, `authenticate` refuses credentials only by throwing
  `QuickdrawError("UNAUTHENTICATED")` (or `"FORBIDDEN"`); anything else it
  throws is an outage.
  `hello.serverId` changes when the server restarts (or the socket lands
  on another node): compare it to tell a new server from a network blip.
- Sign-in and out in the browser go through the auth routes kit's routes:
  `authProviders({ apiUrl: API_URL })` (`GET /auth/providers`) lists the
  sign-ins the API serves: render a button for those only, never from
  build-time flags (`NEXT_PUBLIC_ENABLE_MOCK_OAUTH`, say), so turning a
  provider or the mock on or off on the API needs no web rebuild and the
  page never offers one the API refuses. Without TanStack,
  `waysToSignIn({ apiUrl })` asks the same with a time limit and one more try,
  and gives `{ all, oauth, hasDemo, hasGuest }`, or `undefined` without an
  answer. `signInUrl(provider, { apiUrl, returnTo: location.href })` is the
  provider button's link, and comes back to that very page: never keep the
  page in `sessionStorage`, and write no callback page for it. An origin
  alone lands on `successPath`. `signOut()` and
  `signOutEverywhere()` end the session (they reject when refused); then
  call `connection.close()` and `open()` (or reload), since a socket keeps
  its user until it connects again. Never call `/auth/...` by hand; 4.x's
  `getOAuthUrl`, `logout` and `logoutAllDevices` are gone.

## Reading

| Need                         | Use                                                                       |
| ---------------------------- | ------------------------------------------------------------------------- |
| one row, live                | `qd.task.useEntity(id)` → `{ data, isLoading, isRemoved, error }`         |
| several rows, live           | `qd.task.useEntities(ids)` → `{ data, byId, isLoading, error, errors }`   |
| a live list of one scope     | `qd.task.board.useCollection(projectId, { view, load: "all", limit })`    |
| anything else a method reads | `qd.task.stats.useQuery(input, options)` (TanStack's result)              |
| search as the user types     | `qd.task.search.useSearch(q, { scope, debounceMs })` (search kit methods) |
| a feed of appended items     | `qd.task.logs.useStream(taskId, { max })` → `{ items, isLoading, error }` |

- Prefer live data: `useEntity`, `useCollection`, and `useStream` stay
  current from the server's frames, resume by revision after a reconnect,
  and cost no refetch. When a held collection, entity, or stream gets a
  non-final refusal (`INTERNAL`, `TIMEOUT`, etc.), it keeps its cached rows
  (and any in-flight or just-added optimistic items) and retries
  automatically with jittered `1s, 3s, 10s, 30s` backoff (honoring
  `retryAfterMs`) until it recovers — never add a manual retry timer around
  `refresh()`. Final refusals (`FORBIDDEN`, `NOT_FOUND`, `VALIDATION`,
  `UNAUTHENTICATED`) do not retry.
- `useCollection` returns `items`, `index`, `byId`, `pending`,
  `totalCount`, `hasMore`, `isLoading`, `isLoadingMore`, `error`,
  `loadMore`, `loadItems`, `refresh`, `clamped` and `indexTruncated`.
  `view` names a view the contract declares (filtered on the client over
  the index); `load: "all"` keeps every page loaded. A `null` scope or id
  holds nothing; `enabled: false` subscribes to nothing.
- "Try again" for a row that was refused or failed is `useEntity`'s
  `refresh()`: never unmount and mount the component for it.
- A query whose result follows writes declares `watch` in its contract; the
  client then joins that change topic and refetches when it changes.
- Errors are `QuickdrawError` instances: switch on `error.code`
  (`FORBIDDEN`, `NOT_FOUND`, `VALIDATION`, `RATE_LIMITED`, ...). A row that
  does not exist is `FORBIDDEN`, as one the user may not see (fail closed):
  a deleted row shows as `useEntity`'s `isRemoved` (the `r` frame) or leaves
  a collection while the page holds it; after a reload only `FORBIDDEN`
  is left, so word it "not found or not shared with you".

## Writing

```tsx
const rename = qd.task.rename.useMutation();
rename.mutate({ id, title }); // returns nothing: never await it
await rename.mutateAsync({ id, title }); // resolves with the output, rejects with QuickdrawError
```

- A mutation whose input has `id` and whose output is `"entity"` is
  optimistic by default: its input's fields show over the cached row and its
  collection items at once, are dropped if the call fails, and give way to
  the server's frame. `useMutation({ optimistic: false })` turns that off;
  `optimistic: (input, cache) => cache.patchEntity(input.id, { ... })`
  (`removeEntity(id)`, `patchItem(collection, id, fields)`) writes your own.
- A method that answers a "no" instead of failing (`{ error: "name_taken" }`)
  needs `isRefused: (answer) => "error" in answer` in `useMutation` or
  `mutationOf`, or what was shown at once stays for up to ten seconds. The call
  still resolves with the answer.
- A create (sending a message, adding a card) shows at once with
  `optimistic: (input, cache) => cache.addItem(collection, scope, item)`
  (give the item the collection's `order` fields; `addEntity(row)` for
  collections of entity rows): it shows in its place, `useCollection`'s
  `pending.has(item.id)` is true while the call is in flight, a refusal
  removes it, and the server's own item replaces it without a gap or a
  copy. Never render a mutation's `variables` as a fake row instead. To
  offer "retry" on a failed send, add it with `{ onRefused: "keep" }`: a
  refused item moves to `useCollection().refused` (`item`, `error`,
  `dismiss()`, `retry()`), never kept by hand. Give such an item an id the
  client makes and the server keeps (`newId()` from
  `@fitzzero/quickdraw-core/client` in the input, written by the create;
  not `crypto.randomUUID()`, which browsers give only to https and
  localhost pages, so a dev server opened at its LAN address would throw):
  after a dropped connection or a timeout the server may have written it
  (`useCollection().checking` names it until the scope's next load says),
  and only that id lets the load find it and makes `retry()` safe, since
  the second call fails `CONFLICT` instead of writing twice.
- Every call (a hook's, `qd.<service>.<method>.call()`, `call`) goes out
  only on a socket whose own hello names the user it was made as: from a
  connect or a drop until that hello (and in the moment a socket whose
  ping is overdue still reads connected), quickdraw holds it, then sends
  it in order, or fails it `CANCELLED` when the hello names someone else
  (a session cookie that changed at a reconnect). A channel message sent
  before that hello, or in that moment, is dropped (`isReady` is false
  until it), so send on `isReady`, not on `status`. Never emit on the socket yourself. A
  mutation hook also checks each attempt before it goes
  out: one whose user changed first (`setAuth` in the same handler, an
  async `onMutate`, a pause offline, a `scope` queue, a retry) fails
  `CANCELLED`, never sent as the next user and not retried. So does an
  attempt that starts while new credentials await their hello, even the
  same user's refreshed token: it is refused, not held. Handle it in
  `onError` like any refusal, and send again once the hello names the
  user.
- A mutation's result (`data`, `error`, `variables`, status) shows only
  while the server's hello names the user the call ran as: a component that
  stays mounted while the user changes shows the next user none of the last
  user's calls, and none while new credentials await their hello. Its
  callbacks still run for the user who made it. A call made while no hello
  is held shows (pending, then its answer or error) while none is held
  under the credentials it was made with, then only to the user the next
  hello makes it, settled or not (none, when another user's cookie signs
  in after the server ended the session); new credentials hide it.
- A mutation that switches the user itself (an anonymous sign-in or
  sign-up, then `setAuth`) hides its `data` and `isSuccess` once the new
  hello arrives: act on its result in `onSuccess`, not in render.
- Never refetch or invalidate after a mutation by hand: the frames update
  live rows and collections, and watched queries refetch themselves. For
  anything else use `qd.invalidate(qd.task.stats, input?)`, never
  `queryClient.invalidateQueries` on a quickdraw key.
- Fire a mutation from an event handler, never from render or from an
  effect that its own result runs again: that loops, and every round
  writes. In development the client warns
  `[quickdraw:repeated-mutation]` (one `useMutation` issuing more than 5
  within a second, naming its component) and
  `[quickdraw:repeated-invalidation]` (`qd.invalidate` asking for one query
  key more than 20 times within a second; a busy watched topic is not
  counted, the coordinator coalesces it), and the server
  `[quickdraw:repeated-call]`.
  An effect that must mutate runs once per change: give it the inputs as
  dependencies and compare them with what it last sent.
- Outside React, through the mounted provider's connection:
  `qd.task.get.call(input)`, `qd.task.rename.call(input)`,
  `qd.task.get.prefetch(queryClient, input)`; `qd.task.get.key(input)` is
  the cache key, `["qd", "taskService", "m", "get", input]`.

## Realtime

- Channels: `const { send, isReady } = qd.task.cursor.useChannel();` sends
  fire-and-forget messages, dropped over the channel's rate and while the
  connection is backed up (64 packets, or more than 32 KiB, waiting), never
  for going out just after another: of a burst, 64 go out, and the rest are
  dropped until the connection has sent them (on a WebSocket, by the next
  tick). A channel that `requires` a room takes messages only from a
  socket a method joined to it: the client that sends must make the
  joining call itself.
- Events: `qd.task.cursorMoved.useEvent((payload) => ...)` hears the
  contract's events sent to a room the socket is in. An event that carries
  a query's new result writes it into the cache with
  `qd.task.members.setData(input, updater)` instead of a refetch or a copy
  in React state.
- Presence: `usePresence(room)` returns the user ids in an app room, after a
  method joined the socket to it (`ctx.rooms.join`).
- Joining a room: `useJoin(qd.task.enterBoard, { projectId })` runs the
  joining call on every connection (a reconnect is a new socket in no room)
  and when the input changes, never on a re-render, with `status`,
  `isJoined`, `data` (the join's answer, shown only to the user it ran as
  and for the input it ran with: a new input is `joining`, with no `data`,
  until its own answer), `error` and `retry()` (a refused join, tried
  again on the user's say). `onJoined` runs before the handlers of the
  events that arrived after the answer, so a list may be set by the one and
  replaced by the others. Never copy `data` into such a list in an effect:
  it may run after a newer event.
  Never join from a plain `useQuery` or a mount effect: a reconnect leaves
  the socket out of the room while the cached answer still looks fine.
- Peer links: on a server created with `peers: true`,
  `createPeerLink(connection, { room, to, offerer })` (in React,
  `useQuickdraw().connection`) links two sockets of an app room over
  WebRTC data channels, or over the server's relay when those cannot form.
  The peer's socket id comes from the app (an event carrying
  `ctx.socketId`, a method's answer); `onPeerRequest(connection, listener)`
  answers a peer that linked first. Send input at a tick rate on `fast`
  (unordered, never resent) and state on `rel` (ordered, reliable). A link
  dies with its socket: open it again on every connection, as `useJoin`
  joins again. What a peer sends is the peer's word, never checked by the
  server: parse each message with its schema as untrusted input. Never
  send `qd:peer` or `qd:relay` by hand (`no-raw-socket`). To play over a
  bad network in a browser test or a bench, `link.setLag({ ms, jitter,
loss })` lags the link's own messages both ways on its real path (`rel`
  never lost, `stats.simulatedLoss` for the rest); never a proxy or a
  hand-made delay around `send`.
- Host mode: a player's `useStream` and `useChannel` of a host-served
  member (`serve: "host"`) reach the room's host over a link, with no
  change in the app; a channel's messages go on `fast`, so send input
  every frame, never once. The host's client serves the members with
  `defineHost(contract, { channels, streams }).serve(connection, { room })`
  while `hostOf(connection, room)` is its own socket's id
  (`onHostChange(connection, listener)` hears it change), and calls
  `close()` when it is not. A host checks what players send it against the
  contract, but each message stays that player's word, and what the host
  sends is the host's word. Each of `host.peers` (and a handler's
  `ctx.peer`) has `link`: read a player's round trip from
  `link.clock.rtt`, and give the host's own play its players' lag with
  `setLag` on the host's own entry, whose link is in process.
- Admin screens: `qd.task.admin.adminList.useQuery(input)` and the other
  admin kit members; `useAdminServices(qd)` lists the services whose
  `adminMeta` answers the user, asking only those the hello's grants allow
  (`Admin`; `{ requires: "Moderate" }` or `null` when the service opened
  `adminMeta` wider). Its `error` is a failure, never a refusal: show it with
  a button that calls the result's `refresh()`. A screen served from metadata for every service takes
  `adminOf(qd, key)`, one shape typed by field name: never cast
  `qd[key].admin`. The kit's rows are not live: after the screen's own
  write, read the page again (`qd.invalidate(qd.task.admin.adminList)`)
  and put the row the write returned in the cache
  (`qd.task.admin.adminGet.setData({ id: row.id }, row)`; `adminOf`'s
  query members have `setData` too), never in React state. Its reads of
  rows default to `staleTime: 0`, read again on every mount (`adminMeta`
  stays cached): pass a `staleTime` only to keep a page longer. A generic
  form shows the fields whose `showInForm` is not `false`, and sends `null`
  for an emptied field only when it is `nullable` (an optional field and one
  with a default are `required: false` too, and refuse it); a user's grants
  field says `kind: "grants"`: find it by that, never by its name. Save a
  changed right with `adminSetGrants` when the contract has it, sending only
  what changed, never the whole set with `adminUpdate`.

## Server components and other runtimes

- A React server component or route handler cannot call `./client` (it
  starts with `"use client"`): use
  `createServerCaller(contracts, { url, headers })` from
  `@fitzzero/quickdraw-core/utils`, whose
  `caller.task.get.prefetch(queryClient, input)` fills the keys the hooks
  read, for `dehydrate` and `HydrationBoundary`.
- React Native uses the same client and provider (no DOM is needed).
  React-free code (a Node script, a CLI, a worker, a page without React)
  imports `@fitzzero/quickdraw-core/client/core`, which needs neither React
  nor TanStack Query installed: it makes a connection with
  `createQuickdrawConnection({ url, auth })`, calls `open()`, and calls
  `callMethod(connection, { contract: task, method: "get", input })`, typed
  by the contract. `callData(connection, { service, method, input })` takes
  names, and nothing checks them: only for code without a contract.
  `./client` re-exports the same functions. An app that builds several pages
  with esbuild adds `forPages.esbuild()` from
  `@fitzzero/quickdraw-core/bundler` to its plugins, so each page loads only
  what it uses, and imports by name, never `import * as`; Vite, webpack and
  Next.js need nothing.
- A page reads names and a few facts of a contract. `forPages.esbuild({
contracts: "src/contracts" })` (esbuild, tsup) or `forPages.vite({ contracts:
"src/contracts" })` in the build of the pages takes the schemas and the
  descriptions out, and zod with them; with Next.js the shared package gets a
  second tsup build with it and names that file under `browser`
  (`docs/clients.md`, "Contracts in a page"). Then no schema of that folder
  works in a page: `parse`, `.options` or `~standard` throws "Contract schemas
  are not sent to the browser". Write a list such as an enum's as a constant and
  give it to the schema, check a form with a plain guard or with a schema from a
  file outside the folder, and give a page that hosts a room (`defineHost`) the
  whole contract through `import()`. The schemas of the kits' methods, a
  `create.input` that the app wrote too, and their descriptions are in no page,
  with or without the line. Never write a stand-in for zod by hand.
- React-free live data is a live store:
  `const live = liveStoreOf(connection)` (before `open()`, one per
  connection), then
  `holdCollection(live, { contract, collection, scope }, listener)` (also
  `view`, `load: "all"` and `limit`),
  `holdEntity(live, { contract, id }, listener)`,
  `holdEntities(live, { contract, ids }, listener)` and
  `holdStream(live, { contract, stream, scope }, listener)` (`scope` for a
  scoped stream only; also `max`), typed by the contract. Held collections,
  entities, and streams automatically retry non-final refusals (`INTERNAL`,
  `TIMEOUT`, etc.) with jittered `1s, 3s, 10s, 30s` backoff (honoring
  `retryAfterMs`) while keeping cached rows and optimistic additions alive
  until news arrives, so never write a manual `refresh()` retry loop. The
  listener gets what the hook would return, first once `hold*` has returned
  (so it may call the holding's `release()`), then at most once a microtask
  as it changes; check `error` as well as the data. Call `release()` when
  done: the entry goes a tick after its last holding ends. For "Try again"
  after a final error, call the holding's `refresh()` (a row's, a scope's,
  a query's, a stream's): never let go of it and hold it anew. A stream's
  brings a new seed, which replaces the items. Never call
  `liveStoreOf` on a connection a `QuickdrawProvider` or `liveDataOf` uses
  (it throws): give the script its own connection.
- Code that is no hook in a React page (a game loop, a canvas) takes the page's
  live data: `const { live } = useQuickdraw()`, handed over in an effect with
  `[live]`. `channelOf(live, ...)`, `onEvent`, `holdStream`, `holdJoin` and
  `holdPresence` take it, and share each subscription with the hooks. Never put
  a stream of many items a second through `useStream` and state, never write
  frames on `connection.socket`, and never open a second connection for it. A
  listener of `holdStream` gets the whole list each time: to handle each item
  once, go on after the last one handled, or from the start when the list no
  longer has it. Rows, collections, queries and mutations stay the hooks'
  (`holdEntity` and the others throw for it). Under `mock.$Provider`,
  `holdPresence` shows what `$presence` set; the mock's streams, channels and
  events reach the mock's hooks only.
- Several React-free rows, such as the names of whoever wrote something, are
  one `holdEntities`, never a `Map` of `holdEntity`: read `byId.get(id)`, and
  call its `hold(ids)` when the ids change.
- Who is at a React-free page says one `whoIsHere(connection)`, kept as long as
  the connection: draw by `current().is` (`"connecting"`, `"signed in"`,
  `"signed out"`, `"too old"`, `"somebody else"`) in its `subscribe(listener)`.
  Never read `hello`, `status` and `refusal` for that yourself, and never
  reload the page because somebody was signed out. Show nothing of the page at
  `"somebody else"`: it's about to load again. `isAdmin` is for showing a link,
  not for deciding who may do what.
- A failed call's sentence for a person is `whyOf(error)` from
  `@fitzzero/quickdraw-core/client/core` (or `./client`), with the app's own
  words in one place: `whyOf(error, { CONFLICT: "..." })`. Never show
  `error.message`, write a `switch` over the codes, or say "Try again" after an
  unknown outcome. `why: whyOf` fits `editsOf`.
- A React-free query that must stay right is
  `holdQuery(live, { contract, method, input }, listener)` →
  `{ data, error, isLoading }`, not `callMethod` in a `connection.watch` of
  your own: it asks again when what the contract's `watch` names changes,
  when the user's grants do and after a lost connection, one question at a
  time. For another input, hold another query and release the last one.
  While a query is held, a second `holdQuery` of it shows the last answer,
  however old, and asks nothing (`useQuery` asks again once that is stale):
  call the second one's `refresh()` when the contract gives the query no
  `watch`. The kits' lists have none. An event that carries the query's new
  answer goes in with the holding's `setData(updater)`.
- A React-free search is one
  `holdSearch(live, { contract, method: "search", scope }, listener)` per
  field, with `found.type(field.value)` on every `input` event: never a
  `holdQuery` per text, and no debounce of your own. For another scope, hold
  another one.
- React-free admin pages:
  `holdAdminServices(live, { task, project }, listener, { requires })` lists
  the services the user may see (a failed `adminMeta` is the snapshot's
  `error`, and the holding's `refresh()` asks again), and `adminScreenOf(live, { contract })` has
  one's methods, typed by field name: `admin.adminList.hold(input, listener)`,
  `admin.adminUpdate?.call({ id, data })`. Never ask each `adminMeta`
  yourself. The rows are not live: after a write, `refresh()` the list and put
  the row it returned in what holds it with `setData`.
- A React-free room: `holdJoin(live, { contract, method, input }, listener)`
  runs the joining method on every connection (never a joining call in
  `connection.onHello`), `channelOf(live, { contract, channel })` gives
  `send(payload)`, `isReady` and `onReady(listener)`,
  `onEvent(live, { contract, event }, listener)` hears an event and
  `holdPresence(live, { room }, listener)` shows the user ids there. Never
  `socket.emit("qd:ch", ...)` or `socket.on("qd:event", ...)`. A list that a
  join's answer sets and events change goes in `holdJoin`'s `onJoined`.
- React-free mutations go through
  `mutationOf(live, { contract, method, optimistic })`, not `callMethod`,
  wherever something held should show them at once: `mutate(input)`, or
  `mutateAsync(input)` for the output. Write `optimistic` as for
  `useMutation`. Draw a scope's `pending` ids as sending, its `checking` ids
  as unknown, and its `refused` items (added with `{ onRefused: "keep" }`)
  with their `retry()` and `dismiss()`; keep no list of unsent items of your
  own. Give a created row its id with `newId()`: a lost answer is then found
  out, and a `retry()` writes nothing twice. There is no `isPending`,
  `onSuccess` or `onError`: read the snapshot, or await `mutateAsync`.
- React-free inputs that save go through
  `const mine = editsOf(live, { contract, method })`, one per contract and
  method and not one per row. Keep `mine.current()` in the page's state, set it
  in `mine.subscribe(...)`, and hand each input what `edits.of(row).text("name")`
  gives (`long`, `number`, `toggle`, `choice(field, options)`): `value` or `on`,
  `wrong`, and the functions to call. Never hold what somebody types, a "saving"
  or an error beside a `mutationOf` by hand, and add no debounce: a field's
  further changes wait 300 ms by themselves. Write what an input says into the
  contract's schema (`z.string().min(1, "Give it a name")`), `why` for other
  errors, and `refused` for an answer that is a "no". Let each field save by
  itself. A button (`its.save`) is for a row that isn't there yet
  (`saves: "new"`, with an `id` from `newId()`) and for values that only mean
  something together (`saves: "together"`). Call the `subscribe` function's
  result when the page goes: that sends what is typed. Where a listener stays,
  call `its.save?.()` before a field is taken away.
  Keep no copy of what is typed for a session that ends: it stays, and goes
  once the same user is back. Only hand `edits.of` the row that the page had,
  since the live store lets go of it.
- Code that keeps a TanStack `QueryClient` without hooks (a React Native
  module) holds live rows in it: `liveDataOf(connection, queryClient)` from
  `./client`. A row or scope it holds keeps its entry past `gcTime` until it
  is let go, so let go of each one when done (call the function
  `entities.subscribe` returns, or a scope holding's `release()`), or its
  entry stays cached.
- A client in another language (a Godot game, a native app) speaks the wire
  itself: `docs/protocol-v5.md` in the quickdraw repository is the
  specification, `examples/godot` a GDScript client written from it, and
  `docs/clients.md` compares the ways in.

## Notifications

- The switch for notifications that come while no page is open is
  `usePush(qd.push, { key })`, or without React
  `pushOf(connection, { contract, key })`, made once for a page. Hand its `toggle`
  (`{ on, onToggle }`) to the app's switch and its `sendTest` to a button, where `null`
  means disabled, and show `wrong`, a whole sentence, beside them. `key` is the
  server's `VAPID_PUBLIC_KEY`, as the web app's build gets it.
- Never call `Notification.requestPermission()`, `pushManager` or
  `navigator.serviceWorker.register()` yourself, ask for the permission as a page
  loads, or store whether notifications are on: the browser knows that. A page that
  only needs the service worker calls `registerServiceWorker(API_URL)`.
- `public/sw.js` has the two lines of the README's push kit, and never code of your
  own for `push`, `notificationclick` or `pushsubscriptionchange`.
- Words of the app's own go into `why(error, attempt)`, with `whyOfPush` for the
  rest. Where people share a browser, call `switchPushOff` before `signOut`: a
  sign-out leaves notifications on.

## Do not

- Do not use the socket (`socket.emit`, `socket.on`) or hand-written
  TanStack hooks around quickdraw calls; go through `qd.<service>`. For a
  hook the typed client has none of (infinite scroll over `list` with
  `useInfiniteQuery`, `useSuspenseQuery`, `useQueries`, `queryOptions`), key
  it with the member's `key(input)` (a suffix may follow it) and fetch with
  its `call(input)`. Unlike a member's hooks, such a hook would show the
  last user's results after a switch of users: give it a `placeholderData`
  only through `placeholderFromSession(queryClient, placeholderData)` from
  `./client`, called on every render, and show its data only while
  `isKnown`.
- Do not copy server data into React state to keep it current: read it from
  the hooks, which share one cache.
- The lint rules `no-raw-socket`, `no-untyped-client`, `no-manual-refetch`
  and `no-await-void-mutate` report these.
