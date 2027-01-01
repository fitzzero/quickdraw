# Clients

Three ways to talk to a quickdraw 5.0 server, from the most the framework
does for you to the least. All three reach the same services through the
same access checks; they differ in what the client side takes care of.

| Way in                          | For                                            | Typed from the contracts |
| ------------------------------- | ---------------------------------------------- | ------------------------ |
| The typed client and its hooks  | React and React Native apps                    | yes                      |
| The React-free connection       | Node scripts, workers, tests, non-React code   | yes                      |
| The wire, from `protocol-v5.md` | any other language: a Godot game, a native app | no                       |

## 1. The typed client

`createQuickdrawClient(contracts)` and `<QuickdrawProvider client url auth>`
from `@fitzzero/quickdraw-core/client`: one member per method, collection,
stream, channel and event of each service (`qd.task.get.useQuery(input)`,
`qd.task.useEntity(id)`, `qd.task.byProject.useCollection(scope)`,
`qd.task.logs.useStream(scope)`, `qd.task.cursor.useChannel()`,
`qd.task.cursorMoved.useEvent(handler)`, `usePresence(room)`), with
TanStack Query's cache, an invalidation coordinator, optimistic mutations,
resume by revision after a reconnect and rate-limit backoff. The README's
"The client" section shows it, and the `quickdraw-client` agent rule lists
what to do and what not to.

## 2. The React-free connection

`createQuickdrawConnection({ url, auth })` from
`@fitzzero/quickdraw-core/client/core`: the same handshake, backoff and
reconnect as the hooks.
`callMethod(connection, { contract, method, input })` calls a method, typed
from its contract; `call` and `callData` take the service's and the
method's names, for code that has no contract. That entry imports neither
React nor TanStack Query, in its code or its types, so a Node script, a CLI
or a worker installs only `socket.io-client`; it also holds peer links,
host mode and the auth helpers, and `./client` re-exports all of it.

What the hooks do, that entry does without React, typed from the same
contracts and through the same code. `callMethod` takes the connection. The
others take its live store, `liveStoreOf(connection)`, made before
`connection.open()`, and a target: `holdEntity(live, { contract, id },
listener)`. A listener gets what the hook would return, first once the
function has returned and then whenever that changes, until `release()`.
One thing differs: while a query is held, a second `holdQuery` of it shows
the last answer, however old, and asks nothing; `useQuery` asks again once
that is stale. Call the second one's `refresh()` when the contract gives the
query no `watch`. The kits' lists have none.

| To                                                         | With React                                  | Without React                        |
| ---------------------------------------------------------- | ------------------------------------------- | ------------------------------------ |
| call a method once                                         | `qd.<service>.<method>.call`                | `callMethod`                         |
| hold a row, or several at once                             | `useEntity`, `useEntities`                  | `holdEntity`, `holdEntities`         |
| hold lists and streams                                     | `useCollection`, `useStream`                | `holdCollection`, `holdStream`       |
| read a row again after it failed                           | `refresh()` of `useEntity`                  | `refresh()` of `holdEntity`          |
| say in a sentence why a call failed                        | `whyOf`                                     | `whyOf`                              |
| ask a query again when what it watches changes             | `useQuery`                                  | `holdQuery`                          |
| show a change before the server answers                    | `useMutation`                               | `mutationOf`                         |
| let somebody change a row, field by field or with a button | `useMutation`, and a state of the app's own | `editsOf`                            |
| get a stream's latest items anew                           | let go of it and hold it again              | `refresh()` of `holdStream`          |
| stay in a room over every new connection                   | `useJoin`                                   | `holdJoin`                           |
| send on a channel                                          | `useChannel`                                | `channelOf`                          |
| hear an event                                              | `useEvent`                                  | `onEvent`                            |
| see who is in a room                                       | `usePresence`                               | `holdPresence`                       |
| search while somebody types                                | `useSearch`                                 | `holdSearch`                         |
| see which services an admin may, and draw their pages      | `useAdminServices`, `adminOf`               | `holdAdminServices`, `adminScreenOf` |
| know who is at the page                                    | `useQuickdraw`                              | `whoIsHere`                          |
| offer the ways to sign in, and come back to the same page  | `waysToSignIn`, `signInUrl`                 | `waysToSignIn`, `signInUrl`          |
| switch notifications on and off in this browser            | `usePush`                                   | `pushOf`                             |

`whoIsHere(connection)` says in one word what a page shows: `is` is
`"connecting"`, `"signed in"`, `"signed out"`, `"too old"` or `"somebody else"`.
It stays `"signed out"` through each new connection until somebody signs in, and
the page doesn't load again for that. When another user than the first one signs
in, it does. `signInUrl(id, { apiUrl, returnTo: location.href })` brings somebody
back to the page they were on, with its query and hash. So an app needs no
callback page and keeps nothing in `sessionStorage`. The README has a page with
all of it.

`pushOf(connection, { contract, key })` is the switch for notifications that come
while no page is open. Its `current()` has the two fields that a drawn switch takes,
`toggle: { on, onToggle }`, a `sendTest` for a button, and in `wrong` a sentence for
a browser that can't have any, or for what went wrong. The contract and the table
behind it are the README's push kit.

Code that is no hook in a React page, such as a game loop, takes the page's live
data instead of a live store: `const { live } = useQuickdraw()`. `channelOf`,
`onEvent`, `holdStream`, `holdJoin` and `holdPresence` work over it, on the
page's own connection, and share each subscription with the hooks. Rows, lists,
queries and mutations stay the hooks' there. A page has no live store of its
own: `liveStoreOf` throws for a provider's connection.

A search takes what stands in the field: `found.type(field.value)` on every
`input` event. It waits for the pause by itself, and `scope` stays the same for
as long as it's held: for another project, hold another search. An admin's
page is `adminScreenOf(live, { contract })`, whose queries have `hold` and `call`
and whose writes have `call`. Its rows aren't live, so holding a list anew
reads it again, and `setData` of what holds a row shows what a write returned.
`setData` is on everything that `holdQuery` returns, for an event that carries a
query's new answer too.

So a chat or a game without React shows a message before the server answers,
and keeps it with "Retry" when the server refuses it. Held collections,
entities, and streams automatically retry non-final refusals (`INTERNAL`,
`TIMEOUT`, etc.) with jittered `1s, 3s, 10s, 30s` backoff (honoring
`retryAfterMs`) while keeping cached rows and in-flight or just-added
optimistic items visible until the retry succeeds; final refusals
(`FORBIDDEN`, `NOT_FOUND`, `VALIDATION`, `UNAUTHENTICATED`) stop without
retrying. Code that already owns a TanStack `QueryClient` keeps
`liveDataOf(connection, queryClient)` from `./client`, still without React;
one connection takes one or the other.

A React server component calls over HTTP instead, with
`createServerCaller(contracts, { url, headers })` from
`@fitzzero/quickdraw-core/utils`. The README's "Server components and other
runtimes" section shows both.

### Inputs that save

`editsOf(live, { contract, method })` ties the inputs of a page to a mutation.
It keeps what somebody changes until the server has it, and says for each field
what to show. The page hands it the row that it has already, from `holdEntity`
or `holdCollection`. So there is no second copy of the row, and a list of a
thousand rows needs one `editsOf`. The README has a whole page with it.

| `its = edits.of(row)`                                                      | What it gives                                          |
| -------------------------------------------------------------------------- | ------------------------------------------------------ |
| `its.text("name")`, `its.long("note")` (many lines), `its.number("seats")` | `{ value, onType, onEnter, onEscape, onLeave, wrong }` |
| `its.toggle("isPacked")`                                                   | `{ on, onToggle, wrong }`                              |
| `its.choice("size", options)`, `its.choice("seats")` for a slider          | `{ value, options, onChoose, wrong }`                  |
| `its.save`, `its.back`                                                     | a function, or `null` while there is nothing to do     |
| `its.is`, and `edits.is` for all rows                                      | `"saving"`, `"saved"`, `"waiting"` or `null`           |
| `its.wrong`                                                                | what is wrong with a whole form, or `undefined`        |

When the server ends a session, what somebody typed and hasn't saved stays, and
so does what waits. They can type on and take it back, and `its.is` says
`"waiting"` for what they are done with. Nothing goes before a hello names the
same user again. A hello that names nobody changes nothing, such as the one
after `whoIsHere` has looked whether they are back. When another user signs in,
all of it is gone at once. After `setAuth` nobody sees it until the hello says
who is here, and if that is nobody, it is gone too.

The live store lets go of its rows when a session ends. To go on showing the
fields, hand `edits.of` the row that the page had. A page that shows its sign-in
instead loses nothing: it all stands in the fields when the page is back.

The client can't tell a sign-out with a cookie (`signOut()`, then `close()` and
`open()`) from a session that has ended. So what was typed stays in the fields,
and what a guest types there after it waits, and is never sent before somebody
signs in. After a sign-out, load the page again: that leaves nothing for whoever
uses the computer next.

`onType`, `onToggle` and `onChoose` are `null` while nobody can use the input:
the row isn't there yet, or `edits.of(row, { mayChange: false })` says so. The
fields and their types come from the contract. A field that the method doesn't
take is a compile error, and so is an option that the contract doesn't know.
Where the method takes `null`, the compiler asks what an emptied field is:
`its.text("email", null)`.

This is what one sees:

| Somebody                                              | The input                                                                                                    | `is`                                       | Everything else that the live store holds |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------ | ----------------------------------------- |
| reads                                                 | what the server has                                                                                          | `null`, or `"saved"` until the next change | the same                                  |
| types                                                 | what they type                                                                                               | `null`                                     | still the old value                       |
| presses Enter, leaves the field, or chooses something | that, and they can go on                                                                                     | `"saving"`                                 | the new value, at once                    |
| is done                                               | what the server made of it                                                                                   | `"saved"`                                  | the same                                  |
| gets a no                                             | a text stays as they typed it, a switch and a choice go back. `wrong` says why, until they change that field | `null`                                     | the old value again                       |
| has no line                                           | what they typed or chose. It goes as soon as the line is back                                                | `"waiting"`                                | the old value until then                  |
| types while somebody else changes the same field      | what they type. Escape shows the other's, and saving wins over it                                            | `null`                                     | the other's                               |

**What saves, and when.** Enter and leaving save a field. A switch and a choice
save at once, and a text of many lines after a pause of a second. Escape takes
back what isn't on its way yet. The first change of a field goes at once. Each
further one goes when nothing has happened in that field for 300 ms, so
whoever pulls a slider makes two calls. While a call is on its way, the next
change of that field waits for its answer.

**With a button.** `saves: "together"` sends all changed fields of a row with
`its.save()`, for values that only mean something together, such as the
beginning and the end of a stay. `saves: "new"` sends the whole row, for a
method that makes one: hand `edits.of` a blank row with an `id` from `newId()`,
and `onSaved` says when it's there. In both, a refused switch stays as it was
set, and Escape is left to the dialog.

**What stands at a field.** The server's sentence, which stands once in the
contract's schema: `z.string().min(1, "Give it a name")`. A handler that refuses
one field throws the same,
`new QuickdrawError("VALIDATION", "Taken", { issues: [{ path: ["name"], message: "That name is taken" }] })`.
`why(error)` gives the words for every other error, and `refused(answer)` those
for an answer that is a "no", `{ error: "name_taken" }` for example. With
`check: { seats: (value, all) => ... }` the page itself says something before
the server does. It never speaks first, only once somebody is done with the
field. `value` is `undefined` when the page's row doesn't have that field, as in
a new row with only an `id`. `all` is the row with all changes, so a field can be
compared with another one. Nothing goes that `check` has a word against by then:
it's held back, with the word at its field, and goes along once another field has
made it right. When the changes stand in one key of the input,
`{ id, data: { name } }`, say `key: "data"`.

**No word is lost.** What somebody was done with goes, whatever happens: a
second change while the first is on its way, a line that breaks before the
answer, a break that the server asks for, or a page that they leave. When the
last listener has gone, a field that is typed and right is sent too. Two things
are up to the app:

- Whoever takes a field away while a listener stays, for a line at the top that
  says "saved" for example, calls `its.save?.()` first. A field that goes with
  its box tells nobody that it was left. The `its` of any earlier drawing that
  had the row will do, so a clean-up function may keep one.
- Two people in one field don't see each other's letters. The last one who saves
  wins, without a word. What somebody else writes into a field shows once your
  own change of it is done. For a text that two people write at once, use a
  channel.

A new row whose answer got lost isn't sent again by itself, since the server may
have it: `its.wrong` says so, and the next press sends it with the same `id`.
When somebody else signs in, all changes are gone, and none is ever sent as them.
After `setAuth`, a new token may be the same person's or somebody else's. Until
the server says which, the inputs show nothing of the changes and nothing goes.
The same person then has them again, also what they have typed meanwhile.

`edits.of(row)` gives back the same object, with the same inputs, until that row
or one of its own changes is another one, or the last listener has gone. So a
list can leave out what hasn't changed (`memo` in React), and a letter costs one
row. In React, `useSyncExternalStore(mine.subscribe, mine.current)` follows it.

### Pages that only load what they use

An app with more than one page loads on each page the functions of
`./client/core` that this page uses, and none that only another page uses.
With Vite, webpack and Next.js there is nothing to write. With esbuild, one
line in the build does it:

```ts
import { forPages } from "@fitzzero/quickdraw-core/bundler";

await build({ entryPoints, splitting: true, plugins: [forPages.esbuild()] });
```

Without that line the app works too, and each page loads what all pages
together use. An app with one page has nothing to write. The plugin reads the
names in each `import { ... }` from `./client` or `./client/core`. An
`import * as` takes all of the entry, so that page is larger. Code for
showing a change before the server answers comes with `mutationOf`: a page
that only shows data doesn't load it.

### Contracts in a page

A page needs the names in a contract, and a few facts such as a collection's
order. A server needs the rest: the schemas, the descriptions, and who may do
what. One line in the build leaves all of that out of the pages, and zod with
it. It names the folder with the contracts, or a file. The types stay as they
are.

```ts
import { forPages } from "@fitzzero/quickdraw-core/bundler";

// esbuild
plugins: [forPages.esbuild({ contracts: "src/contracts" })],
// tsup, in the package that has the contracts: a second build, for pages
esbuildPlugins: [forPages.esbuild({ contracts: "src" })],
// Vite
plugins: [forPages.vite({ contracts: "src/contracts" })],
```

Next.js takes for a page the file that a package names under `browser`. So the
package with the contracts gets the second build above, and names it:

```json
".": {
  "types": "./dist/index.d.ts",
  "browser": "./dist/browser/index.js",
  "import": "./dist/index.js"
}
```

The plugin reads the modules in the folder and never runs them. It takes out
the schemas of zod and the options that only a server reads. In a page
`describe`, `access` and `requires`, a channel's or an event's `payload` and a
stream's `item` are `undefined`, and `fields` is empty, though their types say
otherwise. (A channel or a stream that a player hosts keeps its `requires` or
`access`, also when a copy in the same file adds `serve: "host"`. The plugin
reads one file at a time, so write such a copy beside its contract.) Numbers such as `limit` and `ratePerSecond` stay, and so do
functions, constants and whatever the plugin doesn't know. A module elsewhere that makes a contract stays
whole, and the build names it. So does one that takes quickdraw-core with
`import * as`. What Vite builds for a server keeps the whole contract, and so
does a test in Vitest.

A `.tsx` or `.jsx` file in the folder is cut when it makes a contract, and stays
whole when it makes none, such as a form. With esbuild a file that has both a
contract and JSX stays whole, and the build names it.

In that build no schema of the folder works in a page. Whoever asks one gets an
error, and the console has the same sentence, also when somebody catches the
error: "Contract schemas are not sent to the browser; check browser values with
a plain guard instead." Some questions still get a wrong answer, such as
`task.shape[key] !== undefined`, which is true for every key. (With `in`
it throws.) A schema is a function there, so a form that takes a function for a
check of its own (`typeof rule === "function" ? rule(value) : …`) finds every
value valid. The server still checks it.

- A form writes a plain check, or takes its schema from a file outside the
  folder.
- For `z.enum(["a", "b"]).options` in a select box, write the list first, and
  give it to the schema.
- A page that hosts a room checks what the others send, so it needs the whole
  contract. Build that one without the plugin, and load it with `import()`.
- A page that checks what another page sends over a peer link writes a plain
  function beside the contract, as `isMove` in the README's
  [Peer links](../README.md#peer-links).

An app that writes nothing still sends its own schemas to a page, and they work
there. What the kits make stays on the server in every app: the `input` and
`output` of their methods, also the `input` that the app wrote for `create`, and
the methods' descriptions, also those that the app wrote
(`get: { describe: "…" }`). To use a schema that `create` takes, a page imports
that schema itself, and not `task.methods.create.input`. With
esbuild, `import * as z from "zod"` in the place of `import { z } from "zod"`
makes such a page 65 KB smaller.

To hold a build to it, compare the two contracts in a test:
`expect(factsOf(pages.task)).toEqual(factsOf(task))`, with `factsOf` from
`@fitzzero/quickdraw-core/testing`. It can't see that a function of the contract
asks a schema, such as a `watch.scope` that parses its input: that one says so in
the console when it runs.

Jest with `jest-environment-jsdom` takes the page's file of quickdraw-core, so a
test there has no schemas of the kits, and one that defines a service fails. For
the whole contract, write this into Jest's configuration:
`testEnvironmentOptions: { customExportConditions: [""] }`. Jest in Node, and
Vitest with jsdom, have it without a line.

## 3. The wire

[`protocol-v5.md`](protocol-v5.md) is the wire's specification: Socket.IO
4 over a WebSocket, JSON only, written so that a client needs no Socket.IO
library. It is generated from `packages/core/src/protocol/envelope.ts` and
the sources beside it, so it always describes the server you run.

A client implements, roughly in the order a game needs it:

1. the framing and the handshake (`auth.qd`, `qd:hello`), and answering
   pings; the hello's `serverId` is new each time a server starts, so a
   reconnect that brings another one reached a restarted server (a game's
   world and clock start over) rather than surviving a blip;
2. `qd:call` with an ack id, reading `{ ok: true, d }` or
   `{ ok: false, e: { code, message, data? } }`, and backing off on
   `RATE_LIMITED` for `retryAfterMs`;
3. `qd:ch` sends (fire and forget, never awaited), and the `qd:event` and
   `qd:presence` frames;
4. streams (`qd:stream:sub`, `qd:stream`), subscribing again after a
   reconnect;
5. only for live rows: entity and collection subscriptions (`qd:sub`,
   `qd:col:sub`, `qd:e`, `qd:c`), applied by revision.

Throughout, read only what you know: protocol 5 grows by adding fields to
objects and appending elements to arrays, so a client that ignores the
fields it does not know and the elements after the last one it reads
keeps working when the server is upgraded.

[`examples/godot`](../examples/godot) is such a client for Godot 4: one
GDScript file of a few hundred lines, an autoload with signals for events,
stream items and presence. CI runs it in Godot against a real server, and a
Node test writes the same frames byte for byte.

For calls alone a socket is not needed: the HTTP transport answers
`POST /qd/{service}/{method}` with the input as a JSON body (sent with
`Content-Type: application/json`, a bearer token or the session cookie) in
the same `{ ok, d }` or `{ ok: false, e }` shape, with the error code's HTTP
status. Credentials the server refuses are answered `UNAUTHENTICATED`
(401): sign in again. Credentials it could not check (its session store
down) are answered `INTERNAL` (500), as a socket's handshake is refused
`INTERNAL` then: keep the user, and try again later.

## Rooms for games and lobbies

A lobby, a match or a game's world is an app room: a method puts the
socket that called it in the room with `ctx.rooms.join(room)`, the room's
sockets receive its typed events (`ctx.rooms.emit`) and `qd:presence`
frames, and a channel declares that only a socket in the room may send on
it:

```ts
channels: {
  // one world: the room's own name
  move: { payload: moveSchema, requires: { room: "world" } },
  // many lobbies: the room computed from the payload
  chat: { payload: chatSchema, requires: { room: (message) => `lobby:${message.lobbyId}` } },
  // many worlds: any room the socket is in whose name starts with "world:"
  steer: { payload: steerSchema, requires: { room: { prefix: "world:" } } },
},
```

The handler gets the room that matched as `ctx.room` (for the prefix form,
the sending socket's world), so a 20 Hz input frame need not carry its
world's id.

The requirement is the sending socket's own, checked in memory on the node
the socket is connected to, so it holds behind a cluster with no round trip:

- A room another socket of the same user joined does not count. A player
  whose page and game client are two sockets makes the joining call from
  the client that sends.
- A room joined by a call belongs to that socket, and a reconnect (a lost
  network, `qd:rotate`, new credentials) is a new socket in no room: the
  client makes the joining call again on every `qd:hello`, or it hears
  nothing of the room while its cached answers still look fine. In React,
  `useJoin(qd.game.watchWorld, { worldId })` does it (on every hello and
  when its input changes, never on a re-render; `status` says where it
  stands); without React, `holdJoin` does the same; in the GDScript client,
  make it on the `connected` signal, which fires after every reconnect.
- Leaving the room (`ctx.rooms.leave`), being taken out of it
  (`rooms.leave(room, { userId })`) or disconnecting ends it for the next
  message.
- A string is the room's name, never a payload key (unlike `{ entity }`); a
  name starting with `qd:` or `user:`, or one with the shape of a Socket.IO
  socket id (20 letters, digits, `_` or `-`), is refused when the contract
  is defined, and a computed one drops the message. `ctx.rooms.join`
  refuses those names too, so give an id a prefix (`world:${id}`).

The server side of a game needs no handler to reach the room:

- The loop sends with `qd.rooms.emit(room, contract, event, payload)` (and
  `emitToUser`), from a timer or a tick, to every node's sockets in the
  room; a stream (`qd.stream(...).push`, `volatile`) carries what may be
  dropped under load, such as snapshots.
- `qd.rooms.leave(room, { userId })` (or `ctx.rooms.leave` in a handler)
  takes every socket of a player out, on every node. Each of them receives
  `qd:presence { room, users: [] }` unasked, which a client reads as "out
  of the room": it stops sending on the room's channels until a joining
  call lets it back.
- The game service's own `onRoomLeave` (`defineService(game, { onRoomLeave
})`, run by every server the service runs in) hears every socket that
  leaves (its own leave, a removal, a disconnect) once, with each room and
  `last`: true when
  the player has no socket left in the room on any node, the moment to
  send `playerLeft`. A socket that reconnects after `qd:rotate` is a new
  socket; the old one's disconnect is the player's last only when they had
  no other.

Two players of a room can also link their clients
([README: Peer links](../README.md#peer-links); the wire in
[`protocol-v5.md`](protocol-v5.md), "Peer links"). On a server created with
`peers: true`, `createPeerLink(connection, { room, to, offerer })` opens
WebRTC data channels between the two clients, or uses the server's relay
when those cannot form, with the same messages either way: `rel`, ordered
and reliable, and `fast`, unordered and never resent, for input at a tick
rate the server never handles. The server signals and relays only between
two signed-in sockets of the room, and ends a player's links when they
leave it, are taken out of it or disconnect. It never reads what a link
carries: a game treats each message as untrusted input, and checks on the
server whatever a client reports there. A link is the socket's, as a room
is: open it again after every reconnect. A test or a bench plays a link
over a bad network on its real path with `link.setLag({ ms, jitter, loss })`,
which the server never sees. The GDScript client has the same links
(`peer_link`, with `set_lag`), on the relay where Godot has no WebRTC.

A room's host can serve a contract's channels and streams itself
([README: Host mode](../README.md#host-mode); the wire in
[`protocol-v5.md`](protocol-v5.md), "Host mode"). A channel or stream
declared `serve: "host"` never reaches the server: a method makes a socket
the room's host (`ctx.rooms.setHost(room)`), the server tells the room's
sockets who it is (`qd:host`) and runs `onHostLeave` when it leaves, and
the host's client serves the members with `defineHost(contract,
{ channels, streams }).serve(connection, { room })`. A player's
`useChannel` and `useStream`, or `channelOf` and `holdStream`, reach the
room's host over a link with no change in the app; the GDScript client takes
the room as one more argument of `send_channel` and `subscribe_stream`. The
host's own page may hold a feed of its room before it calls `serve`. The
server never sees that traffic: what a host reports is one player's word.
