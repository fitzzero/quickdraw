# Deploying quickdraw

How to run a quickdraw 5.0 server as several processes (Cloud Run instances,
Kubernetes pods) behind one Valkey, what stays correct across them, what it
costs, and what happens when a node or Valkey stops answering. The behavior described
here is proved by the cluster test projects (`bun run test:cluster` in
`packages/core`, CI's `cluster` job): the end-to-end suite and the realtime,
collection and revocation tests run with every test app booted as two servers
behind a real Valkey, readers on one node and writers on the other, plus the
cluster's own tests in `packages/core/test/cluster/`.

## Several nodes behind Valkey

A node is one `createServer` process. The nodes share the database and a
Valkey (or Redis) that the Socket.IO Redis adapter runs on. Wire it with the
helper on `./server`, after creating the server:

```ts
import { setupRedisAdapter } from "@fitzzero/quickdraw-core/server";

const server = qd.createServer({ app, services, db, auth, cluster: { keyPrefix: "myapp" } });
// the adapter's key defaults to cluster.keyPrefix: its channels are this deployment's
const redis = await setupRedisAdapter(server.io, {
  host: env.VALKEY_HOST,
  port: env.VALKEY_PORT,
});

process.on("SIGTERM", async () => {
  await server.close();
  await redis.cleanup();
});
```

or pass `createAdapter(pub, sub, { key: "myapp" })` from
`@socket.io/redis-adapter` as `socket.adapter` to `createServer` (its own
default key is `"socket.io"`, so name it; an adapter an app sets later with
`io.adapter(...)` itself misses the watch on its connections described in
"When Valkey stops answering", and the room hosts the other nodes held
when the node started: "Room hosts" in "What holds across nodes"). Either
way the server finds the adapter's publishing client and keeps two kinds of
keys there:

| Key                         | What                                                                      |
| --------------------------- | ------------------------------------------------------------------------- |
| `{keyPrefix}:rev`           | The shared revision counter every node's flushes take their revision from |
| `{keyPrefix}:seen:{userId}` | When a user's last socket on any node disconnected, kept for 30 days      |

`createServer`'s `cluster` option configures them (the adapter's own key
names its pub/sub channels, not these keys; `setupRedisAdapter` takes it from
`cluster.keyPrefix` unless its own `keyPrefix` names another):

| Option      | Default                               | Meaning                                                                                                                                            |
| ----------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `client`    | the Redis adapter's publishing client | A node-redis (4 to 6) or ioredis client for the counter and last-seen times                                                                        |
| `keyPrefix` | `"quickdraw"`                         | The prefix of the keys above; also the deployment every server-to-server event carries, and `setupRedisAdapter`'s default key (a non-empty string) |
| `timeoutMs` | 1,000                                 | How long a node waits on Valkey or on the other nodes before it goes on without them (below)                                                       |

Behind another adapter (one whose client the server cannot reach, and no
`cluster.client`), revisions stay per process and the guarantees below about
the counter do not hold: a page that opens a row or a list while another node
writes it, after the row was read and before the page joined its room, misses
that write until the next change or reconnect. Give `cluster.client` a client
for the counter there.

The Valkey must allow `EVAL`/`EVALSHA` with `TIME`, `GET`, `SET`, `INCRBY`
and pub/sub. Use a single-shard instance (cluster mode disabled) or give
`cluster.client` a client that routes the counter's key, and an eviction
policy that never evicts keys without a TTL (`noeviction` or a `volatile-*`
policy; Memorystore's default `volatile-lru` is fine): the counter has none.

The counter's key must also outlive a Valkey restart or failover: turn on
persistence (RDB or AOF) or replication with automatic failover (Memorystore
for Valkey with a replica). Without it the key is lost with the instance,
and the next flush starts it again at Valkey's clock, above that node's last
revision. Since the counter keeps to the clock, that is above every revision
issued before unless Valkey's clock stepped back (a failover to a replica
whose clock runs behind); a node that had seen the key logs "The revision
counter key was lost; configure persistence or replication for it", and a
read made before the next flush claims its own clock. A subscribe running
while the key is lost may miss the frames of a flush made in between until
the row's next change.

### Deployments sharing a Valkey

Give each deployment (production, staging, a preview) its own Valkey, or its
own `cluster.keyPrefix` and adapter key. Valkey's pub/sub is shared across
its databases, so `db` separates nothing: two deployments on one Valkey whose
adapters share channels hear each other's server-to-server events.
Up to 5.1.1 every node applied them, whoever sent them: another deployment's
reloaded grants reached this deployment's sockets (a user made `Admin` on
staging was `Admin` in production until their socket reconnected), and its
disconnects, stream items, room removals and access changes acted here too.

Now every such event carries its deployment, the sender's
`cluster.keyPrefix`, and a node applies only its own deployment's. An event
of another deployment is answered, so that deployment never waits it out or
goes degraded, and ignored, with one error logged. The tags have limits:

- they separate deployments with different prefixes only: two deployments
  that both keep the default prefix are one deployment to quickdraw;
- the adapter itself still carries room broadcasts (frames, events),
  `qd:rotate`, its remote room operations (taking sockets out of a room) and
  `fetchSockets` to every node on its key, so two
  deployments that share an adapter key still reach each other's sockets:
  give each its own key;
- a node of an earlier version sends events without a deployment, which
  every node applies (it cannot tell a rolling deploy from another
  deployment that was not upgraded), and applies every event it hears:
  upgrade every deployment that shares the Valkey before relying on the
  tags.

A rolling deploy from an earlier 5.x: an event without a deployment (from a
node not replaced yet) is applied, with one warning per node. An app that
called `setupRedisAdapter` without `keyPrefix` used the `"socket.io"`
channels, and now uses its `cluster.keyPrefix`'s: old and new nodes do not
hear each other during that deploy (frames, access changes, logout
everywhere, presence). Pass `keyPrefix: "socket.io"` to `setupRedisAdapter`
for that deploy, and move to the new key in a deploy that replaces every
node at once. The counter key `{keyPrefix}:rev` does not change, so
revisions stay one order across the deploy. A node of a version before
5.1.2 never answers a presence request: while one is up, a presence read
across nodes waits for its deadline and counts the other nodes' answers, so
that node's users are missing from presence until it is replaced ("When a
node stops answering"). Behind an adapter that has no request timeout to
wait for (neither a `requestsTimeout` nor socket.io-adapter's cluster
adapter's fixed 5 s), no other node's users are counted either while it is
up. A node of a version without a stream's subscriber
count answers that request `null`, or not at all: its sockets count as 0
until it is replaced.

## What holds across nodes

- **One order of revisions.** Each flush takes its revision from the shared
  counter, in one round trip, before it reads any row (RFC 0003 section 5.3).
  Revisions from all nodes are one total order: a flush that starts after
  another one took its revision gets a greater one, whichever node runs it.
  A revision is a whole number of microseconds since the epoch (on one
  server too: `max(Date.now() * 1000, last + 1)`). The counter moves to the
  greatest of its last value plus one, Valkey's `TIME` in microseconds, and
  the node's last revision plus one: it runs ahead of Valkey's clock only
  above a million flushes a second across the cluster, so revisions stay
  comparable with `versionColumn` times (a time's milliseconds times 1,000)
  and with the clock a node falls back to.
- **Frames applied by revision, never losing a field.** Each process sends
  its flushes' frames in revision order, but frames from two nodes can reach a
  client out of order. Clients apply frames by revision, and behind a cluster
  adapter a node sends changes whole (`u` and `updated` where one server sends
  `p` and `patched`), so a frame dropped as older never takes a field with it.
  A subscriber tier that would have got an empty patch still gets nothing.
- **Frames decided at the read.** A flush takes its revision when it flushes,
  after its handler settled, so a write that committed first can flush last
  with the higher revision. Behind a cluster adapter every frame is decided by
  its row as read at flush time, after the revision was taken: a move out of a
  scope that flushes after a later move back in sends the row `updated` to the
  scope it is in again, and a delete that flushes after a later create of the
  same id sends the row (`u`), not its removal. One server decides every
  change to a column-scoped collection that is not a removal by its row as
  read too, so a late flush never sends a moved row to the scope it left; it
  keeps its cheaper rule for removals, `via` lists and entity frames, so
  there the newer write's frame can still lose to the older one's until the
  row's next write. An entity frame that waited behind a busy flush queue
  can also carry a row's values to a subscriber the later write's flush
  then revokes.
- **Reads no older than what a client holds.** A read that claims a revision
  (a subscription's rows, a collection page, `qd:col:items`, a search page, a
  row sent again after a level change) claims the counter's last revision, so
  a client holding a newer frame from another node takes the answer; when
  the counter has no key or does not answer, it claims the node's clock,
  never 0. A subscribe whose rows another node changed before it joined their
  rooms reads them again.
- **Access everywhere first.** Access changes and reloaded grants are
  broadcast to every node and answered once the node has resolved its
  subscriptions again; the flushing node sends the flush's frames only after
  every node answered. A broadcast carries the changed row's state, so a
  deleted row's subscribers on any node get its removal, and a row created
  again with a deleted row's id is authorized again before its first frame.
  The wait is bounded and fails open: see "When a node stops answering".
- **Each node reads a user's grants itself.** When a node reloads a user's
  grants (`access.refresh`, a tracked write to `auth.serviceAccessSource`),
  every other node with a socket of that user takes away at once what the
  reloaded grants lack, and calls `auth.loadServiceAccess` for the rest. So
  each node ends with the newest stored grants, whatever order the messages
  arrive in. Pass `auth.loadServiceAccess` on every node. It must read the
  database that takes the writes: no copy of it that can lag (a read
  replica), no cache, and no answer shared with a query that was already on
  its way. On a single server, too, it mustn't answer from a cache, which can
  give a grant back that was just taken away. When it fails on a node, that
  node logs an error, and its sockets of the user get no new grant until the
  grants are reloaded or the sockets reconnect. Each node tells its own pages
  (`qd:access`), right after their sockets hold the grants: of a removal, or
  when nothing changes, at once, and of a grant that is given after its read.
  A page whose grants changed while its line was down reloads its queries once
  the new socket's `qd:hello` names the new grants, spread over the reconnect
  jitter window. While 5.3 or older runs beside a newer version during a
  deploy, a page on an old node may not be told when a new node reloads the
  grants. A grant that's taken away is gone there at once, but the page can go
  on showing what it has loaded until it reconnects or loads that again.
- **Users and rooms.** `server.access.disconnectUser` (logout everywhere),
  `access.refresh`, presence (`isOnline`, `users`, `count`, `lastSeen`), app
  rooms and typed events work across nodes, also from code that is not a
  handler (`qd.rooms.emit`). A channel's
  `requires: { room }` is checked on the node the sending socket is
  connected to, against the app rooms that socket joined: a socket's rooms
  live on its node and only a call over the socket joins it, so the check
  holds with no round trip (a room the user joined from a socket on another
  node does not count, by design). A stream's `access: { room }` is checked
  the same way when a socket subscribes, and the feed is revoked on the
  socket's node when the socket leaves the room or a removal takes it out.
  `rooms.size(room)` counts the room's sockets on the node that asks, never
  another's: a game loop that runs on one node and wants every node's
  audience asks `presence.count(room)` (users, by a round trip) instead.
- **Taking a user out of a room.** `rooms.leave(room, { userId })` is
  broadcast to every node and answered, like an access change: once it
  resolves, no node has a socket of the user in the room, so they hear none
  of its events and their channel messages that require it are dropped. The
  wait is bounded and fails open the same way. Each node sends `left` for
  its own last socket of the user, so the room may hear it more than once.
- **Leave hooks.** `onRoomLeave` (each service's and the server's) runs on
  the node that held the socket. Its
  `last` (no socket of the user left in the room) is decided by asking
  every node once the socket left, as the room's `left` frame is: two
  sockets of one user leaving rooms on two nodes at the same moment can
  each still see the other, and neither is told it was the last; when the
  nodes cannot be asked, `last` is true. For a removal each node reports its
  own last socket as last, without asking.
- **What a service opens.** Each node runs each service's `onStart`, and has
  what it opened to itself: a board in one node's memory is not the board of
  another. `onDisconnectUser` runs on every node whenever `disconnectUser` is
  called on one, also where the user has no socket.
- **Stream seeds.** A push to a stream that keeps a `seed` goes to every node
  (one publish, as a room broadcast costs), and each node keeps its own seed
  in memory and sends the items to its own subscribers, so no subscriber gets
  an item twice. A seed holds only what was pushed while its node was up: a
  node started after the pushes (a scale-out, a rolling deploy) answers a new
  subscriber with an empty seed, or a shorter one, until the next pushes. A
  stream whose service computes its seed (`streams: { <name>: { seed } }`)
  has no such gap: each subscribe calls the app's function on the node it
  arrives at, so that function must read state every node can see (the
  database, a shared store), not one node's memory. An item another node
  pushed around the moment of subscribing may then arrive both in the seed
  and as a frame: make such items idempotent (a tick, an id).
- **Volatile streams.** A push to a `volatile` stream goes to every node the
  same way, with a seed or without, and each node sends the items to its
  own subscribers, skipping a socket while 64 relay messages and volatile
  frames sent to it wait on its connection: only the node that holds a
  socket knows its backlog. A node of an earlier version, during a rolling
  deploy, still sends through the adapter's room broadcast with Socket.IO's
  volatile flag, which drops an item whenever a write to the socket is in
  flight. Both kinds of push go as a server-side event, which the Redis
  adapter sends as JSON: on a server that sends binary (`binary: true`),
  each binary value of the items goes beside them, in base64, and every
  node of this version puts it back, so its subscribers and its seed get it
  as binary. During a rolling deploy a node of an earlier version does
  not: it reads `null` where each binary value was in a push from a node of
  this version, sends that `null` to its subscribers and keeps it in its
  seed, until it runs this version too. (From a seeded stream's push it
  used to read the JSON form, `{ type: "Buffer", data: [...] }` for a
  `Buffer`; a volatile stream's items reached it through the room
  broadcast.)
- **Room hosts.** Every node knows each app room's host (host mode,
  `ctx.rooms.setHost`): each change goes to every node, and a node that
  starts asks the others for the hosts their sockets are, wired with
  `socket.adapter` or with `setupRedisAdapter`. The Redis adapter counts the
  nodes it waits for when asked, so the node asks once the adapter's
  subscribing connection answered a PING sent after its subscriptions; with
  an adapter that has no such client it asks again `cluster.timeoutMs` after
  the first answer. While one node does not answer, the node takes the
  hosts of the nodes that did ("When a node stops answering"). A node that
  dies without closing its sockets leaves the hosts it held recorded on the
  others until each room's host is set or cleared again.
- **Collections.** A removal a write cannot address to a scope (a
  `ctx.touch(..., { removed: true })`, junction rows a cascade removed
  without their entry's tracked delete) is broadcast, so every node's
  subscribed scopes get it, except the scope the row is in again when the
  flushing node reads it; no resume buffer keeps it, and no scope of the
  collection resumes across it, on any node. A tracked delete of a `via`
  entry reads its links first, so it reaches only the scopes it was linked
  to; a link another unit commits between that read and the delete is
  removed by the delete's cascade unread, and its scope keeps the entry
  until it is read again.

## What it costs

Behind a cluster adapter, measured by the cluster budgets
(`packages/core/test/e2e/__budgets__/budgets.cluster.ts.json`: both nodes'
statements and bytes) and the split end-to-end suite:

- every flush: one Valkey round trip (the counter script) before its first
  read;
- every subscription read: one `GET`, two for `qd:sub` and `qd:col:sub`
  (before the read, and after the join), and a second read of its rows when
  any node took a revision meanwhile;
- a node reads every touched row and scope for its frames, since other nodes'
  rooms are invisible to it: "one update with one subscriber" costs 9
  statements on two nodes against 8 on one; deleted rows and rows that left
  a collection are read too (one statement per service and collection of a
  flush that only removes);
- changes go out whole: that step sends 400 bytes against 268;
- a flush checks each self scope it names (`scopeAccess: "self"` on a
  service with a policy) with one batched `levelsFor` for the scope's user,
  16 scopes at a time: every such scope, since rooms are invisible, where
  one server checks only the scopes subscribed on it, and none whose frame
  holds removals alone. A node without the user's socket decides for a
  principal that holds the user id only: no grants, kind, claims or app
  fields, so a row the user reads only through a service-wide grant goes
  out `removed`, and a `resolver` policy must cope with such a principal;
- a flush that changes access waits for every node's answer: a few Valkey
  round trips and the slowest node's re-resolution, at most
  `cluster.timeoutMs`. The wait is in line with the node's flushes, which run
  one after another: every flush behind it waits too;
- reloaded grants cost one `auth.loadServiceAccess` more on each node that
  has a socket of the user. A grant that is taken away is answered before
  that read. One that is given is answered after it, so a slow read holds up
  the writer too, up to `cluster.timeoutMs`; the writer then logs that a node
  did not answer ("When a node stops answering"). One that is given also has
  that node resolve the user's subscriptions twice, before the read and after
  it. The user's pages there hear of it once (`qd:access`), after the read;
- a collection resume (`qd:col:sub` with `since`) always reads a page, and
  "not modified" comes from `versionColumn` only: a process's change log and
  delta buffer see its own flushes;
- presence across nodes (`users` and `count`, `isOnline` for a user with no
  socket on the node that asks, a joining socket's list, and the `left` of
  a user's last socket on a node) is one request to the other nodes,
  `quickdraw:presence`, each answering with the user ids of its records (or
  whether it holds a socket of the user). Concurrent reads of one room, or
  of one user, share it: one request in flight, and one more for every read
  that arrives meanwhile. Before 5.1 each read had every node send every
  socket in the room, handshake headers and cookies included (about
  15.6 KB a socket), to every node (the 5.1 audit's RT-5);
- a stream's subscriber count (`qd.stream(...).subscribers(scope)`) is one
  request on the same event, each node answering with how many of its
  sockets are in the feed's room: a number per node, never a socket.
  Concurrent counts of one feed share it, as presence's reads do;
- the first presence read, count and access change after a node's start wait
  until the node's own subscription reached Valkey, usually one round trip and
  at most `cluster.timeoutMs`: the Redis adapter counts the nodes it waits for
  there, and would miss one before that. With three nodes or more the first
  access change can wait twice, for its own subscription and then for the
  other nodes' answers, each at most `cluster.timeoutMs`. With a cluster
  client (ioredis's
  `Cluster`, node-redis's `createCluster`) or another adapter nothing is
  waited for, so a count right after the start can miss a node;
- a node that runs alone behind the adapter pays one more publish for each
  access change, which no other node hears, and does not wait for it.

## When a node stops answering

A node that stays subscribed in Valkey but does not answer (a frozen or
CPU-starved instance, one killed before Valkey dropped its connection, a
version that does not know the event) would put `cluster.timeoutMs` on every
flush of the other nodes that changes access, and on every flush behind it.
So the first broadcast a node does not answer in time puts the flushing node
in a degraded mode, logged once at error ("A node did not answer a broadcast
in time; this node sends access changes without waiting for the other nodes
until every node answers a probe"): its access changes and reloaded grants
go out without waiting, and it broadcasts a probe every second until every
node answers one, which ends the mode (logged once at info, "Every node
answers broadcasts again; access changes wait for them again").

Not waiting is the same trade-off a timed-out wait makes: the flush's frames
go out, and a node that has not applied the change yet still has the sockets
it revoked in their rooms, so they can receive frames the change should have
kept from them (a field above their new level, a row they lost) until that
node applies it. Live frames are fail-open across nodes for that long; calls
and subscription reads are always authorized on the node that serves them.

Presence reads, a stream's subscriber count and a starting node's ask for
the room hosts keep the answers that came. Socket.IO hands a request's
answers over together: while one node does not answer, the other nodes'
answers arrive only with the adapter's own request timeout, which hands
over those that came. So such a request waits for that timeout plus
250 ms, and counts what came: the silent node's users, sockets and hosts
are missing, the other nodes' are not, and nothing throws.

- `setupRedisAdapter` builds its adapter with `requestsTimeout` set to
  `cluster.timeoutMs` (its `requestsTimeout` option sets another), so a read
  in a degraded cluster takes about `cluster.timeoutMs`.
- An adapter the app built itself (`socket.adapter`, or `io.adapter(...)`)
  keeps its own `requestsTimeout`, which quickdraw never changes. The Redis
  adapter's default, 5,000 ms, makes such a read take about 5.25 s; lower it
  (`createAdapter(pub, sub, { key, requestsTimeout: 1000 })`) for faster
  answers in a degraded cluster. It also bounds the app's own
  `fetchSockets`.
- An adapter built on socket.io-adapter's cluster adapter (the sharded
  Redis, streams, Postgres and Mongo adapters) exposes no `requestsTimeout`:
  it times requests out after a fixed 5 s and hands over what came then, so
  such a read takes about 5.25 s.
- Any other adapter with no `requestsTimeout` is waited `cluster.timeoutMs`,
  and a request that one node leaves unanswered then counts no other
  node's answers.

Each logs a warning saying how many nodes answered ("A node did not answer
a presence request in time: 1 other node answered ...", and the same for "a
stream's subscriber count"), at most once every 10 minutes for each. A job
that skips idle work counts again on its next round, and the sockets of a
node that stopped answering get nothing on time anyway.

Presence no longer reads every node's sockets (`fetchSockets`) after a
request goes unanswered, as 5.1.2 and 5.1.3 did for 30 s at a time: that
read waited for every node too, so while a node stayed frozen every
presence read threw after the adapter's timeout. During a rolling deploy
from 5.1.1 or earlier, whose nodes never answer a presence request, the
users on those nodes are missing from presence until they are replaced.

## When Valkey stops answering

- **Frames.** A node's frames to its own sockets go out at once: while its
  connection to Valkey is down, no step of a flush waits on Valkey (the
  counter and the access broadcasts skip it). The adapter cannot reach the
  other nodes meanwhile: what a node publishes waits in its client's queue,
  and is dropped once the client gives up on it (node-redis 5 and later:
  after its command timeout, 5 seconds by default), logged once per outage
  ("Valkey did not take a message for the other nodes in time; ..."), never
  left as an unhandled rejection.
- **Catching up.** Valkey keeps no messages for a subscriber that is away:
  what other nodes published while a node's subscription was down never
  reaches its sockets. So when that subscription is back, the node sends its
  own clients `qd:rotate` with a 2-second window ("This node's Valkey
  subscription is back; its clients reconnect to catch up on what it
  missed"): each reconnects at a random moment within it and subscribes
  again with the revisions it holds, and behind a cluster that always reads
  (a collection resume reads a page), so it ends at the current rows. Every
  node whose subscription dropped does the same, so after a Valkey restart
  every client catches up.
- **Revisions.** A node takes revisions from its own clock in microseconds,
  never below one it issued, and logs one error per outage ("The shared
  revision counter did not answer; this node takes revisions from its own
  clock until it does"). Its reads claim the clock too, never a revision
  older than it (`max(now, its last revision)`). While degraded no flush or
  read sends a counter command or waits for one: once a second, while the
  client is connected, one `GET` goes out in the background, and the first
  that answers ends the outage ("The shared revision counter answers
  again"). A Valkey that stops answering without the connection closing
  costs one `cluster.timeoutMs` wait, on the flush that finds out. Until the
  counter answers, the node's revisions compare with other nodes' within the
  skew between its clock and Valkey's.
- **Access and presence.** While the node's connection is down, its access
  changes are broadcast without waiting (they wait in the client's queue).
  A presence read across nodes waits for its deadline (the adapter's
  `requestsTimeout` plus 250 ms, or `cluster.timeoutMs`): the adapter asks
  Valkey how many nodes there are before it arms its own timeout, so with
  Valkey down nothing comes back, and the read answers with this node's
  own users once its deadline passed. `lastSeen` answers from the node's
  own records.
- **Only a node's own subscription is away.** The Redis adapter holds two
  connections, and the one that listens can drop while the one that publishes
  is up. The node's access changes, reloaded grants and removals from a room
  still reach every other node. With two nodes they go out without waiting.
  With three or more the first one waits `cluster.timeoutMs`, because the
  answers come over the connection that is away. The node then logs "A node
  did not answer a broadcast in time; ..." and stops waiting ("When a node
  stops answering") until its subscription is back and every node answers.
  If the subscription comes back meanwhile, the wait can end one answer
  early, and a slower node passes updates on until it has applied the change.
  Sent without waiting, a change does not keep back the updates sent with it:
  an update written in the same call does reach a person that call removed,
  and what is sent while Valkey hangs arrives together with the change. Later
  updates do not reach them. Until the subscription is back, presence reads
  and counts on that node hold its own users and sockets only.

## When the database goes silent

A database that is down refuses a query at once. But a line to it can also go
dead without anybody saying so, for example when a proxy in between drops it.
With a pool of an app's own, a request then waits for ever, or somebody hears
that something is stored, and it never was. `openDatabase` from
`@fitzzero/quickdraw-core/prisma/postgres` rules both out: a query fails after
its limit, and new connections work as soon as the database does, without a
restart. `packages/core/src/prisma/postgres/silent.test.ts` has each case.

| What happened                                      | What the app's code gets                                    | `isUnknownOutcome(error)` |
| -------------------------------------------------- | ----------------------------------------------------------- | ------------------------- |
| No answer within the limit, to a write or COMMIT   | `QuickdrawError("TIMEOUT", "The database gave no answer")`  | `true`                    |
| No answer within the limit, to a read              | the same                                                    | `false`                   |
| The line broke while a write or a COMMIT waited    | the same                                                    | `true`                    |
| The line broke while a read waited                 | Prisma's error. A page hears `INTERNAL`, and asks once more | `false`                   |
| The line broke in a transaction, before its COMMIT | Prisma's error, and nothing is stored                       | `false`                   |
| There was no connection, so nothing was sent       | an error, often `No connection to the database: …`          | `false`                   |
| The database said no                               | Prisma's error, such as `P2002` (`isTaken`)                 | `false`                   |

The `cause` of a `TIMEOUT` is the error it came from: Prisma's, which names the
call, or after a COMMIT what `pg` said. The log always has what `pg` said.

**A write that got no answer may be stored all the same.** `isUnknownOutcome` from
`@fitzzero/quickdraw-core/prisma` tells, also when the app has put an error of its
own around it (`cause`). With `TIMEOUT` alone nobody can tell: a read says that
too, and so does a call that only ran too long. It's `false` for a write in a
transaction that never got to its COMMIT, since that one isn't stored. When the
line breaks there, the app gets Prisma's error, as after a read. It's `false`, too,
for the COMMIT of a transaction that wrote nothing. Of a `db.$transaction([...])`
nobody can always tell how far it got. So with a write in it, it's `true` whichever
of its statements says `TIMEOUT`, and `false` when it only reads.

A statement counts as a read when it begins with `SELECT`. So a raw `SELECT`
that calls a function which writes says nothing of `TIMEOUT` when its line
breaks, nor does the COMMIT of a transaction with nothing but that: write
`/* writes */ SELECT ...` there. That helps with every driver, in a `$queryRaw` by
itself, in a `db.$transaction(async (tx) => ...)` and in a `db.$transaction([...])`.

### A write that got no answer

Ada sends a message. The database stores it, and its answer gets lost. Ada hears
`TIMEOUT`, and her page keeps the message as one that it isn't sure of, loads the
list once more, and sees it. Everybody else gets it as well, because **the server
looks for the row by itself,** and tells of it like of any other write. When it
isn't stored, nobody hears anything, and Ada's page takes the message off.

So this is what an app does, and what it leaves alone:

- **Let the error go on to the caller.** The page waits and looks by itself.
- **Don't look for the row, and don't touch it.** The server does that.
- **Do it again only when the second time can do no harm.** To take somebody out
  can't, and to set a value can't. To count up can: twice 1 is 2. A create can:
  it's there twice, unless the page has made its id (`newId()`). Then the second
  one says `CONFLICT`. That means "it's there", and by now everybody has it. So
  what must not be there twice gets an id that the page makes.

A transaction is stored as a whole or not at all, so one row speaks for all of it.
When it takes something from somebody, it's the row that says so (next section).
Otherwise it's the first of these that there is:

| What the write did to the row                                      | It's stored                                                                                          |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Created it                                                         | When it's there                                                                                      |
| Deleted it                                                         | When it's gone                                                                                       |
| Changed numbers, dates, `true` or `false`, `null`, or short texts  | When it holds the new values, and it's known that it didn't before, or that nothing else was written |
| Only counted, as `{ increment: 1 }` does                           | Nobody can say. Pages get the row as it is, and again when that number changes                       |
| Only JSON or texts of more than 200 characters, an upsert, a touch | Nobody can say. Pages get the row as it is, and once more after 30 seconds                           |

- **New values prove nothing when nobody knows the old ones.** A form that sends
  all of its fields sets the title to what it was. So when the write also changed
  JSON, a long text, a counter or another row, pages get the row as it is, and
  again when the counter changes, or else once more after 30 seconds. It's certain
  when the server has read another value in one of these columns before. A column
  that keeps less than it's given proves nothing when it held the same before: one
  for a day, after another hour of that day.
- **Nobody can find** a create without an id of its own that is in no
  transaction, an `updateMany` in none that sets no column which a list or an
  access policy hangs on (unless its `where` names the ids), an `update` in none
  that sets the very key it finds its row by to `null`, raw SQL, and a table
  without an `id`. Those who have the list open see such a write when something
  else changes that row, or when they load the page anew.
- **It costs nothing as long as the database answers.** A write that takes longer
  than a second costs a small read every 2 seconds, and a warning in the log.
- **The server never does a write again by itself.** Whether twice does no harm,
  only the app knows.

### Whoever loses something by such a write

Ada takes Ben out of a chat. The database stores it, and its answer gets lost.
The app's code hears an error, and nothing runs that it does after a commit. The
server finds out by itself, as for every write, and here it matters most, or Ben
would go on reading:

1. **It looks for the row at once,** before any later live update leaves. When
   it's stored, everybody hears of it as always, and Ben is out first. Then Ben's
   connections are closed. A page whose connection was closed comes back by
   itself, with what it may read then. When it isn't stored, Ben goes on reading,
   and nobody notices anything.
2. **When the database says nothing for a second,** Ben's connections are closed
   on every server. The pages say that they're reconnecting, keep what they show,
   and get in once the database answers. Nobody else's page connects anew.
3. **It looks again** every 2 to 5 seconds until it knows. A COMMIT that was held
   up on the line can arrive late, so it goes on for 2 minutes after the
   database's first answer.

So this is what Ben can still read, and for how long:

| What happened                                          | What                                                                   | How long                                         |
| ------------------------------------------------------ | ---------------------------------------------------------------------- | ------------------------------------------------ |
| The line breaks, and others work                       | New messages                                                           | Milliseconds                                     |
| One line goes silent without an error, and others work | New messages                                                           | About 1 second                                   |
| The whole database is silent                           | Presence, streams and room events. Nobody can store a new message then | About 2 seconds                                  |
| The COMMIT was held up, and arrives later              | New messages. Until it arrives, Ben is a member                        | Up to 2 seconds after it has arrived             |
| Nobody can say whom the write concerns                 | The same while the database is silent, and new messages after that     | Up to 5 seconds after the database answers again |

With several servers, what another one sends in that time reaches Ben too. After
any removal it's the same, for some milliseconds.

- **Whom it concerns** the write itself says: whose membership row is deleted,
  moved, or gives a lower level, to whom the column of `owner` or the list of
  `jsonAcl` gives less than before, whose service-wide grants are written, and
  whose own row is deleted. After a write to somebody's grants their pages connect
  anew in any case, because nobody has read what was there before. The same goes
  for a new role in a table that a `resolver` reads: only the app knows which of
  its roles gives more.
- **Nobody can say** after a `ctx.touch`, when any other row is deleted, or when a
  column changes that `inherit` or a `resolver` reads. No connection is closed
  then. Once the write is found, everybody's access is checked, as after any write.
- **What an app does by hand after a commit doesn't run** when the answer gets
  lost: `ctx.rooms.leave`, `disconnectUser`, the admin kit's `onCommitted`. For
  the people named their closed connection makes up for it. Anything else that has
  to happen belongs in a `finally`.
- **An app with a driver of its own** says once after which errors a write may be
  stored that isn't in a transaction, or a whole `db.$transaction([...])`:
  `trackPrisma(client, { isUnknownOutcome: (error) => ... })`. With `openDatabase`
  there is nothing to say, and about the COMMIT of
  `db.$transaction(async (tx) => ...)` there never is: after any error that isn't a
  refusal, the server looks.
- **The log has two lines for each outage,** not two for each write: "The database
  gave no answer to ...", and "Nothing is in doubt any more. ..." with how many
  writes were stored. An error "Nobody can find out whether ... is stored" is about
  a row that can't be read at all, for example since `ctx.touch` got something that
  is no id there. Nobody looks for that write again.

### Settings

An option of `openDatabase` goes before its variable.

| Variable              | Option      | Default                       | What it is                                                         |
| --------------------- | ----------- | ----------------------------- | ------------------------------------------------------------------ |
| `DATABASE_URL`        | `url`       | none                          | The database's address, read when it first opens                   |
| `DB_QUERY_TIMEOUT_MS` | `limitMs`   | `20000`                       | How long one query may take, from `1000` to `3600000` milliseconds |
| `DB_POOL_MAX`         | `max`       | `20`                          | The most connections of one process                                |
| `DB_POOL_MIN`         | `min`       | `5`, or `DB_POOL_MAX` if less | How many stay open without work                                    |
|                       | `connectMs` | `10000`                       | How long a request waits for a connection, in milliseconds         |

Ask `problem()` before the server listens: it says what is wrong with them as a
sentence, or `null`. Otherwise the first query says it. `pg` would take a limit
that it can't read for no limit.

- **The limit has to fit the app's longest query.** A transaction with
  `timeout: 20_000` can need all of that for one query. A caller hears `TIMEOUT`
  after 30 seconds by default, so more helps nobody who waits. A transaction
  whose query and ROLLBACK both get no answer takes twice the limit.
- **With less, a slow query fails too,** also when the database is well. A
  transaction that rests for longer than the limit is ended by the database.
- **It needs PostgreSQL 12, `pg` 8.21, `@prisma/client` 7.8 and
  `@prisma/adapter-pg` 7, or newer.** An older client refuses
  `queryPlanCacheMaxSize`, one of the options that it is made with.
  An older PostgreSQL doesn't know `tcp_user_timeout`, and then there is no
  connection at all. An older `pg` is refused with a sentence, and so are two
  copies of `pg`, one for the app and one for the adapter.
- **Behind a pooler in transaction mode,** such as PgBouncer, the settings below
  land on a connection that others get next, and a query of the app may run on
  one without them. Then rows can stay locked after a silence. Set the limit for
  the role there: `ALTER ROLE app SET idle_in_transaction_session_timeout = '20s'`.
- **The log says why there was no answer,** on stderr, once a minute for each
  reason: `[PG] The database gave no answer: Query read timeout` after a silence,
  or what broke the line. `NODE_ENV=development` adds Prisma's warnings, and
  `PRISMA_LOG_QUERIES=true` each statement there.
- **A script calls `close()` in the end,** or it doesn't end: some connections
  stay open. Migrations have no limit, because Prisma's own program runs them.

### Why `query_timeout` alone loses data

When a query and the ROLLBACK after it both get no answer, Prisma's adapter
gives the connection back without an error, and its transaction is still open.
The next write lands in there, its caller hears that it's stored, and nobody
ever commits it. So these belong together, and a pool of an app's own needs all
of them:

- **A connection that comes back with something open is ended**
  (`getTransactionStatus()` isn't `"I"`).
- **`idle_in_transaction_session_timeout`:** the database doesn't hear that a
  line is dead, and would keep the rows locked that the transaction has written.
- **`tcp_keepalives_*` and `tcp_user_timeout`, for the database's side.** It
  keeps a dead connection for two hours otherwise, and has no room for new ones
  after a few silences. With them it lets go after a minute of one that rests.
  One that works on something, or waits for a lock, notices later. A proxy that
  answers for the dead side hides it from the database: `idle_session_timeout`
  helps there (PostgreSQL 14), or `pg_terminate_backend`.
- **`statement_timeout`, a moment after our own limit.** The database stops a
  query that we have given up, or each new try would add one more. It has to come
  second: its own word is an error like any other, after which a page asks the
  same slow read once more. Not alone, since in a silence its word doesn't arrive.
- **The other connections that have rested since then go too.** Each would cost
  another request its time. Their sockets are destroyed, since a goodbye never
  gets an answer.

## The settings of an app

What an app of `defineApp`'s (README, "An app in one file") reads from its
environment. It looks at all of them as it starts, and says everything that is
wrong at once, a line for each: `<what is wrong> — refusing to start`. Then it ends
with 1.

"Elsewhere" is any `NODE_ENV` but `development` and `test`: `production`, `staging`,
and none at all.

| Setting                                                                                    | What it is                                                                                                                                                                                                                                                                               | The server doesn't start                                                                                                              |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                                                                 | `development` and `test` have what makes a developer's life easy: fallbacks for some of these, and the sign-ins for development                                                                                                                                                          |                                                                                                                                       |
| `DATABASE_URL`                                                                             | The database's address                                                                                                                                                                                                                                                                   | without it, elsewhere                                                                                                                 |
| `DB_QUERY_TIMEOUT_MS`, `DB_POOL_MAX`, `DB_POOL_MIN`                                        | The line to it (above)                                                                                                                                                                                                                                                                   | when `problem()` of the database has a sentence                                                                                       |
| `JWT_SECRET`                                                                               | Signs the sessions. A fixed one stands in for it in development and in tests                                                                                                                                                                                                             | without it, elsewhere; with fewer than 32 characters                                                                                  |
| `ENCRYPTION_KEY`                                                                           | Encrypts what the sign-in providers hand out, as it's stored in `Account` (or where the app's own `onLogin` calls `encrypt`)                                                                                                                                                             | without it, elsewhere; when it isn't 64 hexadecimal digits                                                                            |
| `CLIENT_URL`                                                                               | The web app's address: where a sign-in returns, and the first page that may ask. Default: `http://localhost:3000`                                                                                                                                                                        | without it, elsewhere; when it's no web address                                                                                       |
| `EXTRA_ALLOWED_ORIGINS`                                                                    | The web app's other addresses, with commas between them. In development and in tests any port of localhost may ask too                                                                                                                                                                   | when one of them is no web address                                                                                                    |
| `API_URL`                                                                                  | The server's public address: Google and the others send people back there. Default: `http://localhost:<port>`                                                                                                                                                                            | without it, elsewhere, and in development too when a web app is on another machine; when it's no web address                          |
| `BACKEND_PORT`, else `PORT`                                                                | The port. Default: 4000                                                                                                                                                                                                                                                                  | when it's no number from 0 to 65535                                                                                                   |
| `SERVER_IP`                                                                                | What the log calls this machine when it says where the server runs. Default: `localhost`                                                                                                                                                                                                 |                                                                                                                                       |
| `TRUST_PROXY`                                                                              | How many proxies stand in front, `0` or `false` for none ("Behind a proxy", below). Default: 1 in production and behind an `https:` `API_URL`, else none                                                                                                                                 | when it's no number, and with `true` most of all: anybody could then name an address of their own and walk past every limit           |
| `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, the same with `DISCORD_` and with `GITHUB_` | The keys of a sign-in that the app names. One without them isn't offered                                                                                                                                                                                                                 | when one of the two is missing; when all of them are and the app has no other way to sign in. `"demo"` is no way to sign in elsewhere |
| `SERVICE_DEFAULT_ACCESS`                                                                   | What everybody who signs in may do: `taskService:Read,labelService:Read`. The grants on somebody's row go over it. An app's own `grants` begin with it (`defaultServiceAccess()`)                                                                                                        | when it gives more than `Read`, elsewhere                                                                                             |
| `ADMIN_EMAILS`                                                                             | The first administrators' addresses, with commas between them: Admin in every service for whoever signs in with one that their provider has verified. It's stored on their row (`User.serviceAccess`), so to take an address out takes nothing back. An app's own `grants` don't read it |                                                                                                                                       |
| `ENABLE_MOCK_OAUTH`                                                                        | `true`: the sign-in `"demo"`, as anybody it shows: the first twenty users, or `signIn.demoUsers`                                                                                                                                                                                         | with it, elsewhere                                                                                                                    |
| `ENABLE_DEV_CREDENTIALS`                                                                   | `true`: a socket is whom it says by a user id alone, anybody in the table `User` (or whom `signIn.devCredentials` says)                                                                                                                                                                  | with it, elsewhere                                                                                                                    |
| `COOKIE_DOMAIN`                                                                            | The domain whose hosts share the session's cookie. Default: this host alone                                                                                                                                                                                                              |                                                                                                                                       |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT`                                | The keys of the app's notifications, and an address of whoever runs it (README, "Push kit"). Only an app with a push service reads them. Without all three nobody gets any, and with one or two of them the server doesn't start                                                         |
| `LOG_LEVEL`                                                                                | `debug`, `info`, `warn` or `error`: the lowest that `createServerLogger()` writes. Default: `info`, and `warn` in `startMcp`                                                                                                                                                             |                                                                                                                                       |
| `BUILD_VERSION`                                                                            | What `/api`, the traces and an agent say that runs here. A deploy sets it to its commit                                                                                                                                                                                                  |                                                                                                                                       |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                                                              | Where the traces go. Without it there are none                                                                                                                                                                                                                                           | when it's no `http:` or `https:` address; when a package that traces need isn't installed                                             |
| `OTEL_TRACES_SAMPLER_ARG`                                                                  | The share of traces to keep. Default: all of them in development and in tests, a tenth elsewhere                                                                                                                                                                                         | when it's no number from 0 to 1, once there are traces                                                                                |
| `OTEL_SERVICE_NAME`                                                                        | What the app is called in its traces. Default: its `name`                                                                                                                                                                                                                                |                                                                                                                                       |
| `DOTENV_CONFIG_PATH`                                                                       | The one file with settings, in the place of `envFiles`                                                                                                                                                                                                                                   |                                                                                                                                       |
| `MCP_USER_ID`                                                                              | The person an agent acts for (`startMcp`). Without it nobody                                                                                                                                                                                                                             |                                                                                                                                       |
| the app's own                                                                              |                                                                                                                                                                                                                                                                                          | when one of its `problems` has a sentence                                                                                             |

- **The tables of the sign-in come after the settings.** An app that leaves its sign-in to
  quickdraw doesn't start either when its Prisma schema lacks `User`, `Account`,
  `Session`, a column or a key of them, and says each thing that is missing (README, "Who
  signs in"). Migrate the database before the new server starts, as ever: the server
  reads its own schema for that, and not the database's. A push service asks the same of
  `PushSubscription`, as it starts.
- **Node reads the files with settings** (`envFiles`), and what is set already stays.
  It ends a value at the next quotation mark, also behind a backslash: `"a \" b"`
  is `a \`, where `dotenv` has `a \" b`. Quote such a value with the other kind,
  `'a " b'`.
- **`startMcp` asks less,** since no page is connected to it: `SERVICE_DEFAULT_ACCESS`,
  and the database's. Its `LOG_LEVEL` comes from the environment alone, and never from
  a file, which means the server's.
- **Whoever reads a setting as a module is loaded reads it before the files.** Read
  it in a function, as `apiUrl()`, `jwtSecretFromEnv()` and the others from
  `@fitzzero/quickdraw-core/server/app` do.
- **The end has to fit into what the platform gives.** Cloud Run ends a process ten
  seconds after `SIGTERM`. `server: { shutdownTimeoutMs: 6_000 }` limits what the
  services and the server take, and the last traces take up to three more.

## Cloud Run

- **WebSocket only, or session affinity.** Connect clients with
  `transports: ["websocket"]`; long polling sends a client's requests to
  whichever instance, so it needs the service's session affinity.
- **Connection lifetime.** Cloud Run ends a request, a WebSocket included, at
  the service's request timeout (at most 60 minutes). Call
  `server.rotate({ withinMs })` before it, for example every 50 minutes with a
  window of a few minutes: clients reconnect spread over the window instead of
  all at once, and resume by revision.
- **CPU between requests.** Sockets and flushes run outside requests: use
  instance-based billing (CPU always allocated) and keep a minimum instance.
- **Memorystore for Valkey.** Reach it over Direct VPC egress or a connector,
  on a single-shard instance (or `cluster.client`, above).
- **Observability.** Turn on `callStats: true`, which logs the p50 and p95 of
  the 40 busiest methods once a minute (with more methods, set
  `callStats: { top }` above their number; `quickdraw-stats` adds up a day of
  every instance), `stallWatchdog: true`, `tracing: otelTracing({ tracer })`,
  which shows a call together with its queries once the app registers
  `@prisma/instrumentation`, `onCall: otelOnCall({ meter })`,
  `onCollectionRead: otelOnCollectionRead({ meter })` and
  `onFlush: otelOnFlush({ meter })` (README, "Observability"; collection
  reads and live updates never reach `onCall`): a node whose event loop
  stalls delays every node's access changes.
- **Shutdown.** An app of `defineApp`'s ends by itself, in the right order. By hand:
  on `SIGTERM`, `await server.close()`, then close the Valkey
  clients (`redis.cleanup()`). What the services hold in memory comes first:
  `close()` calls the functions their `onStart` gave back, and waits for them.
  Cloud Run ends the process ten seconds after `SIGTERM`, whatever still runs,
  so set `shutdownTimeoutMs` below that (8,000, say): it limits all of
  `close()`, and its default is 10,000. `close()` then disconnects the node's
  own sockets, while its adapter still reaches the other nodes, so their rooms
  hear `left`; it waits for that presence work (at most `cluster.timeoutMs`),
  for the calls still running and their flushes, and takes milliseconds when
  the other nodes answer.

## Behind a proxy, in production or not

A hosted development or staging instance behind a TLS tunnel or a load
balancer is behind a proxy as much as production is (the template's QA,
findings F9.3 and F10.4). Three settings follow the proxy, not `NODE_ENV`. An app
of `defineApp`'s has them from `TRUST_PROXY` and `API_URL` ("The settings of an
app"):

- **`trust proxy`.** Express reads the client's address from
  `X-Forwarded-For` only when told to trust the proxy, and the rate
  limiters (the auth routes', `createCallLimiter`) count by that address.
  Behind a proxy without it, every visitor shares one limit and
  express-rate-limit logs `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR`; with it and
  no proxy, a client picks its own address. Set it from the deployment, as
  the number of proxies in front: `app.set("trust proxy",
Number(process.env.TRUST_PROXY ?? 0))`, with `TRUST_PROXY=1` behind one.
- **`publicUrl`.** The auth routes build every provider redirect from it,
  so it is the API's public URL (`https://api-dev.example.com`) on every
  deployment, never a fallback of `http://localhost:<port>`. A loopback
  `publicUrl` warns when the routes are made for pages on another machine,
  and logs an error naming the host the first request arrives for.
- **The cookie's name follows HTTPS.** The routes and the transports name
  the session cookie `__Host-session` on a request over HTTPS and `session`
  over plain HTTP, and know a request came over HTTPS from `req.secure`
  (which Express sets from `X-Forwarded-Proto` only with `trust proxy`), an
  `X-Forwarded-Proto: https` header, or an `https:` `Origin`. A proxy that
  ends TLS must send `X-Forwarded-Proto`, or the API sets a cookie the
  next request does not read.

## Production checklist

What every deployed process needs, whatever its size (the 5.1 audit's
CLIENT-8 and TRANSPORT-2). Each item is a default an app inherits or a
setting no default can make for it. An app of `defineApp`'s has CORS, the limits
for its callers and the log right by itself, and doesn't start when one of the
first four is wrong.

- **`NODE_ENV=production`** on every deployed process, staging included. It
  turns off the development warnings and the console logger's `debug`, makes
  the auth routes' cookies `Secure`, and keeps the development sign-ins off:
  the mock OAuth provider and `socketAuth({ devCredentials })` run only when
  `NODE_ENV` is `development` or `test` (an unset `NODE_ENV` is neither).
- **The development sign-in switches stay off.** Leave the switches an app
  reads for them (the template's `ENABLE_MOCK_OAUTH` and
  `ENABLE_DEV_CREDENTIALS`) unset in every deployed environment, and out of
  committed env files: both sign anyone in as any user. The mock logs a
  warning when it mounts, and an error when it is switched on under another
  `NODE_ENV`; `socketAuth` throws at startup when given `devCredentials`
  under another `NODE_ENV`.
- **The database's line has a limit.** Open it with `openDatabase`, and refuse to
  start when its `problem()` has a sentence ("When the database goes silent").
- **`JWT_SECRET`**: at least 32 random characters (the auth routes refuse a
  shorter one), from the platform's secret store, one per deployment.
  Rotating it signs everyone out.
- **HTTPS and `wss:` only.** The proxy that ends TLS sends
  `X-Forwarded-Proto`, `publicUrl` is an `https:` URL, and the session
  cookie is then `__Host-session` ("Behind a proxy, in production or not").
- **CORS for every route the web app calls.** `createServer({ cors })`
  covers Socket.IO only. The auth routes and the app's REST routes need
  `app.use(cors({ origin: allowedOrigins, credentials: true }))` with
  explicit origins from the environment, never `origin: true` or `"*"` with
  credentials. Give the same list to `createAuthRoutes` and `socketAuth`;
  `requireSession` and `optionalSession` take it from the same `sessions`
  object, or from `allowedOrigins` of their own. A route that serves
  bearer tokens (a CLI, a preview) to browsers that may also hold the
  session cookie sets `tokenPrecedence: "bearer-first"`, so the token
  decides alone and a bad one is refused (no session, under
  `optionalSession`), never replaced by the cookie's user.
- **MCP.** The registry's `principal` hook checks a session against the
  store on every call (`bearerAuth`), never with `verifyJWT` alone, which a
  signed-out session still passes. Pages that call the MCP HTTP routes are
  listed in `allowedOrigins`; the routes have no rate limit of their own
  (README, "MCP bridge").
- **Logs.** The console default drops `debug` in production
  (`createConsoleLogger({ level })` names another level), and a Prisma
  client error is logged summarized: never with the values its message
  renders, nor the database's own text in its `meta`, which quotes the row.
  A logger of the app's own gets the same summaries. Errors an app's own
  Express middleware passes to `next` are Express's to print.
- **Connections per client.** Every quickdraw limit is per socket by
  default: 600 events a minute, 16 queries in flight and 64 waiting, the
  subscription lanes, the channel buckets. `rateLimit`'s
  `keyBy: "principal"` counts a signed-in user's sockets against one event
  budget, and `exemptKinds` passes trusted machine principals uncounted,
  but each node counts in its own memory: Valkey shares no budget, so a
  user with sockets on two nodes has two. Nothing caps how many sockets one address
  opens, so cap concurrent WebSocket connections and handshakes per address
  at the proxy or load balancer (nginx `limit_conn` and `limit_req` on
  `/socket.io/`, Cloud Armor rate rules), and limit the HTTP transport with
  `http: { rateLimit: createCallLimiter() }`.
- **Valkey is a trust boundary.** Whoever can publish on the adapter's
  channels pushes frames to every client, and forges access changes and
  `disconnectUser`. Keep it on a private network, with a password or an ACL
  user, and TLS: `setupRedisAdapter` takes `password`; for TLS, create
  `rediss://` clients yourself and pass `createAdapter(pub, sub, { key })`
  as `socket.adapter`. Give each deployment its own Valkey, or its own
  `cluster.keyPrefix` and adapter key ("Deployments sharing a Valkey"; a
  Valkey `db` number does not separate pub/sub).

## Gaps that remain

- Frames of one row from two nodes still arrive out of revision order;
  sending changes whole makes that safe at a cost in bytes. Per-field
  revisions on the client would allow patches again.
- A degraded node (Valkey not answering) orders revisions by its own clock,
  which agrees with the counter (Valkey's `TIME`) only within the skew
  between the two clocks.
- Catching up after a node's subscription comes back reconnects all of its
  clients, even after a short drop that lost nothing.
- A room's presence list read from the other nodes can race a `joined` or
  `left` another node sends meanwhile (this node's own joins are counted).
- Presence asks the other nodes on every join and on every user's last
  leave from a node: a client that joins and leaves a room in a loop costs
  one small request per cycle, which nothing rate-limits.
- Two deployments that both keep the default `cluster.keyPrefix` on one
  Valkey are one deployment to quickdraw, and a shared adapter key carries
  room broadcasts between deployments whatever their prefixes ("Deployments
  sharing a Valkey").
- A subscribe that sees the counter move reads every row it joined again, not
  only the ones that changed: the cluster has no shared change log.
- Access is fail-open across nodes while a node does not answer in time
  (above): its sockets a change revoked can receive that flush's frames,
  tiered fields included, until it applies the change. Holding back the
  fields above a lowered level until every node answered is recorded for
  later.
- A row deleted and created again with the same id, whose delete flushes
  last, still closes the collection scopes anchored on it, and the other
  nodes' change logs keep it marked deleted until its next write, so an
  access change on its anchors there does not revoke its subscribers until
  then (the flushing node corrects its own log).
- A write that takes something from somebody, and whose answer got lost ("Whoever
  loses something by such a write"), isn't noticed in two cases: its COMMIT
  arrives more than 2 minutes after the database answers again, or its server
  crashes before it has looked. That person then reads on until their page
  connects anew. `idle_in_transaction_session_timeout` rules out the first, and
  `openDatabase` sets it.
- Nobody looks for what the tracked client doesn't see: raw SQL and an untracked
  client without `ctx.touch`. The same goes for grants that are written outside a
  transaction by another key than the user's id
  (`update({ where: { email }, data: { serviceAccess } })`), and for a statement
  inside a transaction that got no answer when the app catches that and commits.
- A `delete` that names its row by another key than the id, as in
  `delete({ where: { email } })`, and whose answer got lost: nobody knows that id any
  more. Everybody's access to the rows of that service is checked then. The list that
  the key names is loaded again, or every open list of these rows when it names none.
  But when it was a user's own row, nobody knows whose connections to close, and that
  user's other pages go on until they connect anew. A page that shows the row itself
  keeps it, too, when its user may read any row there (`everyone`, a service-wide
  grant). Neither happens with a `delete` by the id, or in
  `db.$transaction(async (tx) => ...)`.
- The two nodes of the test projects run in one process: state kept per
  module (the process clock of `rev.ts`) is shared by them there, unlike in a
  real deployment; the counter's own tests run each node's counter apart.
