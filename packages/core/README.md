# @fitzzero/quickdraw-core

Typed real-time fullstack services on Socket.IO, TanStack Query and Prisma.
A service is declared once, as a contract in the app's shared package; the
server implements it and the client is typed from it. Writes are tracked, so
every subscriber's live rows, lists and cached queries follow them without a
single hand-written event.

- **Contracts**: methods, projections, field tiers, collections, streams,
  channels and events, as plain data plus schemas (Standard Schema; Zod 4.2
  or later where JSON Schema is needed).
- **Services**: `qd.defineService(contract, { ... })`, one handler per
  method, access declared and failing closed, row policies shared by every
  surface.
- **Live data**: tracked Prisma writes become entity frames, collection
  deltas and change topics, with revisions, resume after reconnect, and
  revocation when access is lost.
- **Client**: `qd.<service>.<member>` hooks over TanStack Query, live
  entities and collections, optimistic mutations, one invalidation
  coordinator.
- **Kits**: read/write, search, sharing and membership, admin, presence and
  streams, auth routes, and notifications for whoever is away.
- **A server in one file**: its name, its database, its services and how one
  signs in. The settings and what is wrong with them, headers, limits, logs,
  traces and an end in the right order come with the package.
- **Transports**: Socket.IO (protocol 5), HTTP, in process, MCP, and a shim
  for 4.x clients.
- **Testing**: a real test server, access matrices, performance budgets that
  count statements and bytes, strict development warnings.

Design record: [`docs/rfcs/0003-v5.md`](https://github.com/fitzzero/quickdraw/blob/main/docs/rfcs/0003-v5.md).

## Install

```bash
bun add @fitzzero/quickdraw-core zod
bun add express express-rate-limit socket.io               # the server
bun add @prisma/client @prisma/adapter-pg pg                # its PostgreSQL
bun add socket.io-client @tanstack/react-query react        # the web app
bun add -d @fitzzero/quickdraw-lint @fitzzero/quickdraw-skills oxlint
```

Node 24 or later. Every peer dependency is optional: install the ones the
entries you import need.

| Entry                                   | Needs                                                                                                                                                                                                                            |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.` (contracts, errors, protocol types) | a Standard Schema library: Zod 4.2 or later where JSON Schema is needed                                                                                                                                                          |
| `./server`, `./server/mcp`              | `socket.io`; an Express 4 or 5 app (or none) for the HTTP transport; `web-push` 3 or 4 for [notifications](#push-kit)                                                                                                            |
| `./server/app`                          | `express` 4 or 5, `express-rate-limit`, `socket.io`; for traces also `@opentelemetry/api`, `@opentelemetry/sdk-trace-node`, `@opentelemetry/exporter-trace-otlp-proto`, `@opentelemetry/resources` and `@prisma/instrumentation` |
| `./server/auth`                         | `express-rate-limit` for its default sign-in limits                                                                                                                                                                              |
| `./server/express`                      | `express-rate-limit`                                                                                                                                                                                                             |
| `./server/otel`                         | `@opentelemetry/api`                                                                                                                                                                                                             |
| `./prisma`                              | `@prisma/client` 7                                                                                                                                                                                                               |
| `./prisma/postgres`                     | `@prisma/client` 7.8, `@prisma/adapter-pg` 7, `pg` 8.21                                                                                                                                                                          |
| `./client`                              | `socket.io-client`, `@tanstack/react-query` 5, `react` 19                                                                                                                                                                        |
| `./client/core`                         | `socket.io-client`                                                                                                                                                                                                               |
| `./utils`, `./parser`                   | nothing more                                                                                                                                                                                                                     |
| `./testing`                             | `socket.io`, `socket.io-client`                                                                                                                                                                                                  |
| `./testing/client`                      | the `./client` peers, and `@testing-library/react`                                                                                                                                                                               |
| `./testing/prisma`                      | `@electric-sql/pglite` and `pglite-prisma-adapter`, or the peers of `./prisma/postgres`                                                                                                                                          |
| `./testing/browser`                     | `playwright` 1.57 or later, and the peers of `./server/app` and `./testing/prisma` (PGlite)                                                                                                                                      |

## Quick start

A board of tasks in the quickdraw template's layout: contracts in
`packages/shared`, the server in `apps/api`, the web app in `apps/web`. The
examples in this README compile: they are copies of
[`packages/core/test/readme/`](https://github.com/fitzzero/quickdraw/tree/main/packages/core/test/readme),
which the package's typecheck builds. The pieces the quick start imports
without showing (the schemas, the Prisma models) are under
[The example app](#the-example-app).

### 1. The contract

`packages/shared/src/contracts/task.ts`. The shared package exports the
contracts, and a map of them for the client:
`contracts = { label, project, task }`.

<!-- example: packages/shared/src/contracts/task.ts -->

```ts
import { crud, defineContract, mutation, query } from "@fitzzero/quickdraw-core";
import { z } from "zod";
import { cardSchema, taskSchema } from "../schemas";

export const taskContract = defineContract("taskService", {
  // what the service is for: MCP tools and the generated docs show it
  describe: "Tasks on a project's board.",
  // the full row; it must contain `id: string`
  entity: taskSchema,
  // lean shapes of the row
  projections: { card: cardSchema },
  // only callers with Admin on the task receive notes
  fields: { notes: "Admin" },
  methods: {
    // the read/write kit's get (one task by id) and create
    ...crud.contract({
      entity: taskSchema,
      get: true,
      // `id`: one the client may make (`newId()`), which the create keeps
      create: {
        input: z.object({ id: z.string().optional(), projectId: z.string(), title: z.string() }),
      },
    }),
    rename: mutation({
      input: z.object({ id: z.string(), title: z.string() }),
      output: "entity",
      describe: "Renames a task.",
    }),
    countOnBoard: query({
      input: z.object({ projectId: z.string() }),
      output: z.number(),
      // fetched again whenever the project's board changes
      watch: { collection: "board", scope: (input) => input.projectId },
      describe: "Counts the tasks on a project's board.",
    }),
  },
  collections: {
    // every task of a project, live, in board order
    board: {
      describe: "A project's tasks, in board order.",
      scope: "projectId",
      item: "card",
      order: [
        ["ordinal", "asc"],
        ["id", "asc"],
      ],
      // sent for the whole board
      index: ["status", "ordinal", "assigneeId"],
      views: { mine: (row, who) => row.assigneeId === who.userId },
    },
  },
});
```

### 2. The service

`packages/db/src/index.ts` says which database the app has:

<!-- example: packages/db/src/index.ts -->

```ts
import { openDatabase } from "@fitzzero/quickdraw-core/prisma/postgres";
import { PrismaClient } from "../prisma/generated/client";

export * from "../prisma/generated/client";
/** Pages hear of each write through `db`, and of none through `prisma`. The line opens with the first use. */
export const { db, prisma, close, problem } = openDatabase((options) => new PrismaClient(options));
```

and the server states the app's types once, with that database's tracked client:

<!-- example: apps/api/src/quickdraw.ts -->

```ts
import { initQuickdraw, type Principal } from "@fitzzero/quickdraw-core/server";
import type { db } from "@project/db";
import type { contracts } from "@project/shared";

/** Who calls: a signed-in user, or an agent acting for one. */
export interface AppPrincipal extends Principal {
  readonly kind: "user" | "agent";
}

/** The app's types, stated once: every service, handler and caller is typed from them. */
export interface AppTypes {
  readonly db: typeof db;
  readonly principal: AppPrincipal;
  /** What the MCP bridge's context hook gives an agent's calls, as `ctx.mcp`. */
  readonly mcp: { readonly scopes: readonly string[] };
  readonly contracts: typeof contracts;
}

export const qd = initQuickdraw<AppTypes>();
```

`apps/api/src/services/task.ts` implements every method of the contract,
each with its access: the read/write kit's `get` and `create` in one spread,
and a handler for each of the others:

<!-- example: apps/api/src/services/task.ts -->

```ts
import { crud, inherit } from "@fitzzero/quickdraw-core/server";
import { projectContract, taskContract } from "@project/shared";
import { qd } from "../quickdraw";

export const taskService = qd.defineService(taskContract, {
  // the Prisma model its rows live in
  model: "task",
  // the level on the task's project
  access: inherit({ from: projectContract, via: "projectId" }),
  // a board opens with Read on its project
  collections: { board: { anchor: projectContract } },
  methods: {
    // the kit implements get and create; each names who may call it
    ...crud.handlers(taskContract, {
      access: {
        get: { entry: "Read" },
        create: { scope: "Moderate", of: projectContract, id: "projectId" },
      },
    }),
    rename: {
      access: { entry: "Moderate" },
      // return the row: the framework sends the projection's fields, dates as ISO strings
      handler: ({ input, db }) =>
        db.task.update({ where: { id: input.id }, data: { title: input.title } }),
    },
    countOnBoard: {
      access: { scope: "Read", of: projectContract, id: "projectId" },
      // identical concurrent calls by one user run once
      share: "caller",
      handler: ({ input, db }) => db.task.count({ where: { projectId: input.projectId } }),
    },
  },
});
```

### 3. The server

`apps/api/src/app.ts` says what the server is: its name, its database, its
services and how one signs in. Who somebody is, and where their sessions are,
comes with the package, over three tables of the app's own
([Who signs in](#who-signs-in)).

<!-- example: apps/api/src/app.ts -->

```ts
import { defineApp } from "@fitzzero/quickdraw-core/server/app";
import * as database from "@project/db";
import { qd } from "./quickdraw";
import { labelService } from "./services/label";
import { projectService } from "./services/project";
import { taskService } from "./services/task";

export const app = defineApp(qd, {
  // in its traces, and for agents
  name: "acme-tasks",
  // a test hands in another one
  database,
  services: [labelService, projectService, taskService],
  // each is offered once its two keys are set, and the demo to developers alone
  signIn: { with: ["google", "discord", "github", "demo"] },
  // a developer's own settings: whatever is set already stays
  envFiles: [new URL("../../../.env.local", import.meta.url)],
});
```

`apps/api/src/index.ts` starts it:

<!-- example: apps/api/src/index.ts -->

```ts
import { app } from "./app";

// says all that is wrong with the settings, or opens its port once every service has started
await app.start();
```

On a developer's machine, `NODE_ENV=development`, `DATABASE_URL` and
`ENABLE_MOCK_OAUTH=true` in `.env.local` are enough to sign in as anybody who is in
the database. Anywhere else the server doesn't start without its settings, and says
which ones are missing. [An app in one file](#an-app-in-one-file) has all that it does.

### 4. The client

<!-- example: apps/web/src/lib/quickdraw.ts -->

```ts
import { createQuickdrawClient } from "@fitzzero/quickdraw-core/client";
import { contracts } from "@project/shared";

// One typed client for the app: qd.task and qd.project, from the contracts.
export const qd = createQuickdrawClient(contracts);
```

<!-- example: apps/web/src/app/providers.tsx -->

```tsx
"use client";

import { QuickdrawProvider } from "@fitzzero/quickdraw-core/client";
import type { ReactNode } from "react";
import { qd } from "../lib/quickdraw";

export function Providers({ children }: { readonly children: ReactNode }) {
  // Cookie sessions need no `auth`; a bearer token is `auth={token}`.
  return (
    <QuickdrawProvider client={qd} url="http://localhost:4000">
      {children}
    </QuickdrawProvider>
  );
}
```

<!-- example: apps/web/src/components/TaskBoard.tsx -->

```tsx
"use client";

import { qd } from "../lib/quickdraw";

export function TaskBoard({ projectId }: { readonly projectId: string }) {
  // Live: tasks added, changed, moved or removed by anyone show at once.
  const { items, isLoading } = qd.task.board.useCollection(projectId);
  const { data: count } = qd.task.countOnBoard.useQuery({ projectId });
  // Optimistic: the new title shows before the server answers.
  const rename = qd.task.rename.useMutation();

  if (isLoading) {
    return <p>Loading…</p>;
  }
  return (
    <section>
      <h2>{`${String(count ?? items.length)} tasks`}</h2>
      <ul>
        {items.map((task) => (
          <li key={task.id}>
            {task.title}
            <button type="button" onClick={() => rename.mutate({ id: task.id, title: "Done" })}>
              Rename
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
```

When another user adds, renames or moves a task, the board changes at once,
and `countOnBoard` is fetched again because it watches the board.

### The example app

The quick start is part of a small app in the template's layout, whose
every file compiles with the package:
[`packages/core/test/readme/`](https://github.com/fitzzero/quickdraw/tree/main/packages/core/test/readme).
The label and project services the server registers are there, with the
other sections' examples. These are the pieces the quick start imports
without showing, which an app writes itself.

The schemas the contracts are built on, `packages/shared/src/schemas.ts`
(the shared package exports them beside the contracts):

<!-- example: packages/shared/src/schemas.ts -->

```ts
import { z } from "zod";

export const projectSchema = z.object({ id: z.string(), name: z.string(), ownerId: z.string() });

export const taskSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  status: z.string(),
  ordinal: z.number(),
  assigneeId: z.string().nullable(),
  notes: z.string().nullable().describe("What only the task's Admins read."),
});

/** The lean shape a board shows. */
export const cardSchema = taskSchema.omit({ notes: true });
```

The Prisma models of `@project/db` (`packages/db/prisma/schema.prisma`). The first
three are who signs in, and [Who signs in](#who-signs-in) says what their columns are
for. A write to `User.serviceAccess` through `db` changes at once what that user's open
pages may do:

<!-- example: ../prisma/schema.prisma#people -->

```prisma
model User {
  id            String    @id @default(cuid())
  email         String    @unique
  // whether a sign-in provider has verified the address, which only its owner can do
  emailVerified Boolean   @default(false)
  // unique where people find each other by it: the second Alex begins as Alex#4821
  name          String?   @unique
  image         String?
  // what they may do in each service: { "taskService": "Admin" }
  serviceAccess Json?
  createdAt     DateTime  @default(now())
  accounts      Account[]
  sessions      Session[]

  // the app's own
  ownedProjects Project[]
  memberships   ProjectMember[]
  assigned      Task[]
  browsers      PushSubscription[]
}

// somebody's account at Google, GitHub or another provider, with the tokens it gave
model Account {
  id                String  @id @default(cuid())
  userId            String
  provider          String
  providerAccountId String
  accessToken       String?
  refreshToken      String?
  expiresAt         Int?
  tokenType         String?
  scope             String?
  user              User    @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([provider, providerAccountId])
  @@index([userId])
}

// one device on which somebody is signed in: without its row, nobody is
model Session {
  id        String   @id @default(cuid())
  userId    String
  provider  String
  userAgent String?
  ip        String?
  createdAt DateTime @default(now())
  expiresAt DateTime
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@index([expiresAt])
}
```

<!-- example: ../prisma/schema.prisma#models -->

```prisma
model Project {
  id        String          @id @default(cuid())
  name      String
  ownerId   String
  // A JSON access list, [{ userId, level }].
  acl       Json?
  archived  Boolean         @default(false)
  owner     User            @relation(fields: [ownerId], references: [id])
  members   ProjectMember[]
  tasks     Task[]
  labels    Label[]
}

// A membership table: role holds an access level ("Read" | "Moderate" | "Admin").
// It has an id, and its pair is unique by @@unique: the write tracker keys
// rows by id, so a table keyed by a composite @@id is never tracked, and a
// member removed from it would never be revoked.
model ProjectMember {
  id        String  @id @default(cuid())
  projectId String
  userId    String
  role      String
  project   Project @relation(fields: [projectId], references: [id], onDelete: Cascade)
  user      User    @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([projectId, userId])
  @@index([userId])
}

model Task {
  id           String      @id @default(cuid())
  projectId    String
  parentTaskId String?
  status       String      @default("open")
  ordinal      Int         @default(0)
  title        String
  assigneeId   String?
  notes        String?
  // A flag and a JSON column: every field type the admin kit edits.
  pinned       Boolean     @default(false)
  details      Json?
  createdAt    DateTime    @default(now())
  updatedAt    DateTime    @updatedAt
  project      Project     @relation(fields: [projectId], references: [id], onDelete: Cascade)
  parent       Task?       @relation("Subtasks", fields: [parentTaskId], references: [id], onDelete: SetNull)
  subtasks     Task[]      @relation("Subtasks")
  assignee     User?       @relation(fields: [assigneeId], references: [id], onDelete: SetNull)
  labels       TaskLabel[]

  @@index([projectId, status, ordinal])
}

model Label {
  id        String      @id @default(cuid())
  projectId String
  name      String
  project   Project     @relation(fields: [projectId], references: [id], onDelete: Cascade)
  tasks     TaskLabel[]
}

model TaskLabel {
  id      String @id @default(cuid())
  taskId  String
  labelId String
  task    Task   @relation(fields: [taskId], references: [id], onDelete: Cascade)
  label   Label  @relation(fields: [labelId], references: [id], onDelete: Cascade)

  @@unique([taskId, labelId])
  @@index([labelId])
}
```

## Contracts

A contract is plain data plus schemas, so browser code imports it without
any server code (design: `docs/rfcs/0003-v5.md`, section 2). One line in the
build leaves the schemas and descriptions out of the pages:
[Contracts in a page](https://github.com/fitzzero/quickdraw/blob/main/docs/clients.md#contracts-in-a-page).

<!-- example: packages/shared/src/contracts/examples.ts#outputs -->

```ts
export const labelContract = defineContract("labelService", {
  describe: "Labels a project puts on its tasks.",
  entity: labelSchema,
  projections: { chip: z.object({ id: z.string(), name: z.string() }) },
  methods: {
    find: query({
      input: z.object({ name: z.string() }),
      output: nullable("entity"),
      describe: "Finds a label by its name, or null.",
    }),
    chips: query({
      input: z.object({ projectId: z.string() }),
      output: listOf("chip"),
      describe: "Lists a project's labels as chips.",
    }),
    usage: query({
      input: z.undefined(),
      output: z.record(z.string(), z.number()),
      describe: "Counts the tasks of each label.",
    }),
  },
});

// No entity: an RPC-only service, with no projections, field tiers or collections.
export const healthContract = defineContract("healthService", {
  describe: "Tells a caller the server is up.",
  methods: {
    ping: query({
      input: z.undefined(),
      output: z.literal("pong"),
      describe: "Answers pong while the server runs.",
    }),
  },
});
```

- Every method is a `query` or a `mutation`, with an `input` and an
  `output`. The kind decides request sharing, cancellation, the concurrency
  cap, the MCP read-only hint and which client hook exists.
- Every member takes a `describe`, a sentence or two for people and agents:
  the contract itself (what the service is for), each method (its MCP tool's
  description), collection, stream, channel and event. `quickdraw-docs`
  leads each section of the API docs with it. It is optional in the types;
  lint's `require-describe` (a warning) lists each member without one. A field
  of a schema can have one, too, as the schemas further up show:
  `quickdraw-docs` prints it beside the field and an agent's tool has it in
  its input. Lint does not ask for it.
- `output` is a schema, or a projection: `"entity"`, a named projection,
  `nullable("entity")` or `listOf("card")`. A handler returns database rows
  for a projection output, and the framework projects them.
- `entity` and every projection contain `id: string`. A contract without an
  `entity` is an RPC-only service.
- Only a query may `watch` (`{ collection, scope: (input) => scopeId }`): the
  client joins that scope's change topic and fetches the query again when it
  changes.
- Methods, collections, streams, channels and events share one namespace,
  because the client exposes each as `qd.<service>.<name>`. `subscribe`,
  `unsubscribe`, `call`, `then`, `useEntity`, `useEntities`, `admin` and
  names starting with `$` are reserved.
- A service name holds no `:` or `@`: it is part of every room name of the
  service (`qd:e:{service}:{id}@{level}`, `qd:c:{service}:{collection}:{scope}`),
  which must split one way only, so `defineContract` throws on one.
- Schemas are any Standard Schema. A projection's keys, admin field
  metadata, MCP tool schemas and `quickdraw-docs` read Standard JSON Schema,
  which Zod 4.2 or later provides; a projection whose schema cannot describe
  itself declares `keys` in the service's `project` option.

Types come from the contract too:

<!-- example: packages/shared/src/contracts/examples.ts#types -->

```ts
// { id: string; title: string }
export type RenameInput = InputOf<typeof taskContract, "rename">;
// the entity, as the wire has it
export type Task = OutputOf<typeof taskContract, "get">;
// one item of the board
export type Card = ItemOf<typeof taskContract, "board">;
```

`InputOf`, `ParsedInputOf`, `OutputOf`, `EntityOf`, `ProjectionOf`,
`ItemOf`, `ScopeOf`, `IndexRowOf`, `ViewName` and the rest are exported from
the package root. `FullProjectionOf<C, P>` is a projection's full row (what
a handler builds, every tiered field present), and `ReceivedRow<C, Row>`
makes a row's tiered fields optional, as a reader receives it.

## Services

`qd.defineService(contract, definition)` implements a contract (design:
section 3). `methods` must implement exactly the contract's methods; each is
`{ access, handler }`, plus `timeoutMs` and `slowMs`, and for a query `share`,
`ttlMs` and `version`.

<!-- example: apps/api/src/services/examples/handlers.ts#handler -->

```ts
export const taskService = qd.defineService(task, {
  model: "task",
  methods: {
    assign: {
      access: { service: "Moderate" },
      // instead of the dispatcher's callTimeoutMs (30 s)
      timeoutMs: 5_000,
      handler: async ({ input, ctx, db }) => {
        // an agent's call carries its token's scopes as ctx.mcp; a user's call has none
        if (ctx.mcp !== undefined && !ctx.mcp.scopes.includes("tasks")) {
          throw new QuickdrawError("FORBIDDEN", "This token may not assign tasks");
        }
        const found = await db.task.findUnique({ where: { id: input.id } });
        if (found === null) {
          // the caller receives the code
          throw new QuickdrawError("NOT_FOUND", "No such task");
        }
        ctx.log.info("assigning", { by: ctx.principal.userId, transport: ctx.transport });
        return db.task.update({ where: { id: input.id }, data: { assigneeId: input.assigneeId } });
      },
    },
  },
});
```

- A handler receives `{ input, ctx, db }`: the input after its schema ran,
  the call's context, and the tracked database client. `ctx` holds
  `principal` (`userId`, `kind`, `claims`, `serviceAccess`; `null` only in a
  `"public"` method called anonymously), `signal` (aborts on cancel or time
  limit), `log`, `requestId`, `transport` (`"socket"`, `"http"`, `"mcp"`,
  `"internal"` or `"legacy"`), `touch` (below), `rooms` and `presence`
  (realtime, below), `mcp` (the MCP bridge's context) and `services`.
- `ctx.services` calls the app's services in process, as the same
  principal, by service name: `await ctx.services.projectService.get({ id })`.
  Each call runs the whole pipeline with transport `"internal"` (input
  check, access, handler, output check), so access is checked on the inner
  call too; its writes join the calling method's unit of work, so both
  flush together once; and it is cancelled with `ctx.signal`. It carries
  the calling method's `ctx.mcp` as well: every call an MCP call makes
  through `ctx.services`, nested ones included, sees the MCP call's fields
  with transport `"internal"`, so tell a token's call apart by `ctx.mcp`,
  never by `ctx.transport`. It is typed by the `contracts` of
  `initQuickdraw`'s types, as `qd.caller` is.
- `timeoutMs` is how long the caller waits (else the dispatcher's
  `limits.callTimeoutMs`, 30 s). At the limit the caller gets `TIMEOUT` and
  `ctx.signal` aborts, but a handler still running runs on, and what it
  writes still commits and is pushed: `TIMEOUT` says the server stopped
  waiting, not that nothing happened. A method that waits on a slow outside
  API passes it `ctx.signal`, calls `ctx.signal.throwIfAborted()` before it
  writes the outcome, and sets `timeoutMs` above its slowest path. The
  server logs a warning (category `quickdraw.call`) when a call that
  answered `TIMEOUT` goes on to commit writes. A nested `ctx.services`
  call's writes flush with its caller's run, so the warning fires only when
  that outermost call answered `TIMEOUT`. A write that the database gave no
  answer to says `TIMEOUT` as well, whatever the limit is ([Tracked
  writes](#tracked-writes)).
- `slowMs` is for a method that waits on purpose, such as a long poll: how
  long a call may take before the log warns of it, instead of the server's
  `slowMs` (1 s). A method that holds its answer for up to 50 s sets
  `slowMs: 55_000`, and `timeoutMs` above that. Only that warning changes.
  `onCall`, the statistics and the traces have every call as before, and the
  live updates of its writes go by the server's `slowMs`. A call that blocks
  the event loop is not one that waits: `stallWatchdog` still warns of it.
- `share: "caller"` runs identical concurrent calls of one principal once,
  `share: "all"` across principals; `ttlMs` keeps a shared result. A
  `"all"` run's handler sees the first caller's `ctx` and every caller gets
  its result, so a result shared across principals must depend on the
  input only: it never reads `ctx.principal`, `ctx.services`, `ctx.mcp`,
  `ctx.access` or a context field made from them (in development, reading
  one of the first four warns `[quickdraw:shared-principal]`; copying or
  logging the whole `ctx` reads them too). `"all"` is refused with
  `custom` access and on the kit methods whose result depends on the caller
  (the read/write kit's `list` and `getMany`, `search`, the sharing kit's
  `listShares` and `listMembers`, the admin kit's `adminList` and
  `adminGet`): give those `"caller"`. Callers of a shared run whose levels
  hide the same fields get one copy of its result, encoded once for all of
  their sockets.
  `version(input, ctx)` answers "not modified" for a query whose result the
  caller already holds. It has to change with everything the result depends
  on, the caller's level on the row too when the output has `fields` for some
  levels only.
- Every call runs a pipeline: look up, concurrency (16 queries in flight per
  socket and 64 queued, then `RATE_LIMITED`; mutations are not queued behind
  queries), input validation, access, "not modified", sharing, the handler
  under a time limit (30 s by default), the result shaped to its output
  (below), output validation outside production, the reply, the flush, and
  one completion record (`onCall`). A mutation ignores the caller's cancel:
  only its time limit ends the call early, and its handler runs on even then
  (`timeoutMs`, above).
- A method's output is sent as it declares it, on every transport and in
  production too, so a handler may return the whole row: a projection
  output (`"entity"`, a named projection) sends the projection's keys,
  stripped per caller (below), and an output schema of the method's own
  sends what its JSON Schema declares (Zod 4.2 or later). An object keeps
  the keys its `properties` declare, and every key only where
  `additionalProperties` allows them (`z.looseObject`, `.catchall`) or it is
  a record; an array keeps its items, each reduced by its item schema; a
  union keeps what any branch declares; a value the schema allows to be
  anything (`z.unknown()`, a `Date`) goes as it is. An output schema
  without JSON Schema (Zod 3) is sent as the handler returns it.

A service that holds something in memory (a board that people draw on, a
running game, a timer) says itself how it opens and how it ends, so whoever
starts a server has nothing to remember:

<!-- example: apps/api/src/services/examples/start.ts#start -->

```ts
let drafts: ReturnType<typeof createDrafts> | undefined;

export const draftService = qd.defineService(draft, {
  model: "task",
  // once in each server, before anybody can reach it
  onStart: ({ db, ctx }) => {
    const opened = createDrafts(db);
    drafts = opened;
    // a timer runs outside the start's unit of work, so what it writes needs a qd.run of its own
    const timer = setInterval(() => {
      qd.run(() => opened.store()).catch((error: unknown) => {
        ctx.log.error("storing the drafts failed", { error: String(error) });
      });
    }, 60_000);
    // when the server stops, while its pages are still connected
    return async () => {
      clearInterval(timer);
      await opened.store();
    };
  },
  // somebody has signed out everywhere, or their account is gone
  onDisconnectUser: ({ userId, sessionId }) => {
    if (sessionId === undefined) {
      drafts?.forget(userId);
    }
  },
  methods: {
    type: {
      access: { service: "Moderate" },
      handler: ({ input, ctx }) => {
        drafts?.set(input.id, { by: ctx.principal.userId, title: input.title });
        return drafts !== undefined;
      },
    },
  },
});
```

- `onStart` runs once in each server, so also in each `createTestApp`, a
  moment after `createServer` has returned: `qd.stream`, `qd.rooms` and
  `qd.run` lead to that server. It never runs for `createDispatcher` (an MCP
  server, a script). It gets `{ db, ctx }`, the `ctx` of `qd.run`, in a unit of
  work of its own. All services start at the same time.
- Nobody gets in before all have started: sockets and HTTP calls wait. Calls in
  the process (`qd.caller`) and the app's own routes don't, so listen once
  `await server.ready` is done. When a service can't start, `ready` rejects with
  its name, and whoever connects or calls is told `INTERNAL`.
- The function it gives back ends what it opened. `server.close()` calls it
  first, while the pages are still connected, and waits for it, for at most
  `shutdownTimeoutMs`.
- `onDisconnectUser({ userId, sessionId, reason }, ctx)` hears of each
  `qd.disconnectUser(userId, { sessionId?, reason? })`, which is
  `server.access.disconnectUser` for any service to call: when an account is
  deleted, for example. It runs on every node, also where the user has no page.
  Without `sessionId`, all of the user's sessions ended.

Errors are `QuickdrawError(code, message, data?)`. Anything else a handler
throws reaches the caller as `INTERNAL` with a generic message, and is
logged; Prisma's unique violation becomes `CONFLICT` and its missing row
`NOT_FOUND`. The error of a write that the database gave no answer to becomes
`TIMEOUT`, since nobody knows whether it's stored. A handler that answers
something of its own for a name that somebody else has asks `isTaken(error)` from
`@fitzzero/quickdraw-core/prisma`: it is true for that violation, also when
another service's method met it (`ctx.services`), and false for a `CONFLICT` that
a handler threw by itself. In a page, `whyOf(error)` makes a sentence for a
person of each code ("Server components and other runtimes").

| Code              | HTTP | Meaning                                                                           |
| ----------------- | ---- | --------------------------------------------------------------------------------- |
| `UNAUTHENTICATED` | 401  | no principal                                                                      |
| `FORBIDDEN`       | 403  | access denied                                                                     |
| `NOT_FOUND`       | 404  | unknown service, method or row                                                    |
| `CONFLICT`        | 409  | unique or state conflict                                                          |
| `VALIDATION`      | 422  | input failed its schema; `data.issues` lists paths                                |
| `RATE_LIMITED`    | 429  | limiter or queue overflow; `data.retryAfterMs`                                    |
| `CANCELLED`       | 499  | the caller cancelled                                                              |
| `TIMEOUT`         | 504  | the server or the database gave no answer in time; what was written may be stored |
| `INTERNAL`        | 500  | everything else                                                                   |

An app adds its own fields to every `ctx` once, through `initQuickdraw`:

<!-- example: apps/api/src/services/examples/context.ts#context -->

```ts
interface AppContext {
  /** The tenant every query of this call is scoped to. */
  readonly tenantId: string;
}

export const qd = initQuickdraw<{ db: typeof db; principal: Principal; context: AppContext }>({
  // runs once per call, before access is checked, so custom checks see it too
  context: (base) => ({ tenantId: String(base.principal?.claims?.tenant ?? "public") }),
});
```

## Access control

Each method declares who may call it, and a service with rows declares one
access policy that says how a principal's level on a row is found (design:
section 4). Everything fails closed: a method without `access` does not
compile, and a missing grant, an unknown level, a missing id, a row that does
not exist or a malformed access list denies.

<!-- example: apps/api/src/services/examples/access.ts#access -->

```ts
import { anyOf, crud, custom, inherit, jsonAcl, members } from "@fitzzero/quickdraw-core/server";

export const projectService = qd.defineService(project, {
  // the Prisma model the rows live in
  model: "project",
  access: anyOf(
    // [{ userId, level }] plus Admin for the owner
    jsonAcl("acl", { owner: "ownerId" }),
    members({ model: "projectMember", entry: "projectId", user: "userId", level: "role" }),
  ),
  methods: {
    // the read/write kit's get: Read on the project itself
    ...crud.handlers(project, { access: { get: { entry: "Read" } } }),
    title: {
      // anyone may read any project's name by its id: the form is the whole check, on purpose
      access: "public",
      rowless: true,
      handler: async ({ input, db }) =>
        await db.project.findUniqueOrThrow({ where: { id: input.id }, select: { name: true } }),
    },
  },
});

export const taskService = qd.defineService(task, {
  model: "task",
  // the level on the task's project
  access: inherit({ from: project, via: "projectId" }),
  methods: {
    rename: {
      access: { entry: "Moderate" },
      handler: ({ input, db }) =>
        db.task.update({ where: { id: input.id }, data: { title: input.title } }),
    },
    // the kit's create: Moderate on the project the task goes into
    ...crud.handlers(task, {
      access: { create: { scope: "Moderate", of: project, id: "projectId" } },
    }),
    archiveAll: {
      access: { service: "Admin" },
      handler: async ({ db }) => (await db.task.updateMany({ data: { status: "archived" } })).count,
    },
    claim: {
      access: { entry: "Moderate" },
      // users only: an agent acting for one is refused, whatever its grants
      kinds: ["user"],
      handler: ({ input, ctx, db }) =>
        db.task.update({ where: { id: input.id }, data: { assigneeId: ctx.principal.userId } }),
    },
    triage: {
      // Moderate on the task's project, from a token that may triage: claims add to the form
      access: { entry: "Moderate" },
      claims: (claims, input) => claims?.scope === "triage" && input.status !== "archived",
      handler: ({ input, db }) =>
        db.task.update({ where: { id: input.id }, data: { status: input.status } }),
    },
    assigned: {
      // Read on the project the input names, asked through ctx.access; none named, the caller's
      // own that they may still read
      access: custom(
        async (ctx, input) =>
          input.projectId === undefined || (await ctx.access.can(project, input.projectId, "Read")),
      ),
      handler: async ({ input, ctx, db }) => {
        const readable = await ctx.access.where(task, "Read");
        if (readable === "none") return [];
        return db.task.findMany({
          where: {
            AND: [{ assigneeId: ctx.principal.userId, projectId: input.projectId }, readable],
          },
          take: 100,
        });
      },
    },
  },
});
```

- Forms: `"public"`, `"authenticated"`, `{ service: L }` (the user's
  service-wide grant), `{ entry: L, id? }` (the policy's level on the row;
  `id` defaults to `input.id`), `{ service: L1, entry: L2 }` (either),
  `{ scope: L, of, id }` (the level on a row of another service) and
  `custom(fn)`. Without a principal every form but `"public"` answers
  `UNAUTHENTICATED`; a principal that fails gets `FORBIDDEN`. The levels,
  lowest first, are `Public`, `Read`, `Moderate` and `Admin`. A `custom`
  form replaces the row check, and a service-wide `Admin` grant skips it: a
  check on the caller's claims is `claims` (below), and one that needs the
  caller's level on a row asks `ctx.access` (`assigned` above, and below).
- `kinds`, beside `access`, says which kinds of principal
  (`principal.kind`) may call: `initQuickdraw({ kinds: ["user", "agent"] })`
  for every service the app defines, `defineService(contract, { kinds })`
  for one service, and a method's own `kinds` (`claim` above). Each level
  only narrows the one above it: a wider or empty list is refused when the
  service is defined. A principal of another kind, or without a `kind`,
  gets `FORBIDDEN` before the form is asked, and no grant passes the check,
  a service-wide `Admin` grant included, since a token acting with someone's
  grants is what it stops. An anonymous caller is left to the form, so a
  `"public"` method takes no `kinds` of its own: a refused caller would call
  it signed out. A service's list also holds for its entity, collection,
  topic and stream subscriptions, and its channels drop the messages of
  other kinds. One stream or channel narrows it further with `kinds` of its
  own: `streams: { requests: { kinds: ["user"] } }`, and
  `channels: { answer: { kinds: ["user"], handler } }`. A `"public"` stream
  takes none, and in a stream open to an app room, the method that joins the
  room says whether a signed-out socket gets in. A collection has no list of
  its own: its rows also go out by `qd:sub`, which only the service's list
  guards.
- `initQuickdraw({ defaultKinds })` is what a service without `kinds`
  takes, within the app's `kinds`; it is `kinds` when left out. An app
  with machine credentials admits them in `kinds` and leaves them out of
  `defaultKinds` (`kinds: ["user", "agent", "runner"]`,
  `defaultKinds: ["user", "agent"]`), so every service starts closed to
  runners, and a runner's own service declares `kinds: ["runner"]`. A
  service's own `kinds` narrows `kinds`, not `defaultKinds`, and a method's
  narrows its service's.
- `claims: (claims, input) => boolean`, beside `access` on a method, is a
  requirement on the caller's verified claims (`principal.claims`, a
  token's `scope`; `triage` above). It adds to the form, so `triage` needs
  Moderate on the task's project and a triage token. It runs right after
  `kinds`, outside the access engine, so no grant passes it, a service-wide
  `Admin` grant included. Without a principal the call is
  `UNAUTHENTICATED`; when it returns anything but `true`, `FORBIDDEN`. It is
  synchronous, and a `"public"` method takes none. A token narrowed by
  `claims` is narrowed only on the methods that declare it; elsewhere it
  acts with its user's grants (`kinds` keeps a kind of token out).
- On a service with a policy, a method whose input has `id` under a form
  that asks the policy nothing about the row that id names would let anyone
  that form admits reach any row by its id, so `defineService` refuses it,
  naming the method and the ways out. Those forms are the ones that check
  no row (`"public"`, `"authenticated"`, `{ service: L }` below `Admin`),
  `custom(fn)`, `{ scope, of, id }` (a row of another service) and
  `{ entry, id }` naming another key. The ways out: a form the policy
  decides (`{ entry: L }`, or `{ service: L, entry: L }` to keep the grant,
  with `claims` beside it for a check on the caller's claims), or
  `rowless: true` on the method when every such caller may reach any row on
  purpose (the `title` method above; public profiles, lookups by an id that
  tells nothing), or when `id` names a row the method creates (an id the
  client made, under a `scope` form). A `rowless` query under a form that
  checks no row also answers "not modified" for any `id`; under any other
  form it runs its handler every time. A kit's methods take it as
  `rowless: ["get"]` in the kit's options. The input's keys come from its
  JSON Schema: an `id` in any branch of a union counts, and so does one
  beside a value JSON Schema cannot write (a `Date`, a `Set`). Not checked:
  an input without JSON Schema (Zod 3) or whose JSON Schema names no keys (a
  `todoSchema` without `keys`), one that is no object (a bare string
  that is the id itself), a row named by another key (`ids`, `taskId`, a
  nested `where.id`) under a form that checks the row `id` names, and an
  `entry` form whose `id` is a function, which names its row in code.
- A service-wide `Admin` grant passes every access form on its service
  (`adminBypass: false` turns that off), though not `kinds` or `claims`. A
  grant below `Admin` counts only where the form names `service`: a `Read`
  grant does not read every row.
- Grants come from `principal.serviceAccess`, as `authenticate` returns it or
  `createServer({ auth: { loadServiceAccess } })` loads it for a principal
  that carries none: at a socket's handshake, for each HTTP call, and for
  an in-process caller (`qd.caller`) at its first call. With
  `auth.serviceAccessSource: { model: "user", column: "serviceAccess" }`, a
  tracked write to that column refreshes the user's open sockets, whose pages
  then hear of it from their own server (`qd:access`), and in-process callers
  load the grants again. A socket that connects while its user's grants change
  can load them twice, and behind a cluster adapter every node with a socket of
  the user loads them after a change: pass `loadServiceAccess` on every node, and let it read the
  database that takes the writes ([docs/deploying.md](https://github.com/fitzzero/quickdraw/blob/main/docs/deploying.md),
  "What holds across nodes").
- Policies: `owner(field)`, `jsonAcl(field, { owner? })`,
  `members({ model, entry, user, level, levels? })`, `inherit({ from, via })`,
  `anyOf(...)`, `resolver({ levelsFor, where?, reads })` and `everyone(level)`
  (every signed-in user has `level` on every row, reading nothing: public
  profiles are `anyOf(owner("id"), everyone("Read"))`; unlike `rowless: true`
  on a method, it covers subscriptions and lists too). A `resolver` is app
  code, so it says what its levels depend on: `reads: { columns, memberships }`
  names columns of the service's model and membership tables as `members`
  takes them (`entry` holding this service's row id), and tracked writes to
  them re-check what it decided, as for the other policies; `reads: "none"`
  says nothing a tracked write changes can change a level (the principal's
  grants alone, say). A resolver with neither is never re-checked, and the
  server warns `[quickdraw:resolver-without-reads]` when it starts. Their
  column and table names are checked against the Prisma client's models at
  compile time. A lookup is one batched query per table, memoized for the
  call, so checking 60 ids costs what checking one does. `entry` access
  needs a policy; a service without `model` may only use `"public"`,
  `"authenticated"`, `{ service }` and `custom`. `inherit` uses the
  parent's policy only: grants on the parent's service do not flow down. A
  membership table needs an `id` column (the pair unique by `@@unique`),
  or its writes are not tracked and a removed member is never revoked.
- One policy decides every surface: method calls, entity subscriptions,
  collection scopes, the kits' lists and searches, streams and channels.
- When a tracked write lowers or removes someone's access, a relation-form
  foreign key included (`project: { connect }`), their sockets leave the
  rooms anchored on that row and get `qd:revoked`; a changed level moves
  them to that level's room. In a cluster the change is broadcast to every
  node. Every socket's re-resolution settles before the flush's frames go
  out, a failed one included. It holds, too, when the database's answer to
  that write gets lost ([Tracked writes](#tracked-writes)).
- `server.dispatcher.access` gives the same answers to other code:
  `levelsFor(service, principal, ids)`, `accessWhere(service, principal, level)`
  (a `where` filter for `findMany`, or `"none"`) and `onAccessChanged(listener)`.
- `ctx.access` gives them to a handler or a `custom` form, as the caller:
  `levelsFor(service, ids)`, `can(service, id, level)` and
  `where(service, level)` are those bound to `ctx.principal`, with the
  grants the call runs with (a socket's, or those an in-process caller
  loaded); `service` is a contract or a service name. A form can then check
  a row no `{ entry }` or `{ scope }` form names: a parent the input
  names, or a key that is optional, as in `assigned` above, which passes
  without a project and needs Read on one it names. Its handler adds
  `where(task, "Read")` to its query with `AND`, so a list without a
  project still follows the row policy. Never spread the filter into
  `where`: it and the input both set `projectId`, and whichever comes last
  wins, widening a list with a project or dropping the policy from one
  without. `ctx.access` counts levels as
  `{ entry }` does: a service-wide `Admin` grant reaches every row (with
  `adminBypass`), a row that is not found gives anyone else no level
  (`can` is `false`), and an anonymous caller has none anywhere (an empty
  map, `false`, `"none"`). So a form that asks it about a parent counts a
  service-wide `Admin` grant on the parent's service, which
  `{ scope, of }` does not: prefer `{ scope: L, of, id }` when the input
  always names the parent. A `custom` form is still no row check of the
  method's own `id`: a method whose input has one needs `rowless: true`
  beside it (above). Every method call has it, MCP and `ctx.services` calls
  included, and so do the `ctx` the kits pass to their forms and callbacks;
  a context no dispatcher built throws `INTERNAL` on its use, and `qd` has
  none: a job asks `server.dispatcher.access`.
- `createServer({ access: { cacheMs: 30_000 } })` keeps policy lookups across
  requests; tracked writes to the columns and membership tables the policies
  read evict them as soon as the write is durable (a transaction's at its
  commit, a rolled-back one never), so a check later in the same call sees
  it, as does any other request on that node. Servers behind a cluster
  adapter evict when the write's flush broadcasts its access change, after
  the call. A process that broadcasts nothing (a job on a bare
  `createDispatcher`, or a server without a cluster adapter) reaches other
  processes' caches only when the time passes, as do writes the tracked
  client cannot see, so the cache is off by default. A lookup inside a
  transaction (`db.$transaction`, a sharing change) reads the database,
  never the cache.
- Whatever decides access (the rows and memberships a policy reads, a
  `resolver`'s own reads, `loadServiceAccess`) has to be read from the primary
  database, never from a replica that can lag: access is checked again right
  after a write, and a replica may still answer with what was there before it.

## Tracked writes

An app says which database it has in one line,
`openDatabase((options) => new PrismaClient(options))`
([The service](#2-the-service)):

- `db` is the tracked client: the framework sees every write made through it
  (design: section 5). Pass it to `createServer`, which finds the rest on it.
  `prisma` is the same client untracked, for seeds, sessions and tests.
- Hand on all the options that the function gets. It has room for the app's own:
  `(options) => new PrismaClient({ ...options, omit: { user: { email: true } } })`.
- No query waits for ever. When the database gives no answer within the limit
  (`DB_QUERY_TIMEOUT_MS`, 20 seconds), it fails with `TIMEOUT`, and what somebody
  else writes next is stored on a connection that works.
- A write that got no answer may be stored all the same.
  `isUnknownOutcome(error)` from `@fitzzero/quickdraw-core/prisma` says so. The
  server looks for it by itself (below).
- `problem()` says why a server must not start with these settings, or `null`.
  `close()` ends both clients, and a script that doesn't call it never ends.

[When the database goes silent](https://github.com/fitzzero/quickdraw/blob/main/docs/deploying.md#when-the-database-goes-silent)
has the settings, and what each kind of error means. For another database than
PostgreSQL, or a client with extensions, `trackPrisma(client)` from
`@fitzzero/quickdraw-core/prisma` makes the tracked client from any Prisma
client; apply it last.

- Every handler runs in a unit of work. Each `create`, `update`, `upsert`,
  `delete`, `createMany`, `updateMany` and `deleteMany` made through `db` is
  recorded with its row ids, merged per row, and handed to the flush sinks
  once the response has been sent, with one revision per flush. A handler
  may return `db.task.update(...)` without awaiting it.
- A write that certainly changed nothing is not recorded, so it sends no
  frame, no collection delta, no topic change and no `refreshEntry`: an
  `updateMany`, `updateManyAndReturn` or `deleteMany` that matched no row,
  and a `data` (or an upsert's `update`) with nothing to write, `{}`. An
  upsert with `update: {}` ("make sure this row exists") reads the row
  first in its place: one statement when the row is there, and the upsert
  after it when it is not. Every other write is recorded, one that sets a
  column to the value it already held too: the values the framework reads
  before a write cannot prove it changed nothing, since another write may
  land between that read and the write.
- Writes inside `db.$transaction` join the unit only when it commits; a rollback
  drops them. Call `server.access.refresh(userId)` after the transaction that
  changed a user's grants, never inside it: it reads them outside the
  transaction, so before the commit it finds the old ones. Prefer the
  interactive form (`db.$transaction(async (tx) => ...)`): an array-form
  `db.$transaction([...])` has no transaction client, so the rows a `deleteMany`
  or `updateMany` in it reads first, and the old values an `update` that moves a
  row or changes who may see it reads first, are read outside the batch, and
  rows its earlier statements changed may be missed (a development warning names
  the model and operation).
- When the database's answer to a write or a COMMIT gets lost, the app's code
  hears an error, and nobody knows whether it's stored. The server looks for the
  row, and once it's stored, every page that has it open gets it like any other
  write. So an app has little to do:
  - Let the error go on to the caller, who hears `TIMEOUT`. The page keeps what it
    shows, looks by itself, and says what became of it.
  - Don't look for the row, and don't touch it. The server does that.
  - Do it again only when twice does no harm. To take somebody out or to set a
    value does none. To count up does: twice 1 is 2. So does a create, which is
    there twice, unless the page has made its id (`newId()`). Then the second one
    says `CONFLICT`, which means that it's there. What must not be there twice
    gets such an id. The server finds a row by it, too. Outside of a transaction
    nobody can find a create without one.
- What such a write has taken from somebody stays taken, too: whoever is out hears
  nothing that is written later. When the database says nothing for a second, only
  the pages of the people concerned connect anew. What an app does by hand after a
  commit doesn't run then. For those people their closed connection makes up for
  it, and anything else that has to happen belongs in a `finally`.
  An app with a driver of its own says once which errors leave a write open:
  `trackPrisma(client, { isUnknownOutcome: (error) => ... })`.
  [Whoever loses something by such a write](https://github.com/fitzzero/quickdraw/blob/main/docs/deploying.md#whoever-loses-something-by-such-a-write)
  has how long somebody can still read what.
- A transaction nested in an interactive one,
  `tx.$transaction(async (inner) => ...)`, runs as a savepoint of it
  (Prisma 7) and is tracked the same way: its writes join the transaction
  around it when the savepoint is released, and are dropped when it rolls
  back, even when the transaction around it catches the error and commits.
  Inside a transaction's callback, write through its client (`tx`,
  `inner`) what must commit or roll back with it. Work on `db` there runs
  outside the transaction, on a connection of its own, and is tracked as
  such: a write (a `createMany` or `updateMany` too) commits at once, and a
  `db.$transaction` of its own commits on its own, so their frames are sent
  whatever the transaction then does. (A database with one connection, as
  PGlite in tests, runs that work only once the transaction ends.) A
  transaction's client writes to its own transaction wherever it is used,
  inside another transaction's callback too, and once that transaction
  ended its writes are refused, as Prisma refuses them. An array-form
  `$transaction([...])` begun on either client is a transaction of its
  own, as Prisma runs it: the root client's operations in it commit with
  it, while one made on `tx` in it runs in `tx`'s transaction (the
  tracking hook awaits it there; Prisma alone would run it in the batch).
- Write many rows in one statement when every row gets the same data
  (`updateMany`, `createMany`). When each row's data differs (moving tasks
  to different projects, say), write each row by id inside an interactive
  transaction: inside `db.$transaction(async (tx) => ...)`, loop over the
  rows and await `tx.task.update({ where: { id }, data })` for each. Neither
  the N+1 warning nor `no-db-call-in-loop` counts those writes.
- A service lists the other models its handlers write
  (`writes: ["taskLabel"]`); the `no-foreign-write` lint rule checks it.
- Jobs, scripts and webhooks wrap their writes in `qd.run(fn)`, which
  flushes before it returns. A write made outside any unit of work flushes
  on its own on the next tick, with a development warning. Inside a
  handler `qd.run` joins the handler's unit; background work the reply does
  not wait for (a mail sent after a message, and the note that it went out)
  runs in `qd.run(fn, { detached: true })`, a unit of its own that flushes
  when `fn` settles (catch what the promise rejects with: nothing awaits it).
  Before any server exists (a seed at boot, before `createServer`),
  `qd.run(fn)` still runs `fn` in a unit of its own, and its writes reach no
  one: no socket can be subscribed yet (behind a cluster, write after
  `createServer` when other nodes' subscribers must hear of it).

<!-- example: apps/api/src/jobs/overdue.ts#run -->

```ts
export async function markStale(before: Date): Promise<number> {
  // a job's writes flush to subscribers when qd.run settles, as a method's do
  const { count } = await qd.run(() =>
    db.task.updateMany({
      where: { status: "open", updatedAt: { lt: before } },
      data: { status: "stale" },
    }),
  );
  return count;
}
```

- A helper that writes takes the tracked client by its type. `trackPrisma`
  returns `Tracked<C>`: still a `C` wherever one is asked for, while the
  untracked client is no `Tracked<C>`. Type the helper's client
  `Tracked<PrismaClient>`, or `TrackedTransaction<PrismaClient>` when it
  may also run inside `db.$transaction(async (tx) => ...)`, whose `tx` is
  one (`db` is one too), and the untracked client passed to it is a type
  error. A helper typed `PrismaClient` takes either client. Both types are
  type-only, on `./prisma` and on the root export, so a shared package
  names them without Prisma. `no-untracked-write` reads the type too, when
  the file imports it from quickdraw (under any name): a parameter, a
  destructured binding or a class member so typed may be named `prisma`.

<!-- example: apps/api/src/jobs/overdue.ts#helper -->

```ts
import type { TrackedTransaction } from "@fitzzero/quickdraw-core/prisma";
import type { PrismaClient } from "@project/db";

// takes the tracked client, or a transaction's: passing the untracked `prisma` is a type error
export async function reopenStale(
  client: TrackedTransaction<PrismaClient>,
  projectId: string,
): Promise<number> {
  const { count } = await client.task.updateMany({
    where: { projectId, status: "stale" },
    data: { status: "open" },
  });
  return count;
}

export async function restoreProject(projectId: string): Promise<number> {
  return await qd.run(() =>
    db.$transaction(async (tx) => {
      await tx.project.update({ where: { id: projectId }, data: { archived: false } });
      return await reopenStale(tx, projectId);
    }),
  );
}
```

- Not seen: the related rows of a nested write
  (`{ labels: { create: [...] } }`, which warns in development), raw SQL and
  database cascades. A foreign key a nested write sets on the written row
  (`project: { connect }`, `parent: { disconnect: true }`) is seen: such an
  `update` or `upsert` reads the row's interested columns first, one more
  statement. Before deleting a row, delete or clear through `db` the rows
  a cascade would take with it (for the admin kit's `adminDelete`, in its
  `prepare`). Record raw SQL with
  `ctx.touch("task", ids)`, or `{ removed: true }` for deleted rows. A touch
  inside a transaction's callback joins that transaction, as a write
  through `tx` there would: touch a root `db.$executeRaw` made there after
  the callback, or the transaction's rollback drops it. A job
  gets the same `touch` from `qd.run`, whose `fn` receives
  `{ touch, log, principal: null }`:

<!-- example: apps/api/src/jobs/overdue.ts#touch -->

```ts
export async function spreadOrdinals(projectId: string): Promise<void> {
  await qd.run(async (ctx) => {
    const rows = await db.$queryRaw<{ id: string }[]>`
      UPDATE "Task" SET "ordinal" = "ordinal" * 2 WHERE "projectId" = ${projectId} RETURNING "id"`;
    // raw SQL is invisible to the tracked client: record the rows it changed
    ctx.touch(
      "task",
      rows.map((row) => row.id),
    );
  });
}
```

- Tracked models need a string `id` column; writes to other models pass
  through untracked, with one warning. Membership and junction tables
  included: give them `id String @id @default(cuid())` and keep the pair
  unique with `@@unique([...])`, never a composite `@@id`. `createServer`
  checks, at start, every model a policy, a membership table or a `via`
  junction depends on, and logs `[quickdraw:untracked-access-model]` as an
  error, in every environment, for one it cannot track; a test app made
  with `strictWarnings` fails to start.
- `createServer({ flushSink })` adds the app's own sinks (an audit log, say);
  `createRecordingSink()` on `./testing` records what is flushed, for tests. In one
  case nobody knows a deleted row's id: the delete named another unique key, and
  the database's answer got lost. Then `id` is a name such as `?{"email":1}`, which
  no row has. It holds the key's columns, and none of its values.

## Projections and entity subscriptions

A projection is the wire shape of a row (design: section 6). Its keys decide
what a read selects, so a row is never read wider than what is sent:

<!-- example: apps/api/src/services/examples/projections.ts#projections -->

```ts
import { crud, inherit } from "@fitzzero/quickdraw-core/server";

export const taskService = qd.defineService(task, {
  model: "task",
  access: inherit({ from: projectContract, via: "projectId" }),
  // answers "not modified" from the row's own time
  versionColumn: "updatedAt",
  // a write to a subtask sends its parent again
  affects: [{ service: task, id: "parentTaskId" }],
  project: {
    // a relation count: read with select, built by a pure, synchronous map. Read the relation's
    // ids, which Prisma fetches for the rows read only; its _count aggregates the whole TaskLabel
    // table (a GROUP BY over every row) on every snapshot and flush
    card: {
      select: { title: true, status: true, labels: { select: { id: true } } },
      map: (row: { id: string; title: string; status: string; labels: { id: string }[] }) => ({
        id: row.id,
        title: row.title,
        status: row.status,
        labelCount: row.labels.length,
      }),
    },
  },
  methods: {
    // the kit's get reads the entity's keys only, and sends dates as ISO strings
    ...crud.handlers(task, { access: { get: { entry: "Read" } } }),
    // returns the database row `map` takes: the framework builds the card from it
    card: {
      access: { entry: "Read" },
      handler: ({ input, db }) =>
        db.task.findUniqueOrThrow({
          where: { id: input.id },
          select: { id: true, title: true, status: true, labels: { select: { id: true } } },
        }),
    },
  },
});
```

- A count over a relation reads the relation's ids (`labels: { select: { id: true } }`)
  and counts them in `map`: Prisma reads them for the rows read only (a
  second SQL query, `WHERE "taskId" IN (...)`). Its `_count` compiles to a
  `GROUP BY` over the whole relation table, joined in, on every snapshot,
  page and flush that reads the projection. For a relation too large to read
  (a chat's members), keep a counter column that the writes maintain.
- A projection's keys come from its schema's JSON Schema (Zod 4.2 or later),
  or from `project: { <name>: { keys } }`; a service whose projection has
  neither fails when it is defined. A handler returning a projection returns
  rows (a `Date` is fine where the wire has a string, a Prisma `Json` column
  (`JsonColumnValue`) where it has an object, an array or a record, and
  extra columns are dropped); with `map`, it returns what `map` takes.
- Fields the contract's `fields` map puts above the caller's level on a row
  are stripped from that caller's copy, after any shared run. Only a
  projection output is stripped per caller (`"entity"`, a named projection,
  and `nullable(...)` or `listOf(...)` of one): a method whose output is a
  schema of its own sends what that schema declares to every caller its
  access admits, so a tiered key the schema declares, at any depth (`email`
  in a hand-written `{ id, name, email }`, or in `{ user: { id, email } }`),
  reaches callers below its level. When a server is made, each such method
  raises the development warning `[quickdraw:tiered-field-in-output]`
  (thrown by `createTestApp({ strictWarnings: true })`, so the test app
  fails to start): answer `"entity"` or a projection, or drop the key from
  the schema. Not warned: a method whose access admits no caller below the
  field's level (`{ service: "Admin" }` with the Admin bypass on,
  `{ entry: L }` with `L` at the field's level or above), and a kit's
  methods, which strip their own replies. An output without JSON Schema
  (Zod 3) cannot be reduced, so in development each tiered key its replies
  carry raises the warning when a reply first carries it.
- `affects` names rows of other services a write changes too
  (`{ service, id: column }`, or `{ service, id: (row) => ids, columns }`);
  they are sent again after the flush, one hop.
- `qd.<service>.useEntity(id)` subscribes with `qd:sub { s, ids, revs? }` (up
  to 500 ids per batch), which authorizes every id in one lookup, reads the
  allowed rows in one query and joins the room of each row found for the
  subscriber's level. A socket is never in the room of a row it could not
  read.
- After each flush, subscribers get `qd:e`: `{ t: "u", s, id, rev, d }` with
  the whole row (a create, a touch, a projection with `map`, an `affects` row),
  `{ t: "p", s, id, rev, d }` with the changed fields only (an update of plain
  projection fields), or `{ t: "r", s, id, rev }` (a delete). One read per
  service per flush, none when no room has subscribers, and each frame is
  stripped once per subscriber tier.
- "Not modified" (for `qd:sub` and for queries returning one projection row
  by `id`) comes from `versionColumn`, or from an in-process change log of
  recent flushes. The change log sees only this process's writes: an app
  running several processes without a Socket.IO cluster adapter declares
  `versionColumn`s or passes `changeLog: false`. For a query, it comes only
  when its form checked the row `id` names (an `entry` form on `id`, a
  `scope` form on the service's own rows by `id`, `{ service: "Admin" }`),
  for a caller the service's `Admin` bypass passes, or for a `rowless`
  method under a form that checks no row (`"public"`, `"authenticated"`,
  `{ service: L }`): it answers before the handler runs, so it would tell
  any other caller that the row exists and has not changed. Any other
  query runs its handler. A service whose `fields` give some levels more than
  others never answers it: the row is read, so whoever opens it again gets the
  fields of the level they have now. A `qd:sub` then costs one read of all its
  rows.
- Revisions are microseconds since the epoch: a flush takes
  `max(Date.now() * 1000, last + 1)`. Clients compare them as numbers.
- Behind a cluster adapter (`setupRedisAdapter`), every touched row is read
  (deleted ones too) and sent, whole, decided by the row as read at flush
  time, since other nodes' rooms are not visible and frames from two nodes
  can arrive out of order; access changes and refreshed grants are
  broadcast to every node, and a flush sends its frames once every node
  applied them (without waiting while a node does not answer, fail-open).
  Flushes take their revisions from a counter in the cluster's Valkey, on
  Valkey's clock in microseconds, so revisions from all nodes are one order;
  its key needs persistence or replication. A node whose Valkey connection
  comes back has its clients reconnect to catch up. Give each deployment its
  own Valkey, or its own `cluster.keyPrefix` (which `setupRedisAdapter` takes
  as its key): a node applies only its own deployment's events (once every
  deployment that shares the Valkey runs this version), and a Valkey's `db`
  does not separate pub/sub.
  [docs/deploying.md](https://github.com/fitzzero/quickdraw/blob/main/docs/deploying.md) has the wiring, what holds across
  nodes, what it costs, what happens when a node or Valkey stops
  answering, and a production checklist.

## Collections and change topics

A collection is the rows of one service grouped by a scope value (design:
section 7). The contract declares it; the service says whose policy
authorizes a scope:

<!-- example: apps/api/src/services/examples/collections.ts#contract -->

```ts
export const task = defineContract("taskService", {
  describe: "Tasks on a project's board.",
  entity: taskSchema,
  projections: { card: cardSchema },
  methods: { ...crud.contract({ entity: taskSchema, get: true }) },
  collections: {
    byProject: {
      describe: "A project's open tasks, in board order.",
      // a column holding the scope value
      scope: "projectId",
      // the projection each item is sent as
      item: "card",
      // membership: only open tasks
      where: { status: "open" },
      // ends in "id": the keyset cursor
      order: [
        ["ordinal", "asc"],
        ["id", "asc"],
      ],
      // sent for the whole scope
      index: ["ordinal", "assigneeId"],
      views: { mine: (row, who) => row.assigneeId === who.userId },
    },
    // each user's own
    assigned: {
      describe: "The tasks assigned to a user.",
      scope: "assigneeId",
      item: "card",
      order: [["id", "asc"]],
    },
  },
});
```

<!-- example: apps/api/src/services/examples/collections.ts#service -->

```ts
import { crud, inherit } from "@fitzzero/quickdraw-core/server";

export const taskService = qd.defineService(task, {
  model: "task",
  // derived from the anchor
  access: inherit({ from: projectContract, via: "projectId" }),
  collections: {
    // Read on the project opens its scope
    byProject: { anchor: projectContract },
    // a user opens only the scope that is their id; its items still follow access above
    assigned: { scopeAccess: "self" },
  },
  // opens the service topic to Read grants; closed without it
  watchAccess: { service: "Read" },
  methods: { ...crud.handlers(task, { access: { get: { entry: "Read" } } }) },
});
```

- `scope` is a string column, or `via({ model, entry, scope })` for scopes
  that come from a junction table (a chat in each member's list). `order`
  ends in `id`; `limit` (default 100) and `maxLimit` (default 500) size its
  pages; `where` filters membership; `access` is the level needed on the
  anchor (default `Read`).
- `where` gives a column the value it must equal (`{ archived: false }`), any
  of several (`{ status: { in: ["open", "doing"] } }`) or none of several
  (`{ status: { notIn: ["done", "cancelled"] } }`). It is a constant of the
  contract, and a write that changes such a column moves the row in or out of
  the list live. A list holds strings and numbers of the column's type, at
  least one. As in SQL, a row whose column is null is in neither an `in` nor a
  `notIn` list; `{ assigneeId: null }` holds the rows without a value. In
  Postgres an index on `(projectId, status)` serves both columns for `in`, but
  only `projectId` for `notIn`: name the values to keep when the values left
  out hold most of the rows.
- A junction write adds or removes its entry in the one scope it links.
  Over the item service's own `members` table (a `members` read of the
  policy, alone or inside `anyOf`, whose `entry` is the via's `entry` and
  whose `user` is the via's `scope`), a link counts only when its
  role gives at least the collection's `access`: a role change across that
  line adds or removes the entry, and a link below it is in no page, count,
  index, `qd:col:items` or scoped search. When the item reads the junction
  (a chat's `memberCount`), declare
  `via({ model, entry, scope, refreshEntry: true })`: every junction write
  then also sends the entry again, `updated`, to each scope that still
  holds it, for one more read of the item per flush.
- `qd:col:sub { s, c, scope }` authorizes the scope through its anchor's
  policy, then answers a page and joins the scope's room; flushes send `qd:c`
  deltas to it (`added`, `updated`, `patched`, `removed`, or `reset` for more
  than `bulkThreshold` rows, default 200). A `"self"` scope is the
  subscriber's own user id: its items are stripped at `Read`, and it may not
  declare a higher `access`. On a service with an access policy its items
  still follow that policy: a page, `qd:col:items` and every flush hold only
  the rows its user may read at `Read`. A row the user loses goes out
  `removed`, and a change to their membership of a parent row (or a reload
  of their grants) sends `reset`, so the list loads again; a client that
  resumes the list after such a change reads a page. A change to a parent
  row's own access columns (a project's owner or access list) reaches an
  open list only at the rows' next write; whoever opens the list again, or
  resumes it, reads a page.
- `requires: { service: L }`, beside `anchor` or `scopeAccess`, also asks
  for a service-wide grant of at least `L` on the collection's service, as
  its methods under `{ service: L }` do: both checks must pass, and a
  service-wide `Admin` passes either. It is for a list whose methods need
  the grant, `mine: { scopeAccess: "self", requires: { service: "Read" } }`
  beside methods under `{ service: "Read" }`; a list whose rows its users
  read by their level on each row (`assigned` above) takes none. Without
  the grant, `qd:col:sub` (cursor pages included), the scope's change
  topic and a search kept to the scope are `FORBIDDEN`. The grant comes
  from the socket's principal, never a read: when the user's grants reload
  below it (`server.access.refresh`, a tracked write of the grants column,
  on any node), each of their sockets leaves the scope with `qd:revoked`
  (`reason: "access"`) and gets nothing more of it. A collection without
  `requires` is unchanged.
- Items are visible to everyone in an anchored scope: no per-row policy or
  field tier applies inside it. Derive the item service's own access from
  the anchor (`inherit` from it, as above): a per-row policy on the item
  service (an owner column, a row's access list) is not applied to an
  anchored scope's items, so a row it would hide still reaches everyone in
  its scope. A `"self"` scope is the exception: its items follow the item
  service's policy for its user.
- `index` sends one small row per member (`[id, rev, ...fields]`, up to
  50,000) with the first page, so the client knows the whole membership and
  order at once; `views` are pure predicates over index rows the client runs.
  When a collection declares `index`, every `order` column but `id` must be
  an index field.
- A deleted anchor row (a project, for its tasks) closes its scopes with
  `qd:revoked`; `qd.collections.reset(contract, collection, scope)` resets a
  scope after a change tracked writes cannot describe.
- `qd:watch { s, topic }` joins a change topic: `{collection}:{scope}`,
  authorized like a subscribe to that scope, or `service`, which changes
  whenever any row of the service does, or a row of a model it lists in
  `writes` (a game's high scores, which no service owns). A query declares
  `watch: "service"` to be invalidated by it. A query over some of those
  models names them, `watch: { service: ["gameScore"] }` (type
  `ServiceModelsWatch`; the service's `model` and models in its `writes`;
  `defineService` refuses others), and
  is invalidated only after a flush that wrote one of them: high scores are
  not read again when a chat membership the same service writes changes.
  It is the same topic: its `qd:changed` frame names the models that
  changed it (`models`). The service topic is closed
  (`FORBIDDEN`) unless the service declares `watchAccess` (`"public"`,
  `"authenticated"` or `{ service: level }`). A watcher that loses access
  leaves the topic after one last `qd:changed`. A watch whose access
  changed while it was answered is authorized again before it joins the
  topic, with the socket's principal as it is then, and answered
  `FORBIDDEN` when it lost access; it hears nothing until it joins. Entity
  and collection subscribes re-check the same way, with the grants the
  socket holds then (a grant lowered mid-subscribe denies, a raised one
  answers at its level), but from inside their room, which they need to
  catch every change after the snapshot they read: a frame sent while they
  re-check can reach a socket that is then refused, and the client drops
  it with the refusal.
- The socket rate limiter does not count subscription events; each socket
  runs `qd:sub`, `qd:col:sub`, `qd:col:items` and `qd:watch` in a lane
  instead: `limits.subscriptions` (8 at once, 64 waiting), then
  `RATE_LIMITED`. A socket holds at most 10,000 entity ids, 1,000
  collection scopes, 1,000 topic watches and 500 stream feeds at once:
  one more is `CONFLICT` (a `qd:sub` whose new ids would pass the cap is
  refused whole, and a row that batches running at once left no room for
  is answered `CONFLICT` on its own), one held already never counts again,
  and `qd:hello`
  announces the caps (`limits.subscriptions.maxEntityIds`, `maxScopes`,
  `maxTopics`).

## The server and its transports

Most apps let `defineApp` make their server
([An app in one file](#an-app-in-one-file)). This is what stands below it, for
whoever puts one together by hand. `qd.createServer` attaches to the Express app
and HTTP server the app already owns, and never listens or exits the process
itself:

<!-- example: apps/api/src/server.ts -->

```ts
import { createGrantsLoader, socketAuth } from "@fitzzero/quickdraw-core/server/auth";
import express, { type Express } from "express";
import { db, prisma } from "@project/db";
import { jwtSecret, sessions } from "./auth";
import { qd, type AppPrincipal } from "./quickdraw";
import { labelService } from "./services/label";
import { projectService } from "./services/project";
import { taskService } from "./services/task";

// the web app's origins: CORS, and the pages that may open a socket with the session cookie
const webOrigins = ["http://localhost:3000"];
const services = [labelService, projectService, taskService] as const;

export const app: Express = express();

export const server = qd.createServer({
  // the HTTP transport is mounted on it: POST /qd/{service}/{method}
  app,
  services,
  db,
  cors: { origin: webOrigins, credentials: true },
  auth: {
    // the session cookie the auth routes set, else a bearer token (`auth.token`); none is anonymous
    authenticate: socketAuth({
      sessions,
      jwtSecret,
      allowedOrigins: webOrigins,
      loadPrincipal: (userId): AppPrincipal => ({ userId, kind: "user" }),
    }),
    // what is on the user's row, over what SERVICE_DEFAULT_ACCESS gives everybody
    loadServiceAccess: createGrantsLoader({
      prisma,
      serviceNames: () => services.map(({ name }) => name),
    }),
    // a tracked write to User.serviceAccess refreshes that user's open sockets
    serviceAccessSource: { model: "user", column: "serviceAccess" },
  },
  // close on SIGTERM and SIGINT; the process is never exited
  handleSignals: true,
});

// every service has started, or this says which one couldn't
await server.ready;
server.httpServer.listen(4000);
```

Its sessions, its secret and the check of a bearer token, `apps/api/src/auth.ts`.
Sessions are issued by the auth routes, mounted on the same `app` (see the
[auth routes kit](#auth-routes-kit)). `verifySession` checks a bearer token
against the session store on every call (`bearerAuth`), so a signed-out or
revoked session stops at once:

<!-- example: apps/api/src/auth.ts -->

```ts
// What a server that is put together by hand needs of its sign-in, for the
// README's examples of `createServer` and of the MCP registry.

import { bearerAuth, prismaSessions } from "@fitzzero/quickdraw-core/server/auth";
import { prisma } from "@project/db";
import type { AppPrincipal } from "./quickdraw";

/** Signs the session JWTs: one secret for the auth routes and `socketAuth`, 32 characters or more. */
export const jwtSecret = process.env.JWT_SECRET ?? "";

/** The sessions the auth routes issue, in the table `Session`. */
export const sessions = prismaSessions(prisma);

/**
 * The agent a bearer token signs in, or `null` for no token: checked against
 * the session store on every call, so a signed-out or revoked session stops
 * at once. An agent, so methods with `kinds: ["user"]` refuse it. Never
 * `verifyJWT` alone, which checks no session.
 */
export const verifySession = bearerAuth({
  sessions,
  jwtSecret,
  loadPrincipal: (userId): AppPrincipal => ({ userId, kind: "agent" }),
});
```

It serves every service over three transports (design: sections 3, 8 and 10):

- **Socket.IO** (protocol 5): a client connects with
  `auth: { token, qd: { protocol: 5, client } }`, receives `qd:hello` with the
  server's limits, who it acts for and the server's id (`serverId`, new
  each time a server starts: a reconnect that brings another one reached a
  restarted server, or another node), and calls through `qd:call` and
  `qd:cancel`. Every socket gets the same few listeners however many methods
  the services have. The JSON-only parser is the default; `binary: true`
  restores the stock one. The socket rate limiter is on by default (600
  events per minute per socket; channels, cancels and subscription events not
  counted); configure it with `rateLimit`, or turn it off with
  `rateLimit: false`. `rateLimit.keyBy: "principal"` gives a signed-in user
  one budget across all their sockets (an anonymous socket keeps its own);
  `rateLimit.exemptKinds: ["agent", "runner"]` never counts a socket whose
  principal is of one of those kinds; `rateLimit.skip(eventName, args,
socket)` passes any other event uncounted. `createServer` throws a
  `TypeError` for an unknown `keyBy`, an `exemptKinds` that is not a list of
  kinds, or `keyBy` with `keyGenerator`. A call over the limit is answered
  `RATE_LIMITED` with `data.retryAfterMs` (4.x clients get 4.1's reply).
  The limiter's budgets are in memory on each node: behind a cluster
  adapter, `keyBy: "principal"` shares one budget only among a user's
  sockets on the same node, and a restart empties them.
  There is no default CORS origin: pass `cors`.
  `peers: true` serves peer links between the clients of an app room
  ([Peer links](#peer-links)).
  Socket.IO's connection state recovery is refused: `createServer` throws
  for `socket: { connectionStateRecovery }`, since a recovered socket would
  come back with its principal and rooms without authenticating again, so a
  revoked session or a lowered grant would return. Clients resume by
  revision on every reconnect instead.
- **HTTP**: `POST /qd/{service}/{method}` with the input as a JSON body and
  `Content-Type: application/json` (required, even without a body, so a
  cross-site page cannot use a session cookie without a CORS preflight). The
  principal comes from the session cookie (`__Host-session` over HTTPS,
  `session` over plain HTTP or with `COOKIE_DOMAIN`, as the auth routes name
  it) or an `Authorization: Bearer` token through the same
  `authenticate`, which is told which one the transport chose
  (`request.credential`): `socketAuth` answers a cookie sent from a page
  outside `allowedOrigins` with `FORBIDDEN`, as it refuses such a socket.
  The cookie is `auth.token` only for `socketAuth`'s `authenticate`; any
  other finds it in `request.sessionCookie` alone, and `auth.token` holds
  only a bearer token. The reply is `{ ok: true, d }` or
  `{ ok: false, e: { code, message, data? } }` with the code's HTTP status.
  Works on Express 4 and 5, and on a bare Node server. Move it with
  `http: { path }`, turn it off with `http: false`, or mount
  `createHttpRouter({ dispatcher, auth })` yourself. It has no rate limit of
  its own: on Express, set `http: { rateLimit: createCallLimiter() }` (from
  `./server/express`), which refuses with the `RATE_LIMITED` reply. An app
  without sockets makes its dispatcher with
  `createDispatcher({ services, db, serviceAccessSource })` when users'
  grants are stored in a column (the admin kit protects that column only
  where the dispatcher names it, as `createServer` does from
  `auth.serviceAccessSource`), and `createHttpRouter` throws when its
  `auth.serviceAccessSource` is not its dispatcher's. An MCP process made
  with `createDispatcher` names it the same way.
- **In process**: `server.dispatcher.caller(principal)` or
  `qd.caller(principal)`: `await qd.caller(user).taskService.rename(input)`,
  typed by the `contracts` of `initQuickdraw`'s types. A principal that
  carries no `serviceAccess` gets the grants `auth.loadServiceAccess`
  loads, as a socket's handshake and an HTTP call do: at the caller's first
  call, and again at its next call after the server applied new grants to
  a user (`server.access.refresh`, a tracked write to
  `auth.serviceAccessSource`). One that carries grants (even `{}`) keeps
  exactly those. A load that fails rejects the call with `INTERNAL`.

`authenticate` takes one request (`{ transport, auth, headers, socket | req }`,
plus `credential` and `sessionCookie` on HTTP) for both transports and
returns a principal, a user id, or nothing for an anonymous caller; throwing
`QuickdrawError("UNAUTHENTICATED", ...)` (or `"FORBIDDEN"`) refuses: a
socket's handshake is refused `UNAUTHENTICATED`, which signs a quickdraw
client out, and an HTTP call is answered 401 (403 for `FORBIDDEN`).
Anything else it, or `loadServiceAccess`, throws is the server's failure
(its session store or database down): a socket's handshake is refused
`INTERNAL`, and a quickdraw client keeps the user and connects again by
itself, and an HTTP call is answered `INTERNAL` (500), which
`createServerCaller` rejects with. So a plain `Error` thrown for bad
credentials signs nobody out: in development the server warns once when
`authenticate` throws anything but a `QuickdrawError`
(`[quickdraw:authenticate-threw]`), and lint's `no-plain-error-refusal`
reports one thrown in an `authenticate` (or `socketAuth`'s `loadPrincipal`)
written where the server is made. On HTTP the session cookie is in
`auth.token` only for `socketAuth`'s `authenticate`.
Pass your own HTTP server as `httpServer` together with the `app` it was
created from (or with `http: false`).

`server.ready` resolves once every service has started (`onStart`,
[Services](#services)), at once when none has one; listen after it.

`server.close()` first ends what the services started, while their pages are
still connected. Then it disconnects every socket, waits for the calls still in
flight (a mutation runs to its end) and closes the HTTP server. It gives up
`shutdownTimeoutMs` (default 10 s) after it was called; behind a cluster adapter it
disconnects its own sockets first, while the adapter still reaches the other
nodes, so their rooms hear `left`, and waits for that presence work (at most
`cluster.timeoutMs`), so the app can close its Valkey clients next.
`handleSignals: true` calls it on SIGTERM and SIGINT. `server.rotate({ withinMs })` asks clients to reconnect
within a window; `server.access.refresh(userId)` reloads a user's grants,
puts them in force on every server, each of which then pushes `qd:access` to
its own pages of that user, and resolves the user's entity subscriptions again;
`server.access.disconnectUser(userId, { sessionId? })` ends a user's (or one
session's) sockets, on every node behind a cluster adapter, and tells the
services' `onDisconnectUser`. `qd.disconnectUser` is the same.

### The 4.x legacy shim

With `legacyWire: true`, a client that connects without `auth.qd` is served
as a 4.x client instead of being refused with `PROTOCOL_MISMATCH`. The shim
serves request/response calls only: `socket.emit("taskService:get", payload, ack)`
runs through the 5.0 pipeline and is answered in the 4.x `ServiceResponse`
shape, `{ success: true, data }` or `{ success: false, error, code }`, with
the HTTP status of the error code as `code`. A call through the shim runs
with the `ctx.socketId` and `ctx.rooms` of the socket it arrived on, so a
handler can put a 4.x client in an app room; it leaves its rooms when it
disconnects, and `onRoomLeave` and presence hear it as they hear a 5.0
socket. 4.x subscriptions, collections and channels are not served, and a
contract's events reach only 5.0 sockets: delivering events to 4.x
listeners stays the app's own raw emit to the room until those clients
speak protocol 5. Each service, method and principal kind that calls
through the shim is logged once at `warn`, so the remaining 4.x clients can
be found.

A service renamed during the migration keeps its old name for 4.x clients
through aliases: with `legacyWire: { aliases: { taskService: "cardService" } }`,
`socket.emit("taskService:get", payload, ack)` runs `cardService.get`, with
that method's validation, access and `onCall` (grants are read under
`cardService`, never under the old name). Its log line names the alias, once
per old name, method and principal kind, so the app can see when the old name
is no longer called. Each alias must name a registered service and must not be
one itself, or `createServer` throws. Only 4.x events are aliased: a protocol-5,
HTTP or MCP call to `taskService` finds no service.

### MCP bridge

`@fitzzero/quickdraw-core/server/mcp` serves the services to AI agents as MCP
tools generated from their contracts at startup: one tool per method, named
`{service}_{method}`, described by the method's `describe` text (without
one, by `service.method (kind)`, which tells an agent nothing), with the
input schema's JSON Schema as its arguments and `readOnlyHint` on every
query. The API docs print each method's default tool name and its read-only
hint. Every tool call goes through the dispatcher with transport `"mcp"`,
so input validation and access checks apply as on a socket. Queries share
a concurrency lane per caller (16 run and 64 wait by default, the
dispatcher's `limits`, then `RATE_LIMITED`): a stdio process, and on HTTP
a bearer token, a user without a token, or the address of an anonymous
caller (Express's `req.ip`, an IPv6 address by its /56). Behind a proxy,
set Express's `trust proxy`, or every anonymous caller shares the proxy's
lane. A `principal` hook that authenticates by anything but the bearer
token (a cookie, an API key header) must refuse a request whose bearer
token it does not verify, or a caller makes a lane per made-up token. The
HTTP routes have no rate limit of their own: limit them per address, as
below (`createPublicApiLimiter` answers 429 with `{ error }`, neither a
JSON-RPC error nor the 4.1 routes' `{ success: false, code }`). A method
whose input cannot describe itself as JSON Schema stops the registry at
startup, naming the method, unless it is excluded.

For an agent on a developer's machine, `startMcp` is all of it
([An app in one file](#an-app-in-one-file)). By hand, and over HTTP:

<!-- example: apps/api/src/mcpRegistry.ts#mcp -->

```ts
import { createPublicApiLimiter } from "@fitzzero/quickdraw-core/server/express";
import {
  createMcpHttpRouter,
  createMcpRegistry,
  createMcpStdioServer,
} from "@fitzzero/quickdraw-core/server/mcp";

const summarizeInput = z.object({ projectId: z.string() });

const registry = createMcpRegistry({
  services: [projectService, taskService],
  dispatcher: server.dispatcher,
  // an agent acting for the user of a session token, checked on every call; no token is anonymous
  principal: (request) =>
    verifySession(request.transport === "http" ? request.token : process.env.AGENT_TOKEN),
  // handlers read it as ctx.mcp
  context: () => ({ scopes: ["tasks"] }),
  // or include: [...]; name: (service, method) => ...
  exclude: ["projectService.invite"],
  customTools: [
    {
      name: "summarize",
      description: "Counts the tasks of a project.",
      // validated before the handler runs, and types `arguments`
      inputSchema: summarizeInput,
      // access: "authenticated" is the default; "public" lets anonymous callers in
      handler: async ({ arguments: { projectId }, caller }) =>
        `${String(await caller.taskService.countOnBoard({ projectId }))} tasks`,
    },
  ],
});

// POST /mcp is MCP's Streamable HTTP transport, for a client such as Claude Code:
//   claude mcp add --transport http my-app https://host/mcp --header "Authorization: Bearer $TOKEN"
// and GET /mcp/tools, POST /mcp/invoke are 4.1's routes. None has a rate limit of its own, so limit
// them per address (never by the bearer token, which nothing has checked yet)
app.use("/mcp", createPublicApiLimiter({ max: 600 }));
app.use(createMcpHttpRouter({ registry, name: "my-app", version: "1.0.0" }));
// in an MCP client's process
createMcpStdioServer({ registry, name: "my-app", version: "1.0.0" });
```

- **stdio** speaks JSON-RPC (MCP protocol version 2024-11-05). One process is
  one session: its queries share one concurrency lane, and
  `notifications/cancelled` cancels a call. When stdin ends, the calls still
  running finish and their replies are written before `closed` resolves
  (`server.close()` cancels them instead). Start its module through
  `bootstrapMcpServer(new URL("./mcp-server.js", import.meta.url))`, which
  sends console output to stderr so only the protocol reaches stdout.
- **HTTP**: `POST /mcp` is MCP's Streamable HTTP transport (protocol
  versions 2025-11-25, 2025-06-18 and 2025-03-26), which MCP clients such
  as Claude Code connect to, in its stateless, JSON-only form: a POST's
  JSON-RPC messages are answered in its response, one JSON body, and
  `initialize` answers the client's version when it is one of the three,
  else the latest. `initialize`, `ping`, `tools/list` and `tools/call` are
  answered as on stdio, and each call runs as the bearer token's principal,
  in its caller's lane. A request needs `Content-Type: application/json`
  (415 otherwise) and an `Accept` that allows `application/json` (406),
  and the `MCP-Protocol-Version` it names must be one of the three (400;
  without one it is 2025-03-26). Notifications and responses alone are
  answered 202. A batch is 2025-03-26's only, of at most 16 messages and
  one `tools/call` (400 otherwise), so a rate limit in front of the route,
  which counts a POST once, counts every call. The endpoint keeps no
  session: it never sends `Mcp-Session-Id` (one a client sends is
  ignored), and answers GET and DELETE 405 (`Allow: POST`). It serves no
  event stream, resumability or OAuth discovery. A client cancels a call by
  closing its request: `notifications/cancelled` names a request of an
  earlier POST, which a stateless server cannot find, so it does nothing.
  `createMcpHttpRouter({ name, version })` names the server in
  `initialize` (default `"quickdraw"` and quickdraw-core's version).
- 4.1's routes stay beside it: `GET /mcp/tools`, and `POST /mcp/invoke`,
  which takes `{ name, arguments }` and answers `{ success: true, data }`,
  or `{ success: false, error, code, data? }` with the code's HTTP status.
- A request from a web page (one with an `Origin` header) is answered 403
  on every route unless `createMcpHttpRouter({ allowedOrigins })` lists its
  origin (exact origins or anchored patterns, as `socketAuth` takes them;
  none by default); an MCP client sends no `Origin`. `allowedOrigins` adds
  no CORS headers: a page on another origin still needs the app's CORS
  setup. For a server on a developer's machine or a LAN,
  `allowedHosts: ["localhost", "127.0.0.1", "::1"]` also refuses a request
  for any other `Host`, which a DNS-rebinding page would send. An entry with
  a port matches that port only (a `Host` without one is for port 80 or
  443).
- An anonymous caller (the `principal` hook returned nothing) may call
  `"public"` methods, and custom tools that declare `access: "public"`; any
  other tool answers `UNAUTHENTICATED` before it runs.
- `tools/call` answers with one text: a string that the tool returns goes out
  as it is, with its line breaks and quotes, and any other value as indented
  JSON. `toToolResult` writes the same. (`POST /mcp/invoke` answers JSON, so
  a string is a JSON string in `data`.) A failed call reaches the agent as a
  tool error whose text is JSON carrying the code.
- The tool list is the registry's, the same for every caller: `tools/list`
  and `GET /mcp/tools` are not filtered by the principal, so an agent sees
  tools it may not call (and its call is refused). Keep a tool out of the
  list with `exclude` or `include`, per registry, and serve agents of
  different reach from separate registries.
- `kinds` sees only what the `principal` hook labels: `verifySession` above
  labels every MCP caller `kind: "agent"`, so a method with
  `kinds: ["user"]` refuses it. Check a session token against the store on
  every call (`bearerAuth`), never with `verifyJWT` alone, which a
  signed-out session still passes. A custom tool obeys the app's
  `initQuickdraw({ kinds })` too: without `kinds` of its own it admits the
  app's `defaultKinds` (its `kinds` without them), and it takes `kinds` of
  its own within `kinds` (`FORBIDDEN` for another kind, before its
  arguments are read); a `"public"` tool takes none. Custom tools served
  beside the services of apps that admit no kind in common stop the
  registry at startup, as does a tool without `kinds` beside apps whose
  defaults share none.
- To refuse a token, the `principal` hook throws
  `QuickdrawError("UNAUTHENTICATED")` (or `"FORBIDDEN"`): the call is
  answered `UNAUTHENTICATED` (401 over HTTP), logged at debug, as the
  caller's doing. Never put the token in the message. Anything else it
  throws, or a principal of the wrong shape, is the server's failure (its
  token store or database down), as it is from `authenticate`: the call is
  answered `INTERNAL` (500 over HTTP) and logged as an error, so an agent
  is never told that a token the hook could not check is refused. A hook
  that refuses with a plain `Error` therefore never tells the agent its
  token is bad: in development the registry warns once when its hook
  throws anything but a `QuickdrawError`
  (`[quickdraw:mcp-principal-threw]`), and lint's `no-plain-error-refusal`
  reports one thrown in a hook written where the registry is made.
  `bearerAuth` refuses with a `QuickdrawError`.

`bind` fills chosen arguments from who is calling instead of from the agent,
so an agent bound to one project cannot name another in its calls. Here an
agent's token names its project as a verified claim (`principal.claims`):

<!-- example: apps/api/src/mcpRegistry.ts#bind -->

```ts
// agents bound to one project: an agent's token names it as a verified claim
const projectAgents = createMcpRegistry({
  services: [taskService],
  dispatcher: server.dispatcher,
  // agent tokens only: anyone else is anonymous, and every tool here refuses them
  principal: (request) =>
    verifyAgentToken(request.transport === "http" ? request.token : process.env.AGENT_TOKEN),
  // filled from the claim on every call, and left out of every tool's arguments
  bind: { projectId: ({ principal }) => principal.claims?.projectId },
  include: ["taskService.create", "taskService.countOnBoard"],
  // the tools' public names: create_task and count_tasks
  name: (_service, method) => (method === "create" ? "create_task" : "count_tasks"),
});

// beside the first registry, at a path of its own: /agents, /agents/tools and /agents/invoke
app.use(createMcpHttpRouter({ registry: projectAgents, path: "/agents" }));
```

- Each bound argument is left out of the `inputSchema` of every method's tool
  whose object input has it: `create_task` lists `id` and `title`, and
  `count_tasks` takes no arguments. An object schema with `.meta({ id })`,
  which JSON Schema writes as a `$ref`, counts as the object it names; a
  schema made from it (`.optional()`, `.refine()`, `.default()` and the
  like) is not an object input. Every call of such a tool gets the binder's
  value before its input is validated, through `tools/call` and both shapes
  of `POST /mcp/invoke` alike, and a call of any other method's tool that
  sends a bound argument is `FORBIDDEN`. Only top-level arguments are
  bound.
- A call fails closed, before the method runs: `UNAUTHENTICATED` for an
  anonymous caller, and `FORBIDDEN` when the binder returns `undefined` or
  `null`, or when the agent sent the argument with another value. A binder
  that throws fails the call with `INTERNAL`, or with the code of the
  `QuickdrawError` it threw.
- `createMcpRegistry` throws at startup when a bound argument is in no
  selected method's object input (a misspelled name would leave the real
  argument to the agent), and when an input may hold it anywhere it cannot
  be filled (an input that is not an object, or a branch of a union or an
  intersection, behind a `$ref` too), which it names: leave that method
  out, or make its input an object.
- Custom tools are never bound, and neither are the calls their `caller`
  makes: a custom tool reads `principal` itself. `describeTools` and the API
  docs list the inputs as the contracts declare them, with nothing bound.
- Binding is not access control. The same principal reaches the method over a
  socket or HTTP with nothing bound, so the method's access must still
  confine it to its project.

An app that signs the caller in itself, such as its own MCP transport over
`callMethod` or an in-process assistant, passes the caller as `principal`
in the call's options, and the registry's `principal` hook is not asked:

<!-- example: apps/api/src/mcpRegistry.ts#signed-in -->

```ts
import { requireSession, sessionOf } from "@fitzzero/quickdraw-core/server/auth";
import { toToolResult } from "@fitzzero/quickdraw-core/server/mcp";

// the app's own MCP route: its sessions sign the caller in, as an agent of their user
const signedIn = requireSession(
  { sessions, jwtSecret },
  { loadPrincipal: (userId): AppPrincipal => ({ userId, kind: "agent" }) },
);

app.post("/assistant/:service/:method", signedIn, (req, res) => {
  void (async () => {
    const result = await registry.callMethod(req.params.service, req.params.method, req.body, {
      // no bearer token: the call's queries share its user's lane
      request: {
        transport: "http",
        sessionId: crypto.randomUUID(),
        token: null,
        headers: req.headers,
        req,
      },
      // the registry's principal hook is not asked; the user's grants load as qd.caller's do
      principal: sessionOf<AppPrincipal>(req).principal,
    });
    res.json(toToolResult(result));
  })();
});
```

- `principal: null` calls anonymously; without the key, the hook says who
  calls, as before. `registry.call` takes it as `callMethod` does. The
  `context` hook, bound arguments and the call's concurrency lane see the
  given principal, and `request` is still needed: the lane and `context`
  read it.
- A principal that carries no `serviceAccess` gets the grants the server's
  `auth.loadServiceAccess` loads, at each call, as `qd.caller` gives them;
  one that carries grants (`{}` included) keeps exactly those. The `principal`
  hook's principal is used as the hook returns it.
- It is an in-process option: neither `POST /mcp` nor `POST /mcp/invoke`
  reads a principal from a request's body.

Two more needs are met by the options above, with nothing added:

- **A tool set per kind of caller.** Make one registry per kind, each with its
  own `include`, `bind` and `principal`, and serve each at its own `path` or
  from its own stdio entry, as above. A registry's `principal` hook refuses
  the other kinds: throwing `QuickdrawError("UNAUTHENTICATED")` fails their
  calls with `UNAUTHENTICATED` and logs at debug; never put a token in the
  message.
- **Frozen public tools.** `name` gives a method's tool any public name, as
  `create_task` above. When agents depend on tool names and argument shapes
  that must never change, give that surface a contract of its own: its
  methods' inputs and `describe` texts are the frozen shapes, its handlers
  call the app's services through `ctx.services`, and a registry with
  `name: (_service, method) => method` serves it. Those calls carry the
  tool call's `ctx.mcp`, so a guard that reads it in a method they reach
  holds as it does on that method's own tool. The bridge never reshapes a
  tool's arguments on the way in: such a tool would be invisible to the API
  docs and to lint, which read the contracts.

## An app in one file

`defineApp` from `@fitzzero/quickdraw-core/server/app` takes what a server is:
its name, its database, its services and how one signs in. What every app would
write by hand beside that comes with the package. The [quick start](#3-the-server)
has the shortest one. This one says more (its guests are under
[Who signs in](#who-signs-in)):

<!-- example: apps/api/src/examples/app.ts#app -->

```ts
import { defineApp, rawBodyOf, validateRequest } from "@fitzzero/quickdraw-core/server/app";
import { requireSession, sessionOf } from "@fitzzero/quickdraw-core/server/auth";

const payment = z.object({ id: z.string() });

export const app = defineApp(qd, {
  name: "acme-tasks",
  database,
  services,
  // a function of the database, so that a test signs people in with its own
  signIn: ({ prisma }) => ({
    with: ["google", "demo", guests(prisma)],
    // who may: `email` is one that Google has verified, or null
    allow: ({ email }) => email?.endsWith("@example.com") ?? false,
    // what somebody new starts with, stored together with them or not at all
    onNewUser: ({ id }, tx) =>
      tx.project.create({ data: { name: "My first project", ownerId: id } }),
  }),
  // its own addresses, behind the sign-in's
  routes: (express, { keys }) => {
    express.post("/webhooks/payments", (req, res, next) => {
      // the very bytes that were signed: req.body written out again has others
      if (!isSigned(rawBodyOf(req), req.get("signature"))) {
        res.sendStatus(401);
        return;
      }
      // answers 400 by itself, with what is wrong with each field
      const body = validateRequest(payment, req.body, res);
      if (body !== undefined) {
        // `next` has the answer for errors: one line in the log, and never a word of it outside
        bookPayment(body).then(() => res.sendStatus(204), next);
      }
    });
    express.get("/me/name", requireSession(keys), (req, res) => {
      res.json(sessionOf(req).userId);
    });
  },
  // its own settings: a sentence for one that is wrong, and the server doesn't start
  problems: [(env) => (env.PAYMENTS_SECRET === undefined ? "PAYMENTS_SECRET is missing" : null)],
  // more pages that may ask, beside CLIENT_URL's and EXTRA_ALLOWED_ORIGINS': a host's previews
  allowedOrigins: () => [/^https:\/\/pr-\d+\.preview\.example\.com$/],
  // whatever else createServer takes
  server: { peers: true },
  // what an agent doesn't get
  mcp: { without: ["projectService"], exclude: ["taskService.create"] },
});
```

Nothing happens yet, and no setting is read, so any file may import it.
`await app.start()` then does this, in this order:

1. It reads `envFiles` with Node's own `process.loadEnvFile`, the first one
   first. What is set already stays, and a file that isn't there is no mistake.
   When `DOTENV_CONFIG_PATH` is set, that's the only one.
2. It starts the traces, once `OTEL_EXPORTER_OTLP_ENDPOINT` says where they go: a
   span for each call, with its queries inside. What they need is loaded only
   then, and a package that isn't installed is named.
3. It looks at all settings, says everything that is wrong with them, a line for
   each (`<what is wrong> — refusing to start`), and ends with 1.
   [The settings of an app](https://github.com/fitzzero/quickdraw/blob/main/docs/deploying.md#the-settings-of-an-app) has them in
   one table. Then it says the same way which tables and columns of the
   [sign-in](#who-signs-in) the Prisma schema lacks.
4. It makes the Express app: how many proxies to believe, the headers that
   protect a page (`helmet`'s), which pages may ask from another address (`cors`'),
   JSON up to 100 KB (`server: { http: { maxBodyBytes } }` says another limit),
   `/health`, `/api`, and the sign-in's [routes](#auth-routes-kit).
5. It makes the server, and mounts the two addresses of a [push service](#push-kit)
   among the `services`. Without a word in `server`, a signed-in user has one
   budget across all their pages, an agent is never counted, calls over HTTP are
   limited, and the log has the methods' numbers once a minute
   (`callStats: { top: 200 }`) and says when the server hangs (`stallWatchdog`).
   What `server` says of one of these changes that, and the rest of it stays.
6. The app's `routes` come next. What the function returns is awaited. Behind them
   stands the answer for errors: one line in the log, and never a word of the
   error outside. An async handler hands its own to `next`, since Express 4 hears
   of no promise that fails.
7. It waits for every service to start, and opens its port only then:
   `BACKEND_PORT`, `PORT` or 4000, on every address. A service that can't start
   ends the process, as a wrong setting does.
8. Sessions that are over are deleted, as it starts and once an hour, when the
   store has `deleteExpired`.
9. `SIGTERM` or `SIGINT` ends it: first what the services opened, with their pages
   still connected, then the server, the last traces and the database, and it says 0.
   A second signal ends it at once.

- **`routes` gets the database handed in,** and so does a `signIn` that is a function
  of it. Take it from there and not from an import, and no test can reach for the app's
  own.
- **`signIn.with` lists the ways to sign in,** in the order in which a page shows
  them. `"google"`, `"discord"` and `"github"` have their two keys from the
  settings, and one without them isn't offered. `"demo"` shows the first twenty users,
  or `demoUsers`, and whoever clicks one is signed in as them: in development and in
  tests only. Anything else that [`createAuthRoutes`](#auth-routes-kit) takes goes in
  there too. An app whose principal has more than `userId` and `kind` gives a
  `loadPrincipal`, and the types ask for it.
- **The log is `createServerLogger()`,** unless `logger` is another one: a JSON
  line for each entry in production, with the `severity` of Google Cloud Logging,
  and one that a person can read elsewhere. It reads `LOG_LEVEL` with each line,
  so a module can make one as it is loaded. An error among an entry's fields
  becomes its name, text, code and stack, and one of Prisma's shows no values.
  `quickdraw-stats` reads it in both forms.
- **`rawBodyOf(req)`** has the bytes that a webhook has signed, and
  **`validateRequest(schema, req.body, res)`** checks a body by any schema that a
  contract takes.

`startMcp` serves the same app to an agent, as an MCP client runs it
(`claude mcp add acme -- node dist/mcp.js`):

<!-- example: apps/api/src/mcp.ts -->

```ts
import { startMcp } from "@fitzzero/quickdraw-core/server/app";

// a function: stdout belongs to the protocol before anything of the app is loaded
await startMcp(() => import("./app"));
```

Everything that anybody writes goes to stderr, since stdout carries the protocol.
The agent acts for the person whose id is in `MCP_USER_ID`, with their grants and
the kind `"agent"`, or without it for nobody. `mcp` in `defineApp` says which
services and methods it doesn't get (a [push service](#push-kit) it never does), and
which tools the app adds
(`tools: ({ tool, database, ends }) => [tool({ … })]`): `tool` gives a handler's
`arguments` the types of its `inputSchema`, and `ends` goes off when the session
does. Services don't start there, and what an agent writes, an open page sees when
it next asks.

A test runs the app itself, over its own database:

<!-- example: apps/api/src/app.test.ts#server -->

```ts
import { testServer } from "@fitzzero/quickdraw-core/testing";
import { database, testPrisma as prisma } from "@project/db/testing";
import { expect, it } from "vitest";
import { app } from "./app";

it("keeps a project from whoever isn't in it", async () => {
  await prisma.user.create({ data: { id: "ada", name: "Ada", email: "ada@example.com" } });
  const project = await prisma.project.create({ data: { name: "Launch", ownerId: "ada" } });
  const count = { projectId: project.id };

  // the app's own services, grants and options, over the tests' database
  const server = await testServer(app, { database });
  const ada = server.as({ userId: "ada", kind: "user" });
  const ed = server.as({ userId: "ed", kind: "user" });
  expect(await ada.taskService.countOnBoard(count)).toBe(0);
  await expect(ed.taskService.countOnBoard(count)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await server.close();
});
```

`testServer` is [`createTestApp`](#testing) with the app's services, grants and
`server` options, without its limits, and strict about development warnings. For a
test that asks over HTTP or opens a browser, `app.build({ database })` gives all of
the server but the process: it listens on no port, hears no signal and ends
nothing. `close()` ends it, and leaves the database to the test.

Several nodes behind a Valkey, a server without Express or another order of all
this: that's `createServer`, above.

### Who signs in

An app whose Prisma schema has the tables `User`, `Account` and `Session` says only
which ways to sign in it has. Somebody's first sign-in makes their row in `User`, and
each one after it finds that row again. Their sessions are in `Session`, and what they
may do is in `User.serviceAccess`. The tables are the app's own, in its schema and its
migrations, with whatever else it keeps there: [the example app's](#the-example-app) can
be copied. These columns have to be there, by these names:

| Table     | Column                                    | Type                     | What is in it                                                                                              |
| --------- | ----------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `User`    | `id`                                      | `String`, with a default |                                                                                                            |
|           | `email`                                   | `String`, `@unique`      | An address that a provider has verified, in small letters, else `<their id there>@<provider>.local`        |
|           | `emailVerified`                           | `Boolean`                | Whether a provider has verified it                                                                         |
|           | `name`                                    | `String?`                | Their name at the provider. It may be `@unique`                                                            |
|           | `image`                                   | `String?`                | Their picture there, when it's an `https:` address                                                         |
|           | `serviceAccess`                           | `Json?`                  | What they may do: `{ "taskService": "Admin" }`                                                             |
| `Account` | `id`                                      | `String`, with a default |                                                                                                            |
|           | `userId`, `provider`, `providerAccountId` | `String`                 | Whose it is, and who they are at the provider. The last two need `@@unique([provider, providerAccountId])` |
|           | `accessToken`, `refreshToken`             | `String?`                | What the provider handed out, encrypted                                                                    |
|           | `tokenType`, `scope`                      | `String?`                | The same, as the provider says it                                                                          |
|           | `expiresAt`                               | `Int?`                   | When the token ends, in seconds since 1970                                                                 |
| `Session` | `id`                                      | `String`, with a default |                                                                                                            |
|           | `userId`, `provider`                      | `String`                 | Who is signed in, and how                                                                                  |
|           | `expiresAt`                               | `DateTime`               | When it ends                                                                                               |
|           | `userAgent`, `ip`                         | `String?`                | From where, for a list of somebody's devices                                                               |

Any other column has to have a default or to hold null, since nobody who signs in knows
what goes into it. With a `User.createdAt`, the demo shows people in the order in which
they came.

When a table or a column is missing, TypeScript asks for the part of `signIn` that would
need it: `sessions`, `onLogin` or `grants`. What the types can't see, such as a key that
isn't unique, the server says as it starts:
`User.email isn't @unique in the Prisma schema. Make it so, or give signIn onLogin of the app's own — refusing to start`.
It reads that in the schema that the client carries, and asks the database nothing.

- **An address counts once its provider has verified it.** Anybody can type in somebody
  else's. One that isn't verified is never stored, leads to nobody, and makes nobody an
  administrator. It takes the placeholder's place once the provider verifies it.
- **A verified address leads to whoever has it:** the same person at a second provider,
  or somebody who was invited, whose row has no `Account` yet. But when nobody has
  verified the address of that row, and somebody signs in to it already, the sign-in is
  refused (`?error=denied`, and a warning in the log). They may have typed it in to wait
  for its owner.
- **Capitals make no other address.** It's stored in small letters, without spaces around
  it, and leads to a row that has it in others, such as an invitation to
  `Ivy@Example.com`. To find that, the first sign-in with an account reads all of `User`:
  among a million people it takes PostgreSQL some 0.2 seconds. An index makes that nothing.
  Prisma's schema can't say it, so it goes into a migration, by the names that the table
  and the column have in the database:
  `CREATE INDEX "User_email_lower_idx" ON "User" (LOWER("email"));`. Where the database
  isn't PostgreSQL, its collation says whether capitals matter.
- **Never store an address that somebody typed in,** such as a guest's or a form's. A row
  without an `Account` counts as an invitation, so the address's owner would sign in to
  the very row that a stranger is using.
- **A name that is taken gets a number** where `User.name` is unique: the second Alex
  begins as `Alex#4821`. No later sign-in changes a name or a picture.
- **A provider's tokens are encrypted** with `ENCRYPTION_KEY`, and `decrypt` from
  `./server` reads them. Without a key they are stored as they are in development and in
  tests, and anywhere else the server doesn't start.
- **`ADMIN_EMAILS` makes the first administrators.** Whoever signs in with a verified
  address of it gets Admin in every service, stored in `User.serviceAccess`. To take an
  address out takes nothing back: change the row. Everybody else has what
  `SERVICE_DEFAULT_ACCESS` says, and over it the grants of their own row.

Beside `with`, an app can say:

- `allow(profile, provider)`: who may sign in. It's asked at each sign-in, before anybody
  is looked for or stored, and only `true` lets them in. `profile.email` is in small
  letters, and `null` unless the provider has verified it. It's asked about the demo's
  users too, whose `provider` is `"mock"`, and never about guests, who have no profile.
  Whoever is signed in already stays so until their sessions end.
- `onNewUser({ id }, tx)`: what somebody new starts with. It runs in the transaction that
  makes them, so when it fails, nothing of them is stored.
- `onRevoke(userId, sessionId)`: what else has to end when somebody signs out. It hears
  the session's id, or `null` when it was all of them, once their pages are closed. "All of
  them" is every row in `Session` that a user has, whatever its `provider` says: also the
  key of an agent, when an app keeps it there.
- `demoUsers` and `devCredentials`: whom the demo shows, and whom a socket may be by an id
  alone (`ENABLE_DEV_CREDENTIALS`), in the place of anybody in `User`.

A guest has a name and a session, and no account. `apps/api/src/auth/guests.ts`:

<!-- example: apps/api/src/auth/guests.ts -->

```ts
import { QuickdrawError } from "@fitzzero/quickdraw-core";
import { guest, withFreeName, type GuestProvider } from "@fitzzero/quickdraw-core/server/auth";
import type { prisma as untracked } from "@project/db";
import { z } from "zod";

const asked = z.object({ name: z.string().trim().min(1).max(40) });

/** A way in without an account: `POST /auth/guest` with a name. */
export const guests = (prisma: typeof untracked): GuestProvider =>
  guest({
    createUser: async (input) => {
      const { success, data } = asked.safeParse(input);
      if (!success) {
        throw new QuickdrawError("VALIDATION", "A guest needs a name");
      }
      // Alex#4821 when somebody else is Alex
      return await withFreeName(prisma, data.name, async (name) => {
        // never one that the guest typed in: whoever owns it would sign in to this very row
        const email = `${crypto.randomUUID()}@guest.invalid`;
        const { id } = await prisma.user.create({ data: { name, email }, select: { id: true } });
        return { userId: id, name };
      });
    },
  });
```

Whichever of `sessions`, `onLogin` and `grants` an app says itself is its own from then on,
and wants no table of quickdraw's:

<!-- example: apps/api/src/examples/signIn.ts#own -->

```ts
import { defaultServiceAccess, type SignIn } from "@fitzzero/quickdraw-core/server/app";

/** The company's directory knows who somebody is, and what they may do. The sessions are quickdraw's. */
export const signIn: SignIn<AppTypes, typeof database> = {
  with: ["google"],
  // their id, or null to refuse them; an address that isn't verified may be somebody else's
  onLogin: async ({ email, emailVerified }) =>
    email !== null && emailVerified ? await directory.idOf(email) : null,
  // what everybody may (SERVICE_DEFAULT_ACCESS), and over it their own
  grants: async (userId) => ({ ...defaultServiceAccess(), ...(await directory.grantsOf(userId)) }),
};
```

An app with another database says all three. So does a `SignIn<AppTypes>` that doesn't
name its database. For a server that is put together by hand, the same functions are in
the [auth routes kit](#auth-routes-kit).

## The client

`createQuickdrawClient(contracts)` builds one typed client from the
contracts: `qd.<key>.<member>` for each method, collection, stream, channel
and event, plus `useEntity` and `useEntities` for a contract with an entity
(design: section 11). Nothing is generated: a misspelled method, or a hook
the method's kind does not have, is a compile error.
`<QuickdrawProvider client={qd} url auth>` owns the socket and the TanStack
`QueryClient` (5-minute stale time by default), and works without DOM
globals (React Native). Its `socketOptions` pass through to Socket.IO's
`io()`, but `retries`, which it refuses with a `TypeError`: Socket.IO would
send an unanswered call again on the next connect, before that socket's
hello says whom it speaks for, and after a timeout, while the server may
still be running it. quickdraw retries only the calls that are safe to
retry: a query hook's read, once, after `INTERNAL` (`shouldRetry`).

| Member                                                                    | Gives                                                                                          |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `qd.task.get.useQuery(input, options)`                                    | TanStack's `useQuery`; errors are `QuickdrawError` with a `code`                               |
| `qd.task.rename.useMutation(options)`                                     | TanStack's `useMutation`; `mutate` returns nothing, `mutateAsync` the output                   |
| `qd.task.useEntity(id)`, `useEntities(ids)`                               | live rows at the user's level: `{ data, isLoading, isRemoved, error }`                         |
| `qd.task.board.useCollection(scope, { view, load, limit })`               | a live scope: `{ items, index, byId, pending, totalCount, hasMore, isLoading, loadMore, ... }` |
| `qd.task.get.call(input)`, `.key(input)`, `.prefetch(queryClient, input)` | a call over the mounted provider's connection, the cache key, a prefetch                       |
| `qd.invalidate(qd.task.get, input?)`                                      | invalidates through the coordinator: a read in flight is never cancelled                       |
| `qd.task.get.setData(input, updater)`                                     | writes a cached result an event carries, at once; a read in flight is followed by one more     |
| `useQuickdraw()`                                                          | `{ connection, live, status, isConnected, isKnown, reconnecting, userId, serviceAccess, ... }` |

<!-- example: apps/web/src/components/TaskDetail.tsx#detail -->

```tsx
export function TaskDetail({ id }: { readonly id: string }) {
  // live, at the user's level
  const { data: task, isRemoved, error } = qd.task.useEntity(id);
  const rename = qd.task.rename.useMutation({
    // the default for a mutation with `id` and an "entity" output, written out
    optimistic: (input, cache) => cache.patchEntity(input.id, { title: input.title }),
  });
  if (error?.code === "FORBIDDEN") {
    return <p>You cannot see this task.</p>;
  }
  if (isRemoved) {
    return <p>This task was deleted.</p>;
  }
  // notes reach Admins only (the contract's fields), so its type is optional: guard it
  return (
    <div>
      <h1>{task?.title}</h1>
      {task?.notes === undefined ? null : <p>{task.notes}</p>}
      <button type="button" onClick={() => rename.mutate({ id, title: "Renamed" })}>
        Rename
      </button>
      {rename.error === null ? null : <p>{`Refused: ${rename.error.code}`}</p>}
    </div>
  );
}
```

- A row that does not exist is refused the way a row the reader may not
  see is: `FORBIDDEN`, for a subscribe and for a method whose access names
  the row (`{ entry }`), since a policy that cannot find the row grants
  nothing (fail closed), and telling the two apart would tell a stranger
  which ids exist (a service-wide `Admin` grant, which needs no row to
  pass, gets `NOT_FOUND`). So a page cannot tell "deleted" from "no access" by the
  refusal: it learns of a delete while it holds the row, live: the `r`
  frame sets `useEntity`'s `isRemoved` (as above), and a collection's
  `removed` delta takes the item out of `items`. A page opened after the
  delete (a link, a reload, a reconnect after the row went) gets only
  `FORBIDDEN`; where the difference matters, say "not found or not shared
  with you", or ask a method of the parent row (a list of the project's
  tasks) that can answer without leaking.
- `refresh()` of `useEntity`'s result asks for the row again, for a "Try
  again" after a refusal or a failure. What is shown stays until the answer.
- A field the contract's `fields` map tiers (`notes` here) is optional in
  every row type a reader gets (`useEntity`, collection items, `"entity"`
  outputs, `EntityOf`, `ItemOf`), because a reader below its level receives
  the row without it. Handlers still return the full row.
- A mutation whose input has `id` and whose output is `"entity"` is
  optimistic by default: its input's fields show over the cached row and its
  collection items from the moment it is sent, are dropped if it fails, and
  give way to the server's frame. `optimistic: false` turns that off;
  `optimistic: (input, cache) => ...` writes its own layers with
  `patchEntity`, `removeEntity` and `patchItem`, and adds rows with
  `addItem` and `addEntity` (below).
- A method may answer a "no" instead of failing, `{ error: "name_taken" }`
  for example. `isRefused: (answer) => "error" in answer` says so, to
  `useMutation` and to `mutationOf`: what was shown at once then goes back
  at once, as after an error, and the call still resolves with the answer.
- Every call, a hook's, `qd.<service>.<method>.call()` or `call`, reads and
  writes alike, is bound as it is made to the user it is made as, and goes
  out only on a socket whose own hello names that user. A socket speaks
  for whoever its credentials named when it connected, which a session
  cookie can change unseen (another tab signs someone else in), and only
  its hello says whom. So from the first connect, or a drop, until the
  socket's hello, quickdraw holds calls itself, never in Socket.IO's send
  buffer, and the hello sends them, in the order they were made, or fails
  `CANCELLED` each one made as someone else. That includes a call made
  while a socket whose ping is overdue still reads connected, a moment
  before it drops: Socket.IO buffers it, and quickdraw takes it back out
  and holds it, and the drop fails anything else left in that buffer. `setAuth`, `close` and a
  refused session fail the calls held `CANCELLED`; one whose time runs out
  first fails `INTERNAL` ("Not sent: the connection to the server is
  down"). A channel message (`useChannel`'s `send`) sent before that hello,
  or in that moment, is dropped, as input the next one supersedes, and `isReady` reads false
  meanwhile, though a drop keeps the last hello. The reads that resume live
  rows and collections still go at the connect: their answers follow the
  hello, and a hello naming another user drops them.
- A mutation hook's call is bound, as it is made, to the user it is made as
  and to the credentials it is made under, and each attempt is checked
  before it goes out: one whose user changed first (`setAuth` in the same
  handler, an async `onMutate`, a pause while offline, a `scope` queue, a
  retry, a cookie that names someone else after a reconnect) fails
  `CANCELLED`, is not sent as the next user, and is not retried. An attempt
  that starts while new credentials await their hello is refused the same
  way, even for the same user's refreshed token (it is not held until the
  hello); one that starts once that hello names the call's user is sent. A
  call made after the server ended the session is sent only if the next
  hello comes under the same credentials (a cookie that signs in again)
  and names that session's user; new credentials (`setAuth`) refuse it,
  even for that user. A first connect the server refuses ends a session
  no hello named: whoever signs in next under the same credentials claims
  a call made after it. A refused item's `retry()` sends again as the user
  who made the call, and when this check stops it the item shows in
  `refused` again, with the `CANCELLED`.
- A mutation hook shows a call (its `data`, `error`, `variables` and
  status) only to the user it is made as, while the server's hello names
  them. A component that stays mounted while the user changes shows the
  next user none of the last user's calls, finished or in flight, and none
  while new credentials await their hello; the same user's shows again
  once their hello arrives, and stays through a reconnect. `throwOnError`
  throws only such an error. The call still settles, and its callbacks
  still run, for the user who made it. A call made while no hello is held
  (before the first, while new credentials await theirs, after the server
  ended the session) becomes the call of the user the next hello under the
  same credentials names, even once it settled (after a session the server
  ended, only if it names that session's user again, and after a refused
  first connect, whoever signs in). It shows, pending
  and then its answer or error, while no hello is held under the same
  credentials, and once one is, only to that user: one the hello did not
  make anyone's (another user's cookie after the session ended) shows to
  nobody. New credentials hide it. A
  call that itself switches the user (an anonymous sign-in or sign-up,
  then `setAuth`) hides its result once the new hello arrives: act on it
  in `onSuccess`.
- Live rows and collections need no refetching: frames keep them current,
  and after a reconnect they resume by revision. A query whose result
  follows writes declares `watch` in its contract; the coordinator fetches
  it again once per change, with at most one read in flight per key. Do not
  call `refetch` or `invalidateQueries` on quickdraw keys after a mutation.
- An event that carries a query's new result (a room's roster, a score)
  writes it with `qd.<service>.<query>.setData(input, updater)` rather than
  refetching: the hooks show it at once, under the overlays of optimistic
  mutations, and a read of that key already in flight (which may predate
  the event) is followed by one more, never cancelled.
- After a reconnect, the queries that are watched (they missed the changes
  meanwhile) or stale are refetched, each after a random delay of up to
  `reconnectJitterMs` (2,000 ms by default), so clients that reconnect
  together, after a server restart say, do not refetch in one burst; cached
  data stays on screen until then. When the reconnect's `qd:hello` names other
  service grants for the same user than before, every query is refetched with
  that same jitter instead, and each one at most once. `reconnectJitterMs={0}`
  refetches them at once; a client without React passes `jitterMs` to the
  coordinator's `refetchAfterReconnect` and to `refetchOnAccessChanges`.
- `useCollection` holds one scope: its index (the members, in order), the
  items loaded, and `loadMore`/`loadItems`; `view` filters the members by a
  view of the contract, for the user the server's hello names; `load: "all"`
  keeps every page loaded. A `null` scope holds nothing; `enabled: false`
  subscribes to nothing. A scope the server refused shows its `error`
  (`FORBIDDEN`) and is loaded once more each time the user's access may
  have changed: on a connect, on new service grants (`qd:access`), and when
  another scope the client holds gets an `added` delta for the scope's
  anchor row (an invite adds the chat to the user's own list of chats, and
  the chat's messages open). A row-level grant with neither sends nothing
  the client could notice: remount the view, or call `refresh()`.
- The cache follows the user: a hello naming another user removes everything
  quickdraw cached, and no `useQuery` of the client shows a placeholder made
  from it (`placeholderData` such as `keepPreviousData`), nor `useSearch` its
  last results; new credentials for the same user refetch it; new grants
  (`qd:access`, or a reconnect's `qd:hello` with other grants for the same
  user) refetch every query. Live entries never take a placeholder,
  whatever `placeholderData` default the `QueryClient` sets: `useEntity`,
  `useCollection` and a search's held scope show nothing of another row,
  scope or user while a new id, scope or user loads. A mounted mutation
  hook shows the next user none of the last user's calls, and no call or
  channel message is sent as the next user (above). The same hello takes
  quickdraw's mutations (a mutation hook's, whatever key its options give,
  and any keyed under `["qd", …]`) out of TanStack's mutation cache, so
  TanStack's `useMutationState` and `useIsMutating` find none of the last
  user's: one that ran or failed at once, one still running at once (it
  settles out of the cache, and its callbacks run for the user who made
  it), and one TanStack holds paused (offline, or queued in its `scope`)
  once it resumes and is refused, since TanStack resumes only what its cache
  holds. Until then those hooks still see it. After a session the server
  ended they wait for the next hello: one naming the same user keeps them
  (that user's calls may still go out as them), and any other takes them
  out. The same user's new credentials keep them, and the app's own
  mutations, under keys of its own, stay.
- A protocol mismatch reloads the page once per session by default
  (`onProtocolMismatch`); `RATE_LIMITED` answers back off with jitter per
  kind of work.
- Server rendering: a server never connects, so `useQuickdraw()`,
  `usePresence`, streams and overlays render the state a new connection has
  (nobody known, no rooms, nothing loaded), and the browser hydrates that
  same state even where the provider connected first (a Suspense boundary
  that hydrates late), then renders the live one.

A create shows its row before the server answers with `cache.addItem(collection,
scope, item)`: the item appears in the scope at once, in its place by the
collection's `order` (give it the order's fields; without them it goes
last), and `useCollection`'s `pending` names it while the call is in flight.
A refused call removes it, unless it was added with `{ onRefused: "keep" }`
(`cache.addItem(collection, scope, item, { onRefused: "keep" })`, or the
same for `addEntity`): it then leaves `items` for `useCollection`'s
`refused`, each `{ item, error, dismiss(), retry() }`, in the render that
shows the mutation's error, until the app dismisses it or sends the same
call again with `retry()` (through the mutation hook that sent it, so its
`isPending` and callbacks follow; it shows the item `pending` again, and
never rejects: a second refusal shows in `refused` again), so a chat shows
a failed message with "retry" without a copy of its own. A call whose outcome is unknown is not refused: when the
connection drops after the call was sent, or it times out, the server may
have made the write (`isUnknownOutcome(error)` on `./client` says so). Its
items stay, `pending`, and `useCollection`'s `checking` names them until
the scope's next load (the reconnect's resume, or a load asked for at once
while the socket is up): a load that holds an item's id ends it, its own
copy shown, and one sent after the failure that answers without it refuses
it (into `refused` with `onRefused: "keep"`). Only an id the client made,
which the server keeps, can be found that way, and only with one is
`retry()` safe after an unknown outcome: the second call fails `CONFLICT`
instead of writing a second row. A refused item ends too once its scope
holds its id. The reply's `id` (the created row's) and values
replace the item's own, and once the scope's own copy arrives (its `added`
delta, or a load) that copy shows in its place: never both, never a gap.
`cache.addEntity(row)` adds a row to every collection of entity rows whose
scope column (and `where`) it matches; a collection of a projection takes
`addItem`. The item may give its own `id`, one the client made and the
server keeps: `newId()` from `./client` makes one, a version 4 UUID from
`crypto.randomUUID()`, or from `crypto.getRandomValues()` on a page over
plain http, which browsers do not give `randomUUID`:

<!-- example: apps/web/src/components/AddTask.tsx#add -->

```tsx
export function TaskList({ projectId }: { readonly projectId: string }) {
  const { items, pending } = qd.task.board.useCollection(projectId);
  const create = qd.task.create.useMutation({
    // the new card shows at once, last on the board (its ordinal), until the server's arrives
    optimistic: (input, cache) =>
      cache.addItem("board", input.projectId, {
        // the id the client made: after a lost answer the board's next load finds the card
        id: input.id,
        projectId: input.projectId,
        title: input.title,
        status: "open",
        ordinal: Number.MAX_SAFE_INTEGER,
        assigneeId: null,
      }),
  });
  return (
    <>
      <ul>
        {items.map((task) => (
          // pending: the create is on its way; the card is the server's once it answers
          <li key={task.id} style={{ opacity: pending.has(task.id) ? 0.5 : 1 }}>
            {task.title}
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => create.mutate({ id: newId(), projectId, title: "New task" })}
      >
        Add
      </button>
      {create.error === null ? null : <p>{`Not added: ${create.error.code}`}</p>}
    </>
  );
}
```

Without React, `mutationOf` makes the same create and `holdCollection` shows
it: [Server components and other runtimes](#server-components-and-other-runtimes).

`useQuickdraw()` says who the connection acts for. `userId` is `null` both
for an anonymous socket and before the server's hello, so a gate waits for
`isKnown` (the hello on the current credentials arrived; false again from
new credentials until theirs). `isConnected` turns true before the hello and
false while the connection reconnects; `reconnecting` says the user and the
page stay meanwhile. When the server ends the session (signed out on
another device, revoked, expired) or refuses a connect for it (its
`authenticate` refused the credentials, or the handshake was
`FORBIDDEN`), the hello is forgotten: `isKnown` is false, `status` is
`"disconnected"` or `"refused"`, and everything quickdraw cached is gone,
so a gate that finds the connection stopped with nobody known shows the
sign-in. A server that could not check the credentials (its session store
down: the handshake is refused `INTERNAL`) signs nobody out: the
connection keeps the hello and the cache, stays `"connecting"`
(`reconnecting` after a connect on these credentials) and connects again
by itself after Socket.IO's reconnection delays, so the gate below shows
the page with "Reconnecting…", or "Connecting…" before a first connect.
Another protocol (`refusal.code` `"PROTOCOL_MISMATCH"`) keeps the hello;
the provider reloads the page once for it:

<!-- example: apps/web/src/components/AuthGate.tsx#gate -->

```tsx
export function AuthGate({ children }: { readonly children: ReactNode }) {
  // isKnown: the server's hello named the user, so userId is final (null: signed out)
  const { status, isKnown, userId, reconnecting } = useQuickdraw();
  if (!isKnown) {
    // stopped with nobody known: the server ended or refused the session (signed out elsewhere,
    // revoked, expired), and what quickdraw cached is gone
    return status === "disconnected" || status === "refused" ? <SignIn /> : <p>Connecting…</p>;
  }
  if (userId === null) {
    return <SignIn />;
  }
  // a reconnect keeps the user and the page: say so, unmount nothing
  return (
    <>
      {reconnecting ? <p role="status">Reconnecting…</p> : null}
      {children}
    </>
  );
}
```

### Server components and other runtimes

`./client` begins with `"use client"`, so a React server component imports
`createServerCaller` from `@fitzzero/quickdraw-core/utils` instead. It calls
over the HTTP transport, and `prefetch` fills the keys the hooks read:

<!-- example: apps/web/src/app/tasks/page.tsx#page -->

```tsx
import { createServerCaller } from "@fitzzero/quickdraw-core/utils";
import { contracts } from "@project/shared";

export async function TasksPage({ projectId, cookie }: { projectId: string; cookie: string }) {
  // forwards the user's session cookie to the API's HTTP transport
  const caller = createServerCaller(contracts, { url: "http://api:4000", headers: { cookie } });
  const queryClient = new QueryClient();
  // the key useQuery reads
  await caller.task.countOnBoard.prefetch(queryClient, { projectId });
  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <TaskBoard projectId={projectId} />
    </HydrationBoundary>
  );
}
```

A script, a CLI, a worker or a page without React uses the connection
directly, from `@fitzzero/quickdraw-core/client/core`: the client without
React, for code that installs neither React nor TanStack Query. It holds the
connection, `callMethod`, `call` and `callData`, `newId`, the auth helpers,
a live store and its mutations, peer links, host mode and everything on
`./utils`. Nothing it imports, in its code or its types, is React or
TanStack, and it carries no `"use client"`. `./client` re-exports all of it,
the same functions. `callMethod` is what `qd.<service>.<method>.call(input)`
is to the typed client: the contract names the service and types the input
and the output. (`callData` takes the names as strings and believes the
output type it is given, for code that has only names.)

<!-- example: apps/api/scripts/report.ts#script -->

```ts
import { callMethod, createQuickdrawConnection } from "@fitzzero/quickdraw-core/client/core";
import { taskContract } from "@project/shared";

const projectId = process.argv[2];
if (projectId === undefined) {
  throw new Error("usage: report <projectId>");
}
const connection = createQuickdrawConnection({
  url: "http://localhost:4000",
  // sent as auth.token
  auth: process.env.API_TOKEN,
});
connection.open();
// the contract types the input, and the number it answers
const count = await callMethod(connection, {
  contract: taskContract,
  method: "countOnBoard",
  input: { projectId },
});
process.stdout.write(`${String(count)} tasks\n`);
connection.close();
```

A script holds live data from the same entry, as the hooks do.
`liveStoreOf(connection)` is the connection's live store, one per
connection, made before `open()`; `holdCollection`, `holdEntity` and
`holdStream` hold a collection scope, a row or a stream feed in it, typed by
the contract, and call a listener with what they show: what `useCollection`,
`useEntity` and `useStream` return. The listener is first called once
`hold*` has returned, then at most once a microtask, and only when what it
shows changed; `current()` reads it at any time, and `release()` lets go of
it. The store follows the connection as the hooks' live data does: what it
holds resumes from its revisions after a reconnect, loads again from scratch
when another user signs in, and empties when the server ends the session. A
scope that no other socket holds is read again after a reconnect, though:
the server buffers a scope's deltas only while some socket subscribes to it.
An entry stays while something holds it, and goes a tick after its last
holding is released. A holding does not report a refused connection (bad
credentials send no subscribe, so `error` stays `null`): watch
`connection.getState().status` for `"refused"`, as the example does. A
connection whose live data a `QueryClient` holds (a `QuickdrawProvider`'s)
takes no live store, and the other way round: two on one socket would
unsubscribe each other's rows and scopes, so `liveStoreOf` (or `liveDataOf`)
throws.

<!-- example: apps/api/scripts/waitForTask.ts#script -->

```ts
import {
  createQuickdrawConnection,
  holdCollection,
  liveStoreOf,
} from "@fitzzero/quickdraw-core/client/core";
import { taskContract } from "@project/shared";

const projectId = process.argv[2];
if (projectId === undefined) {
  throw new Error("usage: wait-for-task <projectId>");
}
const connection = createQuickdrawConnection({
  url: "http://localhost:4000",
  auth: process.env.API_TOKEN,
});
// made before open(), so it follows the connection from its first hello
const live = liveStoreOf(connection);
connection.open();
try {
  const taskId = await new Promise<string>((resolve, reject) => {
    const done = (): void => {
      board.release();
      stop();
    };
    const board = holdCollection(
      live,
      { contract: taskContract, collection: "board", scope: projectId, load: "all" },
      // called once holdCollection has returned, then as the board changes
      (scope) => {
        const open = scope.items.find((card) => card.status === "open");
        if (scope.error !== null) {
          done();
          reject(scope.error);
        } else if (open !== undefined) {
          done();
          resolve(open.id);
        }
      },
    );
    // refused credentials send no subscribe: the board alone would wait forever
    const stop = connection.subscribe(() => {
      const { status, refusal } = connection.getState();
      if (status === "refused") {
        done();
        reject(new Error(`the server refused the connection: ${refusal?.code ?? "REFUSED"}`));
      }
    });
  });
  process.stdout.write(`${taskId}\n`);
} finally {
  connection.close();
}
```

What somebody sends is there at once without React too.
`mutationOf(live, { contract, method, optimistic })` is a mutation of the
live store, and sends through the same code as `useMutation`.
`mutate(input)` sends it and returns nothing; `mutateAsync(input)` resolves
with the output, or rejects with the `QuickdrawError`. `optimistic` is
`useMutation`'s. Left out, an edit whose input has `id` and whose output is
the entity shows at once, in `holdEntity` and in every held scope with that
row, and goes back when the server refuses it. A function shows its own
change through `cache`, and `false` shows nothing before the server answers.
A scope's snapshot names what is on its way as `useCollection` does:
`pending`, `checking` (the line broke before the answer, and the scope's
next load decides) and `refused`, whose items wait there for `retry()` or
`dismiss()`, also while nobody holds the scope. That is all a page needs to
show a create, its failure and "Retry":

<!-- example: apps/web/src/components/showTasks.ts#add -->

```ts
import {
  holdCollection,
  mutationOf,
  newId,
  type LiveStore,
} from "@fitzzero/quickdraw-core/client/core";
import { taskContract } from "@project/shared";

/** Shows a project's board in `list`. Returns what adds a task to it, and what lets go of it. */
export function showTasks(live: LiveStore, projectId: string, list: HTMLElement) {
  const board = holdCollection(
    live,
    { contract: taskContract, collection: "board", scope: projectId },
    // called with the whole board each time something on it changes
    ({ items, pending, refused }) => {
      list.replaceChildren(
        // pending: the create is on its way; the card is the server's once it answers
        ...items.map((task) => line(task.title, pending.has(task.id) ? "sending" : "sent")),
        // refused: the server said no; the card waits here until retry() or dismiss()
        ...refused.map(({ item, error, retry }) =>
          line(`${item.title} (not added: ${error.code})`, "refused", retry),
        ),
      );
    },
  );
  const create = mutationOf(live, {
    contract: taskContract,
    method: "create",
    // the new card shows at once, last on the board (its ordinal), until the server's arrives
    optimistic: (input, cache) => {
      const card = { ...input, status: "open", ordinal: Number.MAX_SAFE_INTEGER, assigneeId: null };
      cache.addItem("board", input.projectId, card, { onRefused: "keep" });
    },
  });
  return {
    // the id the client made: after a lost answer the board's next load finds the card
    add: (title: string) => create.mutate({ id: newId(), projectId, title }),
    close: board.release,
  };
}

function line(text: string, className: string, retry?: () => Promise<void>): HTMLElement {
  const item = document.createElement("li");
  item.className = className;
  item.textContent = text;
  if (retry !== undefined) {
    const button = document.createElement("button");
    button.textContent = "Retry";
    button.addEventListener("click", () => void retry());
    item.append(button);
  }
  return item;
}
```

A mutation made this way has no `isPending`, `onSuccess` or `onError`: the
snapshot and the promise of `mutateAsync` say the same. When the answer got
lost, that promise rejects with an error `isUnknownOutcome(error)` is true
for, since the server may have made the write. What is sent while the
connection is down shows at once and goes out on the reconnect; when that
takes longer than a call may (`timeoutMs`), it is refused. `mutate` is quiet
about a refusal, as the hook's is, and reports an error the update itself
throws. When another user signs in, nothing of it shows any more, and a
`retry()` still in somebody's hand is never sent as them.

An input that saves is one more step than a mutation: somebody has to keep
what is typed, know whether it's on its way, show why the server said no, and
see to an answer that comes late. `editsOf(live, { contract, method })` does
all of that for the rows of a contract. `edits.current().of(row)` gives what
to show in each field and what somebody can do there, and `subscribe` calls a
listener with every letter. The page keeps no copy of the row and no text of
its own. This is a whole page that lets somebody change a task, with an
`<input>` and a `<select>` of the browser (`task` is the contract of the
read/write kit below):

<!-- example: apps/web/src/components/kits/showTask.ts#inputs -->

```ts
import { editsOf, holdEntity, type LiveStore } from "@fitzzero/quickdraw-core/client/core";

/** Lets somebody change the title and the status of a task in `form`. Returns what lets go of it. */
export function showTask(live: LiveStore, id: string, form: HTMLElement) {
  const title = document.createElement("input");
  const status = document.createElement("select");
  status.append(...["open", "doing", "done"].map((each) => new Option(each)));
  const line = document.createElement("p");
  form.append(title, status, line);

  const edits = editsOf(live, { contract: task, method: "update" });
  const row = holdEntity(live, { contract: task, id }, () => draw());
  // the row's inputs as they are now: what to show, and what somebody can do
  const its = () => edits.current().of(row.current().data);

  function draw() {
    const [typed, chosen] = [its().text("title"), its().choice("status")];
    // setting a value moves the caret, so only another one is set
    if (title.value !== typed.value) title.value = typed.value;
    // nobody can use them while the row isn't there yet
    title.disabled = typed.onType === null;
    status.value = chosen.value ?? "";
    status.disabled = chosen.onChoose === null;
    // the server's sentence, or "saving", "saved" or "waiting"
    line.textContent = typed.wrong ?? chosen.wrong ?? edits.current().is;
  }

  title.addEventListener("input", () => its().text("title").onType?.(title.value));
  title.addEventListener("blur", () => its().text("title").onLeave?.());
  title.addEventListener("keydown", ({ key }) => {
    if (key === "Enter") its().text("title").onEnter?.();
    if (key === "Escape") its().text("title").onEscape?.();
  });
  status.addEventListener("change", () => its().choice("status").onChoose?.(status.value));

  // called at once with each letter, so the title never goes back to an older one
  const stop = edits.subscribe(draw);
  return () => {
    // sends what is typed and not saved yet
    stop();
    row.release();
  };
}
```

Enter and leaving a field save it, a choice and a switch save at once, and
Escape takes back what isn't on its way yet. One sees the new value at once
in everything the live store holds. When the server says no, the text stays
as it was typed, with the server's sentence: write that into the schema once,
`z.string().min(1, "Give it a title")`. Without a line it all waits, and goes
when the line is back, also when the page has gone meanwhile. When the session
ends, what somebody typed stays, and they can type on. Nothing goes before the
same user has signed in again, and nothing is left once another one has. `its.number`,
`its.toggle` and `its.long` (many lines) are the other fields. With
`saves: "together"` nothing goes before `its.save()`, for values that only
mean something together, and `saves: "new"` makes a row that isn't there yet.
`docs/clients.md` has the whole table: "Inputs that save".

A query is held the same way, and kept current:
`holdQuery(live, { contract, method, input }, listener)` shows
`{ data, error, isLoading }`. It asks the server again when what the contract
method `watch`es changes, when the user's grants do, and after a lost
connection (within 2 s, at random, so that clients which lost it together
don't all ask at once). One question is on its way at a time, however many
hold the query, and one more follows for all that changed meanwhile. A row
that is the same in the next answer stays the same object, and an answer with
nothing new calls no listener. A refusal takes the last answer away; any other
error stands beside it.

<!-- example: apps/web/src/components/showCount.ts#count -->

```ts
import { holdQuery, type LiveStore } from "@fitzzero/quickdraw-core/client/core";
import { taskContract } from "@project/shared";

/** Shows how many tasks a project has in `line`. Returns what lets go of it. */
export function showCount(live: LiveStore, projectId: string, line: HTMLElement) {
  const count = holdQuery(
    live,
    { contract: taskContract, method: "countOnBoard", input: { projectId } },
    // called again when the count is another: the contract says which changes to watch
    ({ data, error, isLoading }) => {
      line.textContent = isLoading ? "counting" : `${String(data ?? "?")} tasks`;
      line.classList.toggle("failed", error !== null);
    },
  );
  // asks once more, after an error; its promise says when that is answered
  line.addEventListener("click", () => void count.refresh());
  return count.release;
}
```

`refresh()` asks once more and resolves when that is answered, or when no
connection is coming. It never rejects: the snapshot shows the error. What
`holdEntity` returns has it too, for a row that was refused or failed.

Several rows at once, such as the names and faces of whoever has written
something, are `holdEntities(live, { contract, ids }, listener)`, which shows
what `useEntities` returns: `data` in the order of the ids, `byId`, `isLoading`,
`error` and `errors`. `hold(ids)` holds other rows from then on: who is held
already isn't asked for again, and who is missing there is let go.

`whyOf(error)` says why a call failed, as a sentence for a person: "You don't
have permission to do that." It picks the sentence by the code, and says a
`VALIDATION`'s first issue, which is the text of the contract's schema. After a
`TIMEOUT`, or when the line broke before the answer (`"LOST"`), it says to look
first, since the server may have made the write. An app has its own words with
`whyOf(error, { CONFLICT: "Somebody else was quicker." })`, and `editsOf` takes
it as its `why`. It works with React too (`./client`).

While a query is held, a second `holdQuery` of it shows the last answer,
however old, and asks nothing; `useQuery` asks again once that is stale. Call
the second one's `refresh()` when the contract gives the query no `watch`. The
kits' lists have none. `setData(updater)` shows an answer that came some other
way, without asking: the new state that an event carries, or the row that a
write returned. Everyone who holds the query sees it, and a question that is
on its way is followed by one more.

A search is `holdSearch`, which shows what `useSearch` returns. The page says
what stands in the field, and it does the rest: it waits until typing pauses,
cancels a search that a newer text replaced, and keeps the last results until
the next ones are there. While `holdCollection` holds the same scope, the
results stay current with it.

<!-- example: apps/web/src/components/kits/showSearch.ts#search -->

```ts
import { holdSearch, type LiveStore } from "@fitzzero/quickdraw-core/client/core";

/** Shows in `list` the tasks of a project that match `field`. Returns what lets go of them. */
export function showSearch(
  live: LiveStore,
  projectId: string,
  field: HTMLInputElement,
  list: HTMLElement,
) {
  const found = holdSearch(
    live,
    { contract: task, method: "search", scope: projectId },
    ({ items, isLoading, error }) => {
      list.replaceChildren(
        ...items.map((card) => {
          const row = document.createElement("li");
          row.textContent = card.title;
          return row;
        }),
      );
      list.ariaBusy = String(isLoading);
      list.title = error?.message ?? "";
    },
  );
  // sent once typing pauses; a search that is still on its way then is cancelled
  field.addEventListener("input", () => found.type(field.value));
  return found.release;
}
```

An admin's pages take two functions. `holdAdminServices(live, contracts,
listener, { requires })` lists the services that the user may see, as
`useAdminServices` does: it asks only those the user's grants allow, and one
that refused only when the user's grant on it changes. When an `adminMeta` fails
otherwise, with `TIMEOUT` for example, the snapshot has its `error`, and the
holding's `refresh()` asks again. `adminScreenOf(live, { contract })` has the
admin kit's methods of one service, typed by field name as `adminOf`'s are. Its
queries have `hold(input, listener)` and `call(input)`, and its writes
`call(input)`. Whoever holds rows anew has them read again.

<!-- example: apps/web/src/components/kits/showAdmin.ts#admin -->

```ts
import {
  adminScreenOf,
  holdAdminServices,
  type LiveStore,
} from "@fitzzero/quickdraw-core/client/core";

const contracts = { task };

/** Shows the names of the services this admin may see in `menu`, and `open`s one's page. */
export function showMenu(
  live: LiveStore,
  menu: HTMLElement,
  open: (key: keyof typeof contracts) => void,
) {
  return holdAdminServices(live, contracts, ({ services }) => {
    menu.replaceChildren(
      ...services.map(({ key, displayName }) => {
        const button = document.createElement("button");
        button.textContent = displayName;
        button.addEventListener("click", () => open(key));
        return button;
      }),
    );
  }).release;
}

/** Shows how many rows a service has in `line`, and changes one. */
export function showRows(live: LiveStore, key: keyof typeof contracts, line: HTMLElement) {
  const admin = adminScreenOf(live, { contract: contracts[key] });
  const page = admin.adminList.hold({ page: 1 }, ({ data, error }) => {
    line.textContent = error?.message ?? `${String(data?.total ?? "…")} rows`;
  });
  return {
    async change(id: string, data: Readonly<Record<string, unknown>>) {
      const written = await admin.adminUpdate?.call({ id, data });
      // the kit's reads are not live: the page shows the row the write returned
      page.setData(
        (last) =>
          last &&
          written && { ...last, items: last.items.map((row) => (row.id === id ? written : row)) },
      );
    },
    close: page.release,
  };
}
```

Who is at the page says `whoIsHere(connection)`. Its `current()` gives
`{ is, userId, isAdmin, isSlow, isLost }`, and `subscribe(listener)` hears of
each change. `is` has one word for each thing that a page shows:

| `is`              | What happened                                                                         | The page                                |
| ----------------- | ------------------------------------------------------------------------------------- | --------------------------------------- |
| `"connecting"`    | nobody knows yet who is here; `isSlow` once that has lasted 2.5 s (`slowAfterMs`)     | waits, and says so once it's slow       |
| `"signed in"`     | `userId` is here; `isLost` while the line is gone                                     | shows what is theirs                    |
| `"signed out"`    | nobody is, or the server ended their session; it stays so through each new connection | shows the sign-in                       |
| `"too old"`       | the server speaks another protocol than the page's code                               | loads again by itself, once             |
| `"somebody else"` | another user signed in, in another tab for example                                    | shows nothing of the first one any more |

At `"somebody else"` the page loads again, or calls the app's own
`onOtherUser(nextUserId)` instead. It never loads again because somebody was
signed out. When they come back to the page (`focus`, `visibilitychange`), it
connects once more, since they may have signed in in another tab. The timer
and the page's events are there only while somebody listens. Make one for each
connection, and keep it: it remembers whose page this is. `isAdmin` is true
with an `"Admin"` grant on any service, enough for showing a link; the server
checks each call.

<!-- example: apps/web/src/components/showDoor.ts#door -->

```ts
import {
  type QuickdrawConnection,
  signInUrl,
  waysToSignIn,
  type WhoIsHere,
  whoIsHere,
} from "@fitzzero/quickdraw-core/client/core";

const API_URL = "http://localhost:4000";

/** Shows a link for each way to sign in, which comes back to this very page. */
async function showSignIn(door: HTMLElement, here: WhoIsHere): Promise<void> {
  // asks once more when that fails, and never rejects
  const ways = await waysToSignIn({ apiUrl: API_URL });
  // somebody may have signed in meanwhile, in another tab
  if (here.current().is !== "signed out") {
    return;
  }
  if (ways === undefined) {
    door.textContent = "The server doesn't answer. Load the page again in a moment.";
    return;
  }
  door.replaceChildren(
    ...ways.oauth.map(({ id, name }) => {
      const link = document.createElement("a");
      link.textContent = `Sign in with ${name}`;
      link.href = signInUrl(id, { apiUrl: API_URL, returnTo: location.href });
      return link;
    }),
  );
}

/** Opens the page for whoever is here, and shows the door to everybody else. */
export function showDoor(
  connection: QuickdrawConnection,
  door: HTMLElement,
  open: (userId: string) => void,
) {
  const here = whoIsHere(connection);
  let last: string | undefined;
  const draw = (): void => {
    const { is, userId, isSlow, isLost } = here.current();
    document.body.classList.toggle("is-lost", isLost);
    door.hidden = is === "signed in";
    if (is === "connecting") {
      door.textContent = isSlow ? "Still connecting…" : "";
    } else if (is === "somebody else") {
      // the page is about to load again, for them
      door.textContent = "";
    }
    if (is === last) {
      return;
    }
    last = is;
    if (userId !== undefined) {
      open(userId);
    } else if (is === "signed out") {
      void showSignIn(door, here);
    }
  };
  const stop = here.subscribe(draw);
  draw();
  return stop;
}
```

A room takes four functions. `holdJoin` runs the joining method on every
connection and shows what `useJoin` returns; `release()` ends the re-joins,
and the socket stays in the room until a method leaves it. `channelOf` sends
on a channel, to the room's host where that one serves it, and says whether
the line takes a message (`isReady`, `onReady(listener)`). `onEvent` calls its
listener with each payload as it arrives, and `holdPresence` with the user ids
in the room.

<!-- example: apps/web/src/components/kits/showRoom.ts#room -->

```ts
import {
  channelOf,
  holdJoin,
  holdPresence,
  onEvent,
  type LiveData,
} from "@fitzzero/quickdraw-core/client/core";

/** Shows in `line` who is on a project's board, and where a cursor is. */
export function showRoom(live: LiveData, projectId: string, line: HTMLElement) {
  const seen = { here: 0, lastX: 0 };
  const draw = (): void => {
    line.textContent = `${String(seen.here)} here; a cursor at ${String(seen.lastX)}`;
  };
  const held = [
    // joins the board's room on every connection: a reconnect is a new socket in no room
    holdJoin(
      live,
      { contract: task, method: "enterBoard", input: { projectId } },
      ({ status, error }) => {
        line.className = status;
        line.title = error?.message ?? "";
      },
    ),
    // user ids, once enterBoard joined the room
    holdPresence(live, { room: `board:${projectId}` }, (userIds) => {
      seen.here = userIds.length;
      draw();
    }),
    onEvent(live, { contract: task, event: "cursorMoved" }, ({ x }) => {
      seen.lastX = x;
      draw();
    }),
  ];
  const cursor = channelOf(live, { contract: task, channel: "cursor" });
  return {
    // dropped, never kept for later, while there is no connection
    move: (taskId: string, x: number) => cursor.send({ projectId, taskId, x }),
    close: () => {
      for (const each of held) {
        each.release();
      }
    },
  };
}
```

A game loop or a canvas in a React page works the same way, with the page's own
live data: `useQuickdraw().live`. `channelOf`, `onEvent`, `holdStream`,
`holdJoin` and `holdPresence` take it, so nothing that arrives forty times a
second renders a component. They use the page's connection, and a stream that a
hook shows too is subscribed once. `live` stays the same object while the page
keeps its connection. Rows, collections, queries and mutations stay the hooks'
there: `holdEntity` and the others take a live store only.

<!-- example: apps/web/src/components/kits/RoomLine.tsx#line -->

```tsx
import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
import { useEffect, useRef } from "react";

/** The line that showRoom draws, in a React page: no cursor renders a component. */
export function RoomLine({ projectId }: { readonly projectId: string }) {
  const { live } = useQuickdraw();
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (line.current === null) {
      return undefined;
    }
    return showRoom(live, projectId, line.current).close;
  }, [live, projectId]);
  return <p ref={line} />;
}
```

`holdStream` has a `refresh()`. It asks for a new seed, which replaces the
items: a game that lost track of its world asks for a whole one this way. The
items stay until then, and none shows twice. It resolves once the seed is there
or was refused, and at once when no connection is coming. Each item stays the
same object from one list to the next. A listener that wants each one once looks
for the last one it had, and takes what follows it, or the whole list when that
one is gone.

Code that keeps a TanStack `QueryClient` (a React Native module, a Node
client beside hooks) holds live rows and collections in it instead, from
`./client`, still without React: `liveDataOf(connection, queryClient)` holds
them for code without hooks, and `createInvalidationCoordinator(queryClient)`
invalidates as the hooks do. A row or scope held that way keeps its entry
for as long as it is held, however long past the `QueryClient`'s `gcTime`;
once its last holder lets it go (the function `entities.subscribe` returns,
or a scope holding's `release()`), TanStack collects the entry `gcTime`
later, unless a hook shows it.

A client in another language (a Godot game, a native app) speaks the wire
itself: [`docs/protocol-v5.md`](https://github.com/fitzzero/quickdraw/blob/main/docs/protocol-v5.md) is its specification,
generated from the protocol's source, and [`examples/godot`](https://github.com/fitzzero/quickdraw/tree/main/examples/godot)
holds a GDScript client written from it. [`docs/clients.md`](https://github.com/fitzzero/quickdraw/blob/main/docs/clients.md)
compares the three ways in.

## Kits

The methods most services write by hand, as one-line opt-ins (design:
section 12). Each kit's contract half comes from the package root and makes
ordinary contract entries; its handlers come from `./server`. Lint's
`prefer-kit` reports a method written by hand that a kit implements (`get`,
`list`, `create`, `getTask`, ...) in a service that uses no kit, and one
that duplicates what a kit spread beside it serves (a `getNote` beside
`crud.handlers(note, { access: { get } })`); one that must stay
hand-written says why in a `// quickdraw: hand-written because ...`
comment above it.

### Read/write kit

`crud.contract` returns entries for exactly the methods it names, and
`crud.handlers` implements exactly those, each with the access form it is
given:

<!-- example: packages/shared/src/kits/crud.ts -->

```ts
import { crud, defineContract, mutation } from "@fitzzero/quickdraw-core";
import { z } from "zod";
import { cardSchema, taskSchema } from "../schemas";

const newTaskSchema = z.object({ projectId: z.string(), title: z.string() });
// every field optional; what an input shows when somebody empties it stands here once
const taskPatch = z
  .object({ title: z.string().min(1, "Give it a title"), status: z.string() })
  .partial();

export const task = defineContract("taskService", {
  describe: "Tasks on a project's board.",
  entity: taskSchema,
  projections: { card: cardSchema },
  methods: {
    ...crud.contract({
      entity: taskSchema,
      get: true,
      getMany: true,
      list: { item: cardSchema, filter: ["projectId", "status"], sort: ["ordinal", "title"] },
      create: { input: newTaskSchema },
      // the kit adds `id`
      update: { input: taskPatch },
      delete: true,
      reorder: { column: "ordinal", within: "projectId" },
      // the kit adds `ids`
      bulkUpdate: { input: taskPatch },
      bulkDelete: true,
    }),
    archive: mutation({
      input: z.object({ id: z.string() }),
      output: "entity",
      describe: "Archives a task, which leaves its board.",
    }),
  },
});
```

<!-- example: apps/api/src/services/kits/crud.ts#service -->

```ts
import { crud, inherit, nextOrdinal } from "@fitzzero/quickdraw-core/server";

export const taskService = qd.defineService(task, {
  model: "task",
  access: inherit({ from: projectContract, via: "projectId" }),
  methods: {
    ...crud.handlers(task, {
      access: {
        get: { entry: "Read" },
        getMany: "authenticated",
        list: "authenticated",
        create: { scope: "Moderate", of: projectContract, id: "projectId" },
        update: { entry: "Moderate" },
        delete: { entry: "Admin" },
        reorder: { entry: "Moderate" },
        bulkUpdate: "authenticated",
        // all or nothing: Admin on every id, as delete needs
        bulkDelete: { entry: "Admin", id: "ids" },
      },
      // what `create` writes: columns from the principal, the next ordinal
      prepare: async (input, ctx, db) => ({
        ...input,
        assigneeId: ctx.principal.userId,
        ordinal: await nextOrdinal(db, "task", { projectId: input.projectId }),
      }),
    }),
    archive: {
      access: { entry: "Moderate" },
      handler: ({ input, db }) =>
        db.task.update({ where: { id: input.id }, data: { status: "archived" } }),
    },
  },
});
```

- `prepare` gets the app's database client as `db`; annotate it with the
  client's type (`db: AppDb`) to use it typed, and the handlers spread into
  `qd.defineService` refuse a type that is not the service's client (the
  sharing kit's `resolveUser` and `onChange` take `db` the same way).
- Each method needs a form: one missing from `access` does not compile.
  `get`, `update`, `delete` and `reorder` act on `input.id`, which
  `{ entry: L }` checks; a write on one row also needs the row level
  (`Moderate`, or the form's `entry`) on that row whatever its form, so
  `update: "authenticated"` edits no row. `create` makes a new row and
  checks no row of its own: it needs that row level on each parent its new
  row names (each anchor column it writes, below), whatever its form, so
  `create: "authenticated"` writes into no project its caller cannot
  moderate; give it `{ scope: "Moderate", of: project, id: "projectId" }`.
  `list`, `getMany`, `bulkUpdate`
  and `bulkDelete` act on many rows, so they also keep only the rows the
  service's policy gives the caller at the form's `entry` or `scope` level
  (else `Read` for reads and `Moderate` for writes; a bulk method's form
  that names none takes `update`'s or `delete`'s row level when it is
  higher): a list never shows a row `get` would refuse, and a bulk delete
  never deletes a row `delete`'s `{ entry: L }` would refuse. When the
  single-row form names no row level (`{ service: L }`, `custom`), give the
  bulk method the same form. A service-wide `Admin` grant reaches every row,
  and a grant a `{ service: L }` form names is a row level of the grant on
  every row (the read is not filtered, and its rows are stripped at the
  grant). A `"public"` read's rows are not filtered (a public bulk write
  still needs a level on each row), nor are any on a service without a
  policy, where the form is the whole check: there these methods (and
  `search`) must be `"public"` or `{ service }`, or the service is refused
  when it is defined.
- `list({ filter?, sort?, cursor?, limit?, totalCount? })` returns
  `{ items, nextCursor, totalCount? }`: equality filters and one sort field,
  limited to the declared fields (anything else is `VALIDATION`; a field
  above the caller's level is `FORBIDDEN`, and a default sort on one falls
  back to `id`), keyset cursors that stay put when rows are inserted, 50
  items by default and at most 200 (a larger `limit` is clamped), and a
  total only when asked (a second statement). A sort value too long for a
  cursor (4,096 characters) makes the cursor name its row instead: the next
  page reads that row first, and the cursor is `VALIDATION` once the row has
  left the list (or for a caller whose list never held it). Such a cursor
  follows its row: a change to that row's sort value between pages can skip
  or repeat rows. Items are the `item`
  projection, stripped of fields above the level the page was read at, as
  collection items are.
- `getMany({ ids })` (at most 200) leaves out ids the caller cannot read and
  ids with no row. Bulk writes skip rows the caller cannot write, run in one
  transaction and return `{ count }`; give one `{ entry: L, id: "ids" }` to
  refuse the whole call instead of skipping rows (an empty `ids`, or an id
  with no row, is then `FORBIDDEN`).
- Writes go through the tracked client: `create` sends `added`, `update` a
  patch and `delete` `removed`, and a bulk write past a scope's
  `bulkThreshold` sends it one `reset`. A missing row is `NOT_FOUND`, a
  unique violation `CONFLICT`.
- Without a service-wide `Admin` grant, `update` and `bulkUpdate` (and the
  admin kit's writes) never set a column the policy reads (an owner column,
  an access list), even one an anchored collection also scopes by. They
  never set a membership table's entry, user or role column that any policy
  reads either: change memberships with the sharing kit. They move a row
  into another parent (an `inherit` policy's `via`, an anchored
  collection's scope column) only when the caller's level on the new parent
  meets the method's row level. Each refusal is `FORBIDDEN`. An `inherit`
  `via` column stays movable, so never inherit a row's access from the
  users' own rows (`inherit({ from: user, via: "ownerId" })`): a caller
  would hand the row to themself.
- `create` takes a column the policy reads, and a membership column, only
  from `prepare` (`ownerId: ctx.principal.userId`), never from a caller
  without a service-wide `Admin` grant. It writes a parent only where the
  caller has the row level on it, after `prepare` ran.
- Every kit write holds column values only, in every environment and for
  every caller, a service-wide Admin included: a key that is a relation of
  the model (one a projection selects with a nested `select`) or a value
  that is a Prisma nested write (`{ connect }`, `{ update }`, a to-many
  `{ set: [...] }`) is `VALIDATION`, since nested writes are not tracked
  and would skip the checks above. A `prepare` that returns one is
  `INTERNAL`. A Json value whose own key is a relation operation holding an
  object or list, or `delete`/`disconnect` set to `true`, is refused too;
  keep such data one level deeper. Any `{ set: [...] }` is refused, a scalar
  list's included: write a scalar list as the list itself.
- `reorder({ id, beforeId?, afterId? })` puts the row between its new
  neighbors (`beforeId` comes right before it) with one write, or renumbers
  the `within` list in steps of 1,024 when no gap is left, in a transaction
  given 5 s plus 10 ms per row of the list. The neighbors it names need the
  method's row level, as the moved row does (a neighbor below it is
  `NOT_FOUND`, as a missing one is), and the list is the rows sharing the
  `within` values that the caller may write: a list with no `within` or a
  null one is each caller's own. The rows it names are read through that
  same filter, so a policy whose filter matches no row (a `resolver` without
  `where`) moves nothing below a service-wide grant, as its lists show
  nothing. Moves run SERIALIZABLE: of two at
  once into one gap the database fails one, and the server makes that one
  again by itself, with the caller's rights and the list read anew. It is
  `CONFLICT` (try again) only when three tries in a row met another write.
- The generated inputs carry JSON Schema, so the kit's methods are MCP tools
  too. For hand-written handlers, `./server` has `requireRow(row, message?)`
  (`NOT_FOUND` for a missing row) and `nextOrdinal(db, model, where)`.

The typed client has no hook for infinite scroll. Page through `list` with
TanStack's `useInfiniteQuery`, keyed by the list's own `key` (with a suffix,
since pages are not one list result) and fetching with its `call`, so
`qd.invalidate(qd.task.list)` refetches the pages too. `no-untyped-client`
accepts this form for the hooks the typed client has none of
(`useInfiniteQuery`, `useSuspenseQuery`, `useQueries`, `queryOptions` and
their variants):

<!-- example: apps/web/src/components/kits/TaskPages.tsx#component -->

```tsx
export function TaskPages({ projectId }: { readonly projectId: string }) {
  const queryClient = useQueryClient();
  const filter = { projectId };
  // the list's own key (plus a suffix: pages are not one list result) and call,
  // so qd.invalidate(qd.task.list) refetches these pages too
  const pages = useInfiniteQuery({
    queryKey: [...qd.task.list.key({ filter }), "pages"],
    queryFn: ({ pageParam, signal }) =>
      qd.task.list.call({ filter, cursor: pageParam, limit: 50 }, { signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    // the last project's pages stay shown while the next one's load, but never another user's:
    // placeholderFromSession, called on every render, drops what a switch of users left
    placeholderData: placeholderFromSession(queryClient, keepPreviousData),
  });
  const cards = pages.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      <ul>
        {cards.map((card) => (
          <li key={card.id}>{card.title}</li>
        ))}
      </ul>
      {pages.hasNextPage ? (
        <button type="button" onClick={() => void pages.fetchNextPage()}>
          More
        </button>
      ) : null}
    </>
  );
}
```

A mounted TanStack hook keeps the last query that held data and makes its
placeholder from it, and after a switch of users that query is the last
user's: a member's `useQuery` and `useSearch` drop it themselves, and a hook
of the app's own does so when its `placeholderData` goes through
`placeholderFromSession(queryClient, placeholderData)` from `./client`,
called on every render (TanStack reuses a placeholder without asking while
the option is the same function), as above. Until the hello on new
credentials arrives, the cache also still holds the last user's results,
which a member's hooks hide and a hook of the app's own does not: render it
only while `isKnown`, as `AuthGate` above does.

### Search kit

`search.contract` makes one query, `search`, and `search.handlers`
implements it; on the client, its member gets `useSearch`:

<!-- example: packages/shared/src/kits/search.ts -->

```ts
import { defineContract, search } from "@fitzzero/quickdraw-core";
import { cardSchema, taskSchema } from "../schemas";

export const task = defineContract("taskService", {
  describe: "Tasks on a project's board.",
  entity: taskSchema,
  projections: { card: cardSchema },
  methods: {
    // looks in title and notes; a call may keep to one scope of byProject
    ...search.contract({
      entity: taskSchema,
      // a scoped search's results are its collection's items
      item: cardSchema,
      fields: ["title", "notes"],
      scope: "byProject",
    }),
  },
  collections: {
    byProject: {
      describe: "A project's tasks, in board order.",
      scope: "projectId",
      item: "card",
      order: [
        ["ordinal", "asc"],
        ["id", "asc"],
      ],
    },
  },
});
```

<!-- example: apps/api/src/services/kits/search.ts#service -->

```ts
import { inherit, search } from "@fitzzero/quickdraw-core/server";

export const taskService = qd.defineService(task, {
  model: "task",
  access: inherit({ from: projectContract, via: "projectId" }),
  collections: { byProject: { anchor: projectContract } },
  methods: { ...search.handlers(task, { access: "authenticated" }) },
});
```

<!-- example: apps/web/src/components/kits/TaskSearch.tsx#component -->

```tsx
export function TaskSearch({ projectId }: { readonly projectId: string }) {
  const [text, setText] = useState("");
  // debounced, superseded searches cancelled, results live while the board is open
  const { items, isSearching } = qd.task.search.useSearch(text, { scope: projectId });
  return (
    <>
      <input value={text} onChange={(event) => setText(event.target.value)} />
      {isSearching ? <p>Searching…</p> : null}
      <ul>
        {items.map((card) => (
          <li key={card.id}>{card.title}</li>
        ))}
      </ul>
    </>
  );
}
```

- `search({ q, scope?, cursor?, limit? })` returns `{ items, nextCursor }`
  (and `rev`, below). `q` is trimmed, and one shorter than `minLength`
  (default 2) finds nothing and reads nothing. 20 results by default, at
  most 100, with keyset cursors as for `list`. There is no ranking: a call
  with `scope` comes in the scope collection's order, one without by id.
- By default a row matches when one of the declared `fields` contains `q`,
  ignoring case; `%`, `_` and `\` in `q` are taken literally. `fields` is an
  explicit list because an unbounded "contains" over every column is slow. A
  field the reader's level does not receive (a field tier) is not searched,
  so whether a row matches never tells what that field holds.
- A search finds only rows the caller can read, as `list` does: the policy's
  `accessWhere` at the form's `entry` or `scope` level, else `Read`; a
  `"public"` search is not filtered and hides every tiered field. With
  `scope`, only that scope's members (its column, or its `via` junction's
  links, and `where`), and only for a caller who may open the scope as
  `qd:col:sub` decides (`UNAUTHENTICATED` without a principal, `FORBIDDEN`
  below the collection's `access` on its anchor). A `via` scope is searched
  among at most its collection's `maxLimit` links, the first by row id.
  Identical concurrent searches by one caller run once (`share: "caller"`).
  For a contract with several search methods, `method` names the one a
  `search.handlers` call implements.
- `strategy` replaces how rows are found; the kit still adds the access
  filter, the scope and paging. `where(q, ctx)` returns a filter;
  `ids(q, ctx, { limit })` returns ranked ids from an index of your own,
  which the kit reads, keeps to the rows the caller may read (so a page can
  hold fewer than `limit`) and returns in that order as one page. Postgres
  full-text search through a `tsvector` column the app maintains (a
  generated column or a trigger, with a GIN index):

<!-- example: apps/api/src/services/kits/search.ts#fulltext -->

```ts
export const fullTextSearch = search.handlers(task, {
  access: "authenticated",
  strategy: {
    // Prisma cannot filter on a tsvector column: find the ids with SQL. Keep
    // to the caller's rows (here, their projects' tasks) before LIMIT, so
    // other users' matches never fill the 1,000; the kit's access filter
    // still applies to what comes back.
    where: async (q, ctx) => {
      const rows = await db.$queryRaw<{ id: string }[]>`
        SELECT t.id FROM "Task" t
        JOIN "ProjectMember" m ON m."projectId" = t."projectId"
        WHERE m."userId" = ${ctx.principal.userId}
          AND t."searchVector" @@ websearch_to_tsquery('english', ${q})
        LIMIT 1000`;
      return { id: { in: rows.map((row) => row.id) } };
    },
  },
});
```

For results by relevance, return the ids from `ids` instead, ordered by
`ts_rank("searchVector", query) DESC` and limited to `limit`.

- `useSearch(q, { scope?, debounceMs?, limit?, enabled? })` sends `q` once
  typing pauses (200 ms), cancels a search still on its way when the next
  one is sent (`qd:cancel`), keeps the last results in the same scope shown
  meanwhile, and returns `{ items, hasMore, isSearching, isLoading, error }`.
  A scoped search's page carries the revision it was read at (`rev`) when
  its items are exactly the scope collection's items: while a
  `useCollection` holds that scope, they are kept in its cache and shown as
  it holds them, so another user's rename of a result shows at once, with
  no second search and no subscription of the search's own.

### Sharing and membership kit

`sharing.contract` makes the methods for one of the two ways a policy shares
rows, and `sharing.handlers` implements them on the access list or the
membership table the service's own policy reads:

<!-- example: packages/shared/src/kits/sharing.ts -->

```ts
import { defineContract, sharing, via } from "@fitzzero/quickdraw-core";
import { z } from "zod";

const projectSchema = z.object({ id: z.string(), name: z.string() });

export const project = defineContract("projectService", {
  describe: "Projects and the people they are shared with.",
  entity: projectSchema,
  methods: {
    // the JSON access list jsonAcl reads: share, unshare, setLevel, listShares
    ...sharing.contract({ mode: "acl" }),
    // the table members reads: invite, remove, leave, setRole, listMembers; by name too
    ...sharing.contract({
      mode: "members",
      methods: ["invite", "inviteByName", "remove", "leave", "setRole", "listMembers"],
    }),
  },
  collections: {
    // each user's projects: an invite adds the project; a remove, a leave or a role below Read takes it out
    mine: {
      describe: "The projects a user is a member of.",
      scope: via({ model: "projectMember", entry: "projectId", scope: "userId" }),
      item: "entity",
      order: [["id", "asc"]],
    },
  },
});
```

<!-- example: apps/api/src/services/kits/sharing.ts#service -->

```ts
import { anyOf, jsonAcl, members, sharing } from "@fitzzero/quickdraw-core/server";

export const projectService = qd.defineService(project, {
  model: "project",
  access: anyOf(
    jsonAcl("acl", { owner: "ownerId" }),
    members({ model: "projectMember", entry: "projectId", user: "userId", level: "role" }),
  ),
  collections: { mine: { scopeAccess: "self" } },
  methods: {
    ...sharing.handlers(project, {
      // the one user a by-name call means, or null (NOT_FOUND): an email is unique
      // (and wins when both are given), a display name counts only when exactly
      // one user has it
      resolveUser: async ({ name, email }) => {
        if (email !== undefined) {
          return (await db.user.findUnique({ where: { email }, select: { id: true } }))?.id;
        }
        if (name === undefined) {
          return null;
        }
        const named = await db.user.findMany({ where: { name }, select: { id: true }, take: 2 });
        return named.length === 1 ? named[0]?.id : null;
      },
      // runs inside the change's transaction: its writes commit with it, a throw undoes it
      onChange: async (change, ctx) => {
        ctx.log.info("sharing changed", { kind: change.kind, id: change.id, user: change.userId });
        // the flush revokes their subscriptions, but rooms are the app's: a user whose entry or
        // membership is gone leaves the project's board on every node (removeFromBoard, rooms.ts)
        if (change.after === null) {
          await removeFromBoard(change.id, change.userId);
        }
      },
    }),
  },
});
```

- Access list methods: `share({ id, userId, level })` gives a user `Read`,
  `Moderate` or `Admin` (replacing a level they had, unless it is above the
  caller's), `setLevel` changes the level of a user the row is shared
  with, `unshare({ id, userId })`
  takes it away, and `listShares({ id })` lists the row's shares; each
  returns the list as `[{ userId, level }]`, one entry per user. Membership
  methods: `invite({ entryId, userId, role? })` and
  `setRole({ entryId, userId, role })` return the member as
  `{ userId, role, level }`, `remove({ entryId, userId })` and
  `leave({ entryId })` return `null`, and
  `listMembers({ entryId, cursor?, limit? })` pages the members in user id
  order (50 by default, at most 200). `shareByName` and `inviteByName` take
  `name` or `email` instead of `userId`, and need `resolveUser`, which
  returns exactly one user's id or `null` (`NOT_FOUND`): an email by
  `findUnique`, a name only when exactly one user has it, as above, never
  the first of several (a `findFirst` by name shares with whoever
  registered that name first); a mode adds every method but those two
  unless `methods` names its own list.
- Who may call: a change needs `{ entry: "Admin" }` on the row, a list
  `{ entry: "Read" }`, and `leave` a signed-in member (`FORBIDDEN` for
  anyone else). `access: { share: { entry: "Moderate" } }` replaces one
  method's form. Whatever the form, no caller shares, sets or invites at a
  level above their own on the row, nor changes or removes a user whose
  current level there is above their own (`FORBIDDEN`; a service-wide
  grant counts where the form names `service`; equal levels may, so one
  Admin changes another), and each change reads the caller's level again
  inside its transaction, refusing one lowered by a concurrent change
  (`FORBIDDEN`).
- The kit changes the list or the table the service's policy reads, alone
  or inside `anyOf`, and takes their names from it: a service whose policy
  has none for a mode the contract uses (or two) fails when it is defined.
  Roles are the policy's `levels` keys, or the level names `Read`,
  `Moderate` and `Admin` without it; another role is `VALIDATION`, and
  `invite` without a role gives the lowest one that can read the row.
  Roles that map to one level are peers: with
  `{ owner: "Admin", admin: "Admin" }` an `admin` may demote or remove the
  `owner`, so protect an owner with an owner column
  (`anyOf(owner("ownerId"), members(...))`).
- The owner's access never changes (`CONFLICT`). A row keeps its last
  Admin, counted across every policy of an `anyOf`: an owner column, an
  `Admin` entry of the access list, an `Admin` member (so a project's owner
  may remove its only Admin member). Taking the last one away, by
  `unshare`, a lower level, `remove`, `leave` or `setRole`, is `CONFLICT`.
  An access list the policy cannot read is `CONFLICT` and left as it is; an
  entry's other keys are kept. Inviting a member is `CONFLICT`, an unknown
  user `NOT_FOUND`, and a change to the level or role a user has already
  writes nothing.
- Each change reads and writes in one SERIALIZABLE transaction, so two
  changes to one row at once cannot lose one or both remove the last two
  Admins: the database fails the second. It also fails a change when
  something else stored the same row in the same moment. The server then makes
  the change again by itself, from its beginning: a caller who lost their
  level meanwhile is refused. It is `CONFLICT` (try again) only when three
  tries in a row met another write. The writes go through the tracked client, so the flush revokes
  the live subscriptions of whoever lost access (`qd:revoked`) and sends
  the `via` collections over the table `added` and `removed`; the kit sends
  nothing itself. The by-name methods tell a row's owner whether an account
  exists; list them only where that is acceptable.
- App rooms are not subscriptions: a user who loses access stays in the
  rooms a method joined them to until the app takes them out. The example's
  `onChange` does that when the change leaves the user with no entry or
  role (`change.after === null`): `removeFromBoard` takes their sockets out
  of the project's board on every node. With custom `members` `levels`, a
  role below the join's level must take the user out too. Under `anyOf` a user who still has
  the other list is taken out too, and joins again on their next connection
  (`useJoin`). `onChange` runs inside the change's transaction, before it
  commits: a join that runs before the commit (a check that still sees the
  old list) puts the user back until they disconnect, and a change whose
  commit fails has still taken them out until their next connection.
- **`onChange` can run more than once for one change**, up to three times:
  when another write was in the way, the transaction is rolled back and
  begins again, `onChange` with it. What it writes with its `db` is stored
  once, with the change. What it does elsewhere is not taken back: a mail, a
  push, a call to another service or a room event sent there can go out
  twice, or for a change that is refused in the end. So write down with `db`
  what is to be sent (a row that a job sends from), or send it in the method,
  once the kit's handler has returned. `ctx.rooms.leave` there is fine: doing
  it twice does no harm.

### Admin kit

Back-office methods for every row of a service, only for service
administrators, with the screen's fields derived from the entity (design:
section 12.4). `admin.contract` makes ordinary, typed entries, and
`admin.handlers` implements them:

<!-- example: packages/shared/src/kits/admin.ts -->

```ts
import { admin, defineContract } from "@fitzzero/quickdraw-core";
import { taskSchema } from "../schemas";

export const task = defineContract("taskService", {
  describe: "Tasks on a project's board.",
  // Zod 4.2 or later: the fields come from its JSON Schema
  entity: taskSchema,
  methods: {
    // adminList, adminGet, adminCreate, adminUpdate, adminDelete,
    // adminMeta, adminSubscribers, adminReemit; `expose` picks fewer
    ...admin.contract({
      entity: taskSchema,
      filter: ["status"],
      sort: ["ordinal", "title"],
      // the only fields adminCreate and adminUpdate take; `[]` when an admin edits none
      editable: ["projectId", "title", "status"],
    }),
  },
});
```

<!-- example: apps/api/src/services/kits/admin.ts#service -->

```ts
import { admin, inherit } from "@fitzzero/quickdraw-core/server";

export const taskService = qd.defineService(task, {
  model: "task",
  access: inherit({ from: projectContract, via: "projectId" }),
  methods: {
    ...admin.handlers(task, {
      // the default: from the service name
      displayName: "Tasks",
      // never shown, returned or written
      hiddenFields: ["notes"],
      // the only fields adminCreate and adminUpdate write, the contract's list; the rest are read-only
      editable: ["projectId", "title", "status"],
      fieldOverrides: { assigneeId: { type: "relation", relationService: "userService" } },
    }),
  },
});
```

<!-- example: apps/web/src/components/kits/AdminTasks.tsx#component -->

```tsx
export function AdminTasks() {
  // [{ key: "task", serviceName, displayName }]
  const { services } = useAdminServices(qd);
  const { data } = qd.task.admin.adminList.useQuery({ page: 1, sort: { field: "title" } });
  const update = qd.task.admin.adminUpdate.useMutation({
    // the kit's reads are queries, not live data: after this screen's own write,
    // read the page again and put the row the write returned in adminGet's cache
    onSuccess: (row) => {
      qd.invalidate(qd.task.admin.adminList);
      qd.task.admin.adminGet.setData({ id: row.id }, row);
    },
  });
  return (
    <table aria-label={services[0]?.displayName}>
      <tbody>
        {data?.items.map((row) => (
          <tr key={row.id}>
            <td>{row.title}</td>
            <td>
              <button
                type="button"
                onClick={() => update.mutate({ id: row.id, data: { status: "done" } })}
              >
                Done
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
```

- Who may call: every method defaults to `{ service: "Admin" }`, the
  caller's service-wide grant. A row-level `Admin` (the row's owner, an
  access list entry, a member) is `FORBIDDEN`, with or without
  `adminBypass`. `access: { adminList: { service: "Moderate" } }` replaces
  one method's form; whatever the form, the method reaches every row, and
  rows go out with only the fields the caller's service-wide grant reaches
  (a `fields` tier above it is left out, and a filter, sort or write that
  names such a field is `FORBIDDEN`).
- `adminList({ page?, pageSize?, filter?, sort? })` returns
  `{ items, total, page, pageSize, totalPages }`: page numbers from 1, 20 rows
  by default and at most 100 (a larger `pageSize` is clamped), in two
  statements. `filter` is equality on the fields `admin.contract` declares
  and `sort` one declared field (the first one by default, then `id`):
  anything else, an operator object, `where` or `orderBy`, is `VALIDATION`.
- `adminGet({ id })` returns the row; `adminCreate({ data })` and
  `adminUpdate({ id, data })` write the entity's fields through the tracked
  client, so subscribers and collections get the same frames as for any
  other write; `adminDelete({ id })` returns `null`. `id`, `createdAt` and
  `updatedAt` are never writable, nor are hidden fields, those an override
  made read-only or those `editable` leaves out (`VALIDATION`); without a
  service-wide `Admin` grant, nor are the columns the policy reads, and a
  row moves to another parent only with the row level on it (`FORBIDDEN`,
  as for the read/write kit); each value is checked by the entity schema
  itself, and a value the database refuses is `VALIDATION`. A relation of
  the model (a key a projection selects with a nested `select`) or a nested
  write (`{ connect }`, `{ update }`) is `VALIDATION`, for every caller: the
  kit writes column values only. A missing row is `NOT_FOUND`.
- `editable: ["projectId", "title", "status"]` names the only fields `adminCreate` and
  `adminUpdate` write: `adminMeta` reports every other field
  `editable: false`, so a generic form leaves it read-only, and a write
  naming one is `VALIDATION` ("is not editable"). Each must be a field the
  kit shows, never `id` or a timestamp, and a `fieldOverrides` entry may
  not say otherwise. `admin.contract({ entity, editable })` takes the same
  list, so the writes' input checks, types and JSON Schema (and the MCP
  tools made from it) name only those fields; given to both halves, the
  two lists must name the same fields. Without either list the kit writes
  what it wrote in 5.0.0: every field it shows but `id`, the timestamps and
  the model's relations, less those an override made read-only, owner and
  foreign-key columns included: lint's `quickdraw/require-admin-editable`
  warns on an `admin.contract` without the list (`editable: []` when an
  admin edits nothing, since `adminMeta` marks every field editable even when
  `expose` leaves the writes out). An `editable` list, or a
  `fieldOverrides` entry with `editable: true`, that names a relation of the
  model fails when the service is defined.
- `adminMeta()` returns `{ serviceName, displayName, fields }`, one
  `{ name, type, label, required, nullable, editable, showInTable, sortable, filterable, enumValues?, relationService?, kind?, showInForm? }`
  per field: `type` is
  `string`, `number`, `boolean`, `date` (an ISO string with a date format),
  `enum` or `json` from the field's JSON Schema, and `relation` by override;
  `nullable` is whether a write takes `null`: `required: false` is also said
  of an optional field and of one with a default, which refuse it, so a form
  sends `null` for an emptied field only when it is `nullable`;
  `sortable` and `filterable` are the declared fields (`filterable` and
  `nullable` are optional in the `AdminFieldConfig` type, default `false`, so
  field configurations written without them still type); `id` and the
  timestamps come first and are not editable; a relation of the model (a
  field a projection selects with a nested `select`) is `editable: false`;
  `acl`, `serviceAccess` and `service_access` are hidden, and so is the
  column `auth.serviceAccessSource` (a bare dispatcher's
  `serviceAccessSource`) names on this service's model, whatever its name.
- Grants: on a users service, `admin.handlers(user, { grants: true })`
  shows and writes the entity's grants field (`serviceAccess`, or the
  column `auth.serviceAccessSource` names, whatever its name and type; the
  entity schema checks what is written), so the admin screen edits grants
  through `adminUpdate`. Options that clash with that column (hiding it
  beside `grants: true`, or naming it in `editable`, `fieldOverrides`, a
  filter or a sort without), and `grants: true` on an entity with no grants
  field, fail when the server is made.
  Only a caller whose own service-wide grant on that service is `Admin`
  reads or writes it, whatever `access` gives the method: anyone else gets
  rows without it and `FORBIDDEN` for a write, filter or sort naming it.
  The write is tracked, so with `auth.serviceAccessSource` naming the column
  the user's open sockets get the new grants at once, on every node. Such
  an Admin can grant any service, themself included. The field's
  configuration says `kind: "grants"`, so a screen with a grants editor of
  its own finds it without its name, and
  `fieldOverrides: { serviceAccess: { showInForm: false } }` keeps it out
  of a generic create or edit form (a form shows the fields whose
  `showInForm` is not `false`); the kit still reads and writes it.
- Single rights: `adminUpdate` replaces a user's whole set of grants, so a save
  that waited for a lost connection can bring back a right that another admin
  took away. `admin.contract({ entity: userSchema, editable: ["name"], grants: true })`
  adds a ninth method, `adminSetGrants({ id, changes })`, with
  `changes: { taskService: "Moderate", chatService: null }`: a level sets the
  right for that service, `null` takes it away, and every right it doesn't name
  stays as it is stored, one for a service the app no longer has too. It returns
  the row. `admin.handlers` needs `grants: true` as well, and `expose` can name
  the method only with it. Leave the grants field out of `editable`, as here:
  `adminUpdate` then refuses it, and `adminSetGrants` still writes it
  (`adminMeta` says `editable: false` for the field). Whatever `access` says,
  the caller's own service-wide grant must be `Admin` (`FORBIDDEN`). The change
  runs in a transaction that begins again, up to three tries, when another write
  was in the way, and is `CONFLICT` after that. `prepare`, `onWrite` and
  `onCommitted` hear it as an `adminUpdate`, its `data` the whole new set;
  `prepare` and `onWrite` run again with each try, so write with their `db` only
  and send nothing from them. A typed screen calls
  `qd.user.admin.adminSetGrants`, and `adminOf` and `adminScreenOf` have it too.
- `admin.handlers(contract, { onWrite })` runs `onWrite({ method, id,
before?, after }, ctx, db)` after each `adminCreate`, `adminUpdate` and
  `adminDelete`, in one transaction with the write (`db` is the
  transaction's tracked client; a throw undoes the write and fails the
  call): what an admin edit must set off, such as a game reloading its
  tunables, without wrapping the kit's handlers. The rows are the entity,
  every field. Its statements get the development checks a handler's get
  (a loop of writes in it is an `n-plus-one`), as `prepare`'s do.
  `onCommitted({ method, id, before?, after }, ctx)` runs once
  the write has committed (after `onWrite`'s transaction), in a detached
  unit of work of its own: the reply does not wait for it, its writes flush
  on their own, and a throw is logged, the write standing. Apply an edit to
  what runs in memory (a game's simulation) there, so an edit that rolled
  back is never applied. It doesn't run either when the database gave no answer
  to the COMMIT, though the edit may be stored: the call fails with `TIMEOUT`
  then. Without a hook (these two or `prepare`, below) the
  kit opens no transaction. Each handler `admin.handlers` returns resolves
  with its method's output type (`AdminOutputOf<C, M>`), so a wrapper reads
  the row and returns it with no cast.
- `admin.handlers(contract, { prepare })` runs `prepare(call, ctx, db)`
  before each `adminCreate`, `adminUpdate` and `adminDelete`, once the
  caller's access and data were checked, in one transaction with the write
  and `onWrite` (`db` is the transaction's tracked client; a throw undoes
  its writes and the write, and fails the call). `call` is
  `{ method: "adminCreate", data }`, `{ method: "adminUpdate", id, data, before }`
  or `{ method: "adminDelete", id, before }`: `data` is the caller's, and
  `before` the row, every field, as `onWrite` hears it. Before a create or
  an update it may return column values, written over the caller's data:
  a column the server computes (a hash, a slug, the next ordinal), even one
  the caller may not write (hidden, not editable, above their level), but
  never `id`, a timestamp, a relation or a nested write (`VALIDATION`). An
  anchor column it sets (a parent's id, an anchored collection's scope)
  needs the method's row level on the row it names, as the caller's data
  and the read/write kit's `prepare` do (`FORBIDDEN`), so a lowered form
  never moves a row into a parent its caller cannot reach. Returning
  nothing, or `undefined` for a key, keeps the caller's data, and what it
  returns before a delete is ignored. The tracked client never sees
  what the database deletes or clears with a row (`onDelete: Cascade`,
  `SetNull`), so those rows stay in the lists and entities open on them;
  delete or clear them through `db` in `prepare`, and their subscribers are
  told. `prepare` shares the write's transaction, and so its time limit,
  Prisma's 5 seconds by default: for a large cascade, such as a user's
  delete clearing their rows in every service, give that transaction
  another with `admin.handlers(contract, { transaction: { timeoutMs: 30_000 } })`
  (`maxWaitMs`, how long it may wait to start, is Prisma's 2 seconds by
  default; a client's `transactionOptions` changes both for every
  transaction). A write that runs past it is undone and fails `INTERNAL`.
  The call's own time limit still applies, from the call's start: raise
  `limits.callTimeoutMs` above the transaction's `timeoutMs` plus
  `maxWaitMs`, or the caller gets `TIMEOUT` for a write that commits. A
  method's own `timeoutMs` (on its kit entry) raises it for in-process,
  HTTP and MCP callers only: a socket client waits `limits.callTimeoutMs`
  plus 2 s, or its connection's `timeoutMs`. The limits are
  positive numbers of milliseconds, and `transaction` is refused without a
  hook, which opens no transaction, unless the kit has `adminSetGrants`:

<!-- example: apps/api/src/services/kits/admin.ts#prepare -->

```ts
import type { TrackedTransaction } from "@fitzzero/quickdraw-core/prisma";
import { nextOrdinal } from "@fitzzero/quickdraw-core/server";
import type { PrismaClient } from "@project/db";

export const taskAdmin = admin.handlers(task, {
  editable: ["projectId", "title", "status"],
  // runs before each write, in its transaction: `db` is that transaction's tracked client
  prepare: async (call, _ctx, db: TrackedTransaction<PrismaClient>) => {
    if (call.method === "adminCreate" && call.data.projectId !== undefined) {
      // written over the caller's data, a read-only column too: the new task goes last
      return { ordinal: await nextOrdinal(db, "task", { projectId: call.data.projectId }) };
    }
    if (call.method === "adminDelete") {
      // the database deletes the task's label links and clears its subtasks' parent,
      // unseen: do both here, tracked, so the rows and lists open on them are told
      await db.taskLabel.deleteMany({ where: { taskId: call.id } });
      await db.task.updateMany({ where: { parentTaskId: call.id }, data: { parentTaskId: null } });
    }
    return undefined;
  },
});
```

- `adminSubscribers({ id })` counts the sockets subscribed to a row per
  access level (`{ id, count, levels, complete }`; behind a Redis adapter
  the counts are this server's and `complete` is `false`), and
  `adminReemit({ id })` touches the row so the flush sends it again to every
  subscriber.
- `qd.<service>.admin` holds the kit's members (there is no top-level
  `qd.admin`, since `admin` is reserved per service). `useAdminServices(qd)`
  lists the client's services whose `adminMeta` answers the user, with their
  display names, sharing the cache of `qd.<service>.admin.adminMeta.useQuery()`.
  It asks only the services the user's grants (from the server's hello)
  allow: `Admin` by default, what the kit's methods require;
  `useAdminServices(qd, { requires: "Moderate" })` for an `adminMeta` given
  another form, `requires: null` for every service. A service that refused
  is not asked again until the user's grant on it changes, reconnects
  included, or another user signs in. When an `adminMeta` fails otherwise,
  with `TIMEOUT` for example, the result's `error` says why, and `refresh()`
  asks again.
- The kit's rows are not live: `adminList` and `adminGet` are queries that
  watch nothing, so after its own write a screen reads the page again and
  puts the row the write returned in `adminGet`'s cache with `setData` (the
  `onSuccess` above), and sees other admins' writes when it next reads.
  Their `useQuery`, and `adminSubscribers`', defaults to `staleTime: 0`, so a
  screen reads them again whenever it mounts (pass `staleTime` to keep a
  result longer; `adminMeta` keeps the provider's five minutes).
- A screen that serves every service from its metadata (the route names the
  service) takes `adminOf(qd, key)`: the same members, keyed by what the kit
  made them for and typed by field name (`AdminScreen`: rows are
  `AdminRow`, `adminList` takes `{ page, pageSize, filter, sort: { field, direction } }`
  with names read from `adminMeta`), so no cast is needed over a union of
  keys; a method the contract does not expose is absent. Its query members
  have `setData` too: `admin.adminGet?.setData({ id: row.id }, row)` shows
  the row `adminUpdate` or `adminCreate` returned, with no read.

### Presence, streams and channels

Who is online, feeds that start with recent history and then append (logs,
metrics), fast one-way input (cursors, typing) and typed room events
(design: section 12.5). All four are declared in the contract; they share
`qd.<service>.<name>` with the methods and collections:

<!-- example: packages/shared/src/kits/realtime.ts -->

```ts
import { defineContract, mutation } from "@fitzzero/quickdraw-core";
import { z } from "zod";
import { taskSchema } from "../schemas";

const cursorSchema = z.object({ projectId: z.string(), taskId: z.string(), x: z.number() });
const logLineSchema = z.object({ line: z.string() });

export const task = defineContract("taskService", {
  describe: "Tasks on a project's board.",
  entity: taskSchema,
  methods: {
    enterBoard: mutation({
      input: z.object({ projectId: z.string() }),
      output: z.boolean(),
      describe: "Joins the caller's socket to a project's board room.",
    }),
  },
  streams: {
    // one feed per task; a subscriber needs Read on the task, and first gets the latest 50 lines
    logs: {
      item: logLineSchema,
      scope: "taskId",
      seed: 50,
      access: { entry: "Read" },
      describe: "A task's log lines, as its job writes them.",
    },
    // one feed for everyone
    load: {
      item: z.number(),
      volatile: true,
      access: "authenticated",
      describe: "The server's load, sampled every second.",
    },
  },
  channels: {
    // 20 a second per socket; only from a socket in the board's room, which enterBoard joined
    cursor: {
      describe: "Where a user's cursor is on a task card.",
      payload: cursorSchema,
      ratePerSecond: 20,
      requires: { room: (cursor) => `board:${cursor.projectId}` },
    },
  },
  events: {
    cursorMoved: { payload: cursorSchema, describe: "Another user's cursor moved." },
    // a user's last socket left a board: `onRoomLeave` sends it
    leftBoard: {
      payload: z.object({ projectId: z.string(), userId: z.string() }),
      describe: "A user left a project's board.",
    },
  },
});
```

<!-- example: apps/api/src/services/kits/realtime.ts#service -->

```ts
import { inherit } from "@fitzzero/quickdraw-core/server";

export const taskService = qd.defineService(task, {
  model: "task",
  access: inherit({ from: projectContract, via: "projectId" }),
  methods: {
    enterBoard: {
      access: { scope: "Read", of: projectContract, id: "projectId" },
      handler: ({ input, ctx }) => ctx.rooms.join(`board:${input.projectId}`),
    },
  },
  channels: {
    // relay each cursor to the board's room, the one its requires matched (ctx.room)
    cursor: (payload, ctx) => {
      ctx.rooms.emit(ctx.room, task, "cursorMoved", payload);
    },
  },
  // once per socket that leaves app rooms, in every server this service runs in, in a unit of its own
  onRoomLeave: ({ principal, rooms }) => {
    for (const { room, last } of rooms) {
      // last: no socket of the user is in the room any more (a second tab keeps it false)
      if (principal !== null && last && room.startsWith("board:")) {
        const projectId = room.slice("board:".length);
        qd.rooms.emit(room, task, "leftBoard", { projectId, userId: principal.userId });
      }
    }
  },
});

// in handlers, jobs and timers
export function logLine(taskId: string, line: string): void {
  qd.stream(task, "logs").push(taskId, { line });
}

// a job skips the work nobody watches: the feed's subscribers on every node
export async function tailLogs(taskId: string, read: () => Promise<string[]>): Promise<void> {
  if ((await qd.stream(task, "logs").subscribers(taskId)) > 0) {
    const lines = await read();
    qd.stream(task, "logs").pushMany(
      taskId,
      lines.map((line) => ({ line })),
    );
  }
}

export async function isOnline(userId: string): Promise<boolean> {
  // also ctx.presence and server.presence
  return await qd.presence.isOnline(userId);
}
```

<!-- example: apps/web/src/components/kits/TaskRoom.tsx#component -->

```tsx
export function TaskRoom({
  projectId,
  taskId,
}: {
  readonly projectId: string;
  readonly taskId: string;
}) {
  // the socket is in the board's room on every connection: a reconnect is a new socket in no room
  const board = useJoin(qd.task.enterBoard, { projectId });
  const { items } = qd.task.logs.useStream(taskId, { max: 200 });
  const { send, isReady } = qd.task.cursor.useChannel();
  const [lastX, setLastX] = useState(0);
  qd.task.cursorMoved.useEvent((cursor) => setLastX(cursor.x));
  // user ids, once enterBoard joined the room
  const here = usePresence(`board:${projectId}`);
  const move = (x: number) => isReady && board.isJoined && send({ projectId, taskId, x });
  return (
    <div onMouseMove={(event) => move(event.clientX)}>
      <p>{`${String(here.length)} here; a cursor at ${String(lastX)}`}</p>
      <pre>{items.map((item) => item.line).join("\n")}</pre>
    </div>
  );
}
```

- Streams: `push` checks each item against the stream's schema (a mismatch
  throws `INTERNAL` and nothing is sent; what is kept and sent is the
  validated item, so keys the schema does not name are stripped), keeps the
  latest `seed` items per scope in memory on that process (at most 1,000 per
  scope and 10,000 scopes per stream; a restart empties them, and durable
  history is the app's: store the rows and expose a collection), and sends
  `qd:stream [service, stream, scope, item]` (`scope` null for a global
  stream; positional, so a fast stream's frames carry no key names) to the
  feed's subscribers. A `volatile` stream drops an item for a socket only
  while its connection is backed up (64 relay messages and volatile frames
  sent to it waiting for its transport), never because another frame went
  to it just before. On a free connection the first item of a burst goes at
  once and 64 more wait for it; the rest are dropped until the connection
  sends what waits, so push a snapshot instead of a bigger burst. Behind a
  cluster adapter its items go to every node, as a seeded stream's do, and
  each node checks its own sockets (docs/deploying.md). `pushMany(scope, items)`
  (`pushMany(items)` for a global stream) pushes several items to one feed
  at once: every item is checked before any is kept or sent, and each goes
  out as its own frame, in order; use it rather than `push` in a loop
  (`no-emit-in-loop`). `qd:stream:sub` is authorized with the
  stream's `access` through the access engine, the scope being the row an
  `entry` or `scope` form checks; `access: { room }` opens it to the
  sockets in an app room instead, signed in or not, and a socket that
  leaves the room, or is taken out, leaves the feed; a stream without
  `access` is closed. A global stream names the room, or `{ prefix }` for
  any room whose name starts with it; a scoped stream computes it from the
  scope, ``(worldId) => `world:${worldId}` ``, because a name or a prefix
  would let a socket in that room read every scope (`defineContract`
  refuses both on a scoped stream, by type and when it runs). The answer is the seed; `useStream` then appends, keeps the
  latest `max` (default 500), and subscribes again after a reconnect, when
  the seed replaces what it held. A subscribe an access change overlapped
  is authorized again before it joins the feed, with the socket's
  principal as it is then, and answered `FORBIDDEN` when it lost access;
  nothing pushed meanwhile reaches it as a frame, and its seed is read as
  it joins. A subscribe an unsubscribe overtook answers `seed: []`. A
  socket holds at most 500 feeds. A
  subscriber whose access is lowered is authorized again; one refused
  leaves the feed and gets
  `qd:revoked { kind: "stream", reason: "access", s, stream, scope? }`, and
  `useStream` shows `FORBIDDEN` until the next connect.
- A job skips the work nobody watches (`tailLogs` above):
  `await qd.stream(task, "logs").subscribers(taskId)` (`subscribers()` for
  a global stream; also on `server.stream` and `dispatcher.stream`) is how
  many sockets subscribe to the feed, on every node, anonymous ones
  included: the sockets a push reaches. Behind a cluster adapter the other
  nodes answer one request with a count each, never their sockets; a node
  that does not answer in time counts as 0 while the others' answers count
  (warned at most once every 10 minutes), and so does a node of an earlier
  version. "In time" is the adapter's own `requestsTimeout`, which
  `setupRedisAdapter` sets to `cluster.timeoutMs`, or `cluster.timeoutMs`
  for an adapter without one (docs/deploying.md). `qd.rooms` refuses the
  stream rooms' reserved `qd:` names, and Socket.IO's own rooms hold one
  node's sockets: count with `subscribers`.
  A host-served stream's handle refuses it, as it refuses `push`: only the
  host's client knows who subscribes.
- A service's `streams: { <name>: { seed, kinds, validate } }` (type
  `StreamImplementation`) computes a stream's seed per subscriber, `seed: (scope, ctx) => items` (the current state,
  where the items that follow are deltas; on whichever node the subscriber
  is on, under its principal, in the tick it joins the feed; a contract
  `seed: n` and a seed function cannot both be declared), and
  `validate: "development"` checks pushed items only while the dispatcher
  checks outputs (`outputValidation`, off in production), for a hot stream:
  unchecked, an item goes out as pushed, extra keys included.
- Channels: each message is `qd:ch [service, channel, payload]`, never
  answered. The client drops one rather than queue it while its connection
  is backed up (64 packets, or more than 32 KiB, waiting to be sent), never
  because another went out just before: of a burst, 64 go out, and the rest
  are dropped until the connection has sent them (on a WebSocket, by the
  next tick). Per socket and channel a token bucket
  (`ratePerSecond`, default 30; `burst`, default twice that) drops what is
  over the rate, and a socket whose drops within 10 s pass 100 times the
  rate is disconnected. A message from an anonymous socket, one that fails
  its schema, one without the service grant `{ access: { service }, handler }`
  names, or one whose `requires` the socket does not hold (`{ entity }`: a
  `qd:sub` of that row; `{ collection, scope }`: a `qd:col:sub` of that
  scope; `{ room }`: the app room, a name like `"world"` or a function of
  the payload, which a call over that same socket joined) is dropped.
  Nothing is logged per message; a handler's error is. The socket rate
  limiter does not count channels. `{ room: { prefix: "world:" } }` takes
  a socket in any app room whose name starts with the prefix (a game of many
  worlds), and every room form gives the handler the room it matched as
  `ctx.room` (typed `ChannelRoomOf<C, Name>`: `string` for a channel that
  requires a room, else `undefined`), so the payload need not repeat it. Every requirement is the
  sending socket's own: a room another socket of the user joined does not
  count, a reconnected socket must join again, and behind a cluster the
  check runs on the node the socket is connected to, with no round trip.
  A channel without `requires` takes a message from every signed-in socket,
  about any row or room its payload names: a handler that relays it to a
  room (``ctx.rooms.emit(`project:${payload.projectId}`, ...)``) lets any
  user reach that room. The server warns `channel-without-requires` for
  each such channel when it starts (a strict test app does not start). Give
  the channel a `requires` and relay to `ctx.room`, the room it matched; or,
  when any signed-in user may send it, say so on the service, `channels: {
ping: { access: "authenticated", handler } }`, which delivers as before
  and silences the warning.
- Presence: `isOnline` and `lastSeen` (now while online, else when the
  user's last socket on this process disconnected) come from this process's
  sockets, whatever rooms they are in; `count` and `users` (each user once,
  anonymous sockets left out; app rooms only) come from this process's
  records of the rooms `ctx.rooms.join` joined (a socket a raw
  `socket.join` put in a room is not counted). Behind a Redis adapter each
  also asks the other nodes, which answer from the same records with user
  ids alone (or whether they hold a socket of the user); concurrent reads
  of one room or user share one request.
  `ctx.rooms.join(room)` and `leave` put the calling socket in an app room
  (calls without a socket get `false`; names starting with `qd:` or `user:`
  are refused with `VALIDATION`, and so are names with the shape of a
  Socket.IO socket id, 20 letters, digits, `_` or `-`, because every socket
  is alone in the room of its id: give such an id a prefix, `doc:${id}`; at
  most 100 per socket; a method that shares its runs, `share`, may not join
  or leave with its caller's socket: `INTERNAL`), and the room's sockets get
  `qd:presence` frames: the list on joining, then who joins and who leaves.
  `usePresence(room)` shows them. `rooms.size`, `rooms.leave` and presence
  refuse the same names.
- Events: `ctx.rooms.emit(room, contract, event, payload)` and
  `emitToUser(userId, ...)` check the payload first (`INTERNAL`, nothing
  sent, when it fails), then send the validated payload as
  `qd:event [service, event, payload]`; `useEvent` hears them. `emit`
  refuses the framework's rooms (`qd:`, `user:`) with `VALIDATION`: a
  user's sockets are reached with `emitToUser`.
- Rooms belong to a socket: a reconnect (a lost network, `qd:rotate`, new
  credentials) is a new socket in no room, which hears none of its events
  and whose channel messages requiring it are dropped. `useJoin(member,
input, { enabled?, onJoined? })` (from `./client`) runs the joining call
  (`enterBoard` above) on every `qd:hello` and when its input changes by
  value, never on a re-render, and shows `status` (`idle` with no socket to
  join with, `joining`, `joined`, `error`), `isJoined`, `data` (what the
  last join returned, to the user it ran as and for the input it ran with
  only: hidden while new credentials await their hello, never the next
  user's, and never another input's, so a new input shows `joining` with
  no `data` from its first render until its own answer) and `error`;
  a refusal stands until the next hello or `retry()` (which runs the call
  again at once on the current socket, and does nothing while there is
  none or `enabled` is false), `RATE_LIMITED` is tried again after its
  backoff, and it never leaves the room itself. `onJoined` runs before the
  handlers of the events that arrived after the join's answer, so a list
  that `onJoined` sets and each event replaces stays at the newest. A list
  that an effect copies from `data` has no such order.
  Without React, `holdJoin` does the same, `channelOf` sends, `onEvent`
  hears events and `holdPresence` shows who is there, in a React page too
  (`useQuickdraw().live`;
  [Server components and other runtimes](#server-components-and-other-runtimes)).

Code that is not a handler (a game loop, a timer, a job) reaches rooms
through `qd.rooms` (also `server.rooms`); the service's `onRoomLeave` (above)
hears sockets leave:

<!-- example: apps/api/src/services/kits/rooms.ts#rooms -->

```ts
const boardRoom = (projectId: string): string => `board:${projectId}`;

// a timer or a game loop's tick, outside any handler: every socket in the room, on every node
export function showCursor(projectId: string, taskId: string, x: number): void {
  qd.rooms.emit(boardRoom(projectId), task, "cursorMoved", { projectId, taskId, x });
}

// a member removed from the project (the sharing kit's onChange calls it): their sockets leave
// its board on every node, so they hear nothing more of it and its cursor channel drops their
// messages (also ctx.rooms.leave)
export async function removeFromBoard(projectId: string, userId: string): Promise<void> {
  await qd.rooms.leave(boardRoom(projectId), { userId });
}

// a tick loop's "is anyone watching?", at its tick rate: this node's sockets in the room,
// anonymous ones too, with no promise (presence.count asks every node for users)
export function hasAudience(projectId: string): boolean {
  return qd.rooms.size(boardRoom(projectId)) > 0;
}
```

- `qd.rooms.emit` and `emitToUser` are `ctx.rooms`' own, from anywhere,
  reaching every node behind a cluster adapter.
- `rooms.size(room)` (on `qd.rooms`, `server.rooms` and `ctx.rooms`) counts
  the sockets in an app room on this node, anonymous ones included, at once:
  a game loop can ask it every tick. It is local by design; `presence.count`
  counts users on every node. A handler's `ctx.socketId` names the socket
  its call arrived on (`undefined` over HTTP, MCP or in process).
- `leave(room, { userId })` (on `qd.rooms`, and on `ctx.rooms` beside the
  calling socket's own `leave(room)`) takes every socket of the user out of
  an app room, on every node: they hear nothing more of it, a channel that
  `requires` the room drops their messages, each gets
  `qd:presence { room, users: [] }`, and the room hears `left`. Behind a
  cluster it is broadcast and answered, so await it before sending what the
  user must not receive. Joining again is the app's to refuse.
- A service's `onRoomLeave` runs once per socket that leaves app rooms, in
  every server the service runs in (`createTestApp` and a benchmark's
  server included, with nothing to wire), beside every other service's and
  `createServer({ onRoomLeave })`, the app's own; each runs in a unit of
  work of its own, and one that throws stops none of the others. It hears
  every app room a socket leaves, so check the room's name. It runs on
  the node that held the socket: its own `leave` (`reason: "leave"`), a
  removal (`"removed"`), or a disconnect, which leaves every app room it was
  in (`"disconnect"`; `qd:rotate` reconnects with a new socket). Each room
  (a `RoomLeft`) comes with `last`: true when no socket of that user is in
  the room any more, on any node, which is what a game's `playerLeft` waits
  for. It runs
  in a unit of work of its own (never the unit of the handler that left), a
  throw is logged, and `close()` waits for it. Behind a cluster `last` is
  decided by asking every node once the socket left, so two sockets of one
  user leaving two nodes at the same moment may both see the other (a
  removal never misses: each node reports its own last socket).

### Peer links

Two players of one app room can link their clients: WebRTC data channels
between them, or the server's relay when those cannot form (a browser
behind a symmetric NAT, Node, a headless game client), with the same
messages either way (design: section 12.5). A server opts in with
`createServer({ peers: true })`: it forwards the signals that set a link
up and relays its messages, only between two signed-in sockets of the
room, and never reads what a link carries. A link has two channels: `rel`,
ordered and reliable (state, chat), and `fast`, unordered and never resent
(input, positions). The app tells players each other's socket ids, here
with an event:

<!-- example: apps/api/src/services/kits/peers.ts#service -->

```ts
// on a server created with peers: true, which forwards the links' signals and relays their messages
export const matchService = qd.defineService(match, {
  methods: {
    enterMatch: {
      // any signed-in user here: a real game checks the caller's seat in the match first
      access: "authenticated",
      handler: ({ input, ctx }) => {
        const room = `match:${input.matchId}`;
        const joined = ctx.rooms.join(room);
        if (joined && ctx.socketId !== undefined) {
          // the socket's own id, which a peer links to
          ctx.rooms.emit(room, match, "playerJoined", {
            matchId: input.matchId,
            userId: ctx.principal.userId,
            socketId: ctx.socketId,
          });
        }
        return joined;
      },
    },
  },
});
```

A page checks what a peer sends with a plain function that stands beside the
contract. A schema of the contracts' folder is in no page once the build has
`forPages` with `contracts` ([Contracts in a page](https://github.com/fitzzero/quickdraw/blob/main/docs/clients.md#contracts-in-a-page)):

<!-- example: packages/shared/src/kits/peers.ts#move -->

```ts
// what players send each other over their links: the server never sees it
export interface Move {
  readonly x: number;
  readonly y: number;
}

// a page checks it, and has no schemas of the contracts: so this is a plain function
export function isMove(value: unknown): value is Move {
  const { x, y } = (value ?? {}) as Partial<Record<keyof Move, unknown>>;
  // not only typeof: JSON's 1e999 arrives as Infinity
  return Number.isFinite(x) && Number.isFinite(y);
}
```

<!-- example: apps/web/src/components/kits/MatchLinks.tsx#hook -->

```tsx
function track(links: Map<string, PeerLink>, link: PeerLink, onMove: { current: OnMove }): void {
  links.set(link.peer, link);
  link.on("message", (data) => {
    // a peer's message is its word, never checked by the server: check it as any input
    // userId: the peer's user, as the server named it (known once the link is open)
    if (isMove(data) && link.userId !== undefined) {
      onMove.current(link.userId, data);
    }
  });
  link.on("close", () => links.delete(link.peer));
}

// each player of a match linked to every other: send a move to all of them, hear theirs
export function useMatchLinks(matchId: string, onMove: OnMove): (move: Move) => void {
  const { connection } = useQuickdraw();
  const room = `match:${matchId}`;
  const [links] = useState(() => new Map<string, PeerLink>());
  const heard = useRef(onMove);
  useEffect(() => {
    heard.current = onMove;
  });
  // on every connection: a link lives as long as its socket, and a reconnect is a new socket
  useJoin(qd.match.enterMatch, { matchId });
  // a player who joins later: this side offers (when both offer, the link settles who answers)
  qd.match.playerJoined.useEvent((player) => {
    const self = connection.socket.id;
    if (player.matchId === matchId && player.socketId !== self && !links.has(player.socketId)) {
      track(links, createPeerLink(connection, { room, to: player.socketId, offerer: true }), heard);
    }
  });
  // the players here before: they offer, this side answers
  useEffect(
    () =>
      onPeerRequest(connection, (request) => {
        if (request.room === room) {
          track(links, request.accept(), heard);
        }
      }),
    [connection, room, links],
  );
  useEffect(
    () => () => {
      for (const link of links.values()) {
        link.close();
      }
    },
    [connection, room, links],
  );
  // direct when WebRTC connects, the server's relay when it cannot; fast: unordered, never resent
  return (move) => {
    for (const link of links.values()) {
      link.send("fast", move);
    }
  };
}
```

- `createPeerLink(connection, { room, to, offerer })` (from `./client`, or
  `./client/core` without React) opens a link to socket `to` in app room `room`. One side
  offers; when both do (each heard of the other at once), the side whose
  socket id sorts after the other's answers instead.
  `onPeerRequest(connection, listener)` hears a socket of the room that
  signals this one with no link yet (`{ room, from, userId }`):
  `request.accept(options?)` answers with a link, `request.reject()`
  refuses it, and a request nobody answers is dropped after 15 s.
- A link has `state` (`connecting`, `open`, `closed`), `path` (`direct` or
  `relay`), `peer` and `userId` (the peer's socket and user, as the server
  named them), `on("open" | "message" | "state" | "close", listener)` and
  `close()`, which tells the peer. `send(label, data)` takes any JSON value
  of at most 64 KiB as UTF-8 JSON (a `RangeError` above) and returns false
  when it dropped it: the link is not open, `fast` is backed up, or the
  relay's rate is spent (`stats` counts what was sent, received and
  dropped). `closeReason` says why it closed: `closed` (this side), `bye`
  (the peer closed it, or left the room, was taken out of it or
  disconnected: the server says so at once), `left` (this socket left the
  room), `disconnected` (a link lives as long as its socket: open it again
  after a reconnect), `timeout` (nothing opened within 15 s), `lost`
  (nothing heard for 8 s, or a `relay: "never"` link's direct path
  dropped), `failed`, `refused` (the server refused a
  signal) or `unsupported` (a server without `peers`).
- The direct path comes first, over the platform's `RTCPeerConnection`
  (`peerConnection` takes another, such as react-native-webrtc's;
  `iceServers` defaults to Google's and Cloudflare's public STUN servers,
  with no TURN). The relay takes over when ICE fails, when the direct path
  does not open within 5 s or drops after it opened (`rel` messages in
  flight on it may be lost: the link emits `state`, so the app can
  resync; when a data channel closes, the link first waits 2 s for the
  peer's bye, since a peer that closes its link closes its channels too),
  and at once on a side without WebRTC or with
  `relay: "always"`; `relay: "never"` closes the link instead. A link never
  moves back from the relay.
- `link.clock` reads the peer's clock from pings on `fast` (six quick ones
  as the link opens, then one every 500 ms): `now()` (the peer's clock, in
  its milliseconds), `offset`, `rtt`, `jitter` and `synced`.
- The server's limits: a socket signals at most 64 peers at once
  (`CONFLICT`) and 20 signals a second (a burst of 40; `RATE_LIMITED`).
  It relays only between two sockets that signalled each other, at most
  120 messages a second to each peer (a burst of 240) and 1 MiB a second
  in all (a burst of 2 MiB), and drops the rest silently; the client keeps
  under these itself, from the hello's `limits.peers`. A socket that keeps
  flooding either is disconnected, as for channels. A socket that leaves a
  room, is taken out of it or disconnects ends its links there: the server
  tells each peer it signalled, and each that signalled it. Behind a
  cluster adapter the node that holds a socket checks it, and the relay
  crosses nodes.
- What a peer sends is the peer's word: the server checks who may link,
  never what a link carries. Check a link's messages as any input, and
  check on the server whatever a client reports there.
- Tests: `createLoopbackPeerLink({ ms, jitter, loss })` (from `./testing`)
  links two ends in one process, with a delay and jitter per message and
  loss on `fast` alone; its ends take `setLag` too.

A browser test, a bench or a host plays a link over a bad network on its
real path, direct or relay, with `setLag`:

<!-- example: apps/web/src/components/kits/MatchLinks.tsx#lag -->

```tsx
// a browser test or a bench plays the match over a bad network, on the links' real paths: each
// holds every message 150 ms plus up to 40 ms more, each way, and loses 5% of fast ones
export function playOverBadNetwork(links: readonly PeerLink[]): () => void {
  for (const link of links) {
    link.setLag({ ms: 150, jitter: 40, loss: 0.05 });
  }
  // rel messages are never lost and keep their order; clock.rtt now reads about 300 ms more
  return () => {
    for (const link of links) {
      // what the lag holds goes on the next task, in order
      link.setLag(null);
    }
  };
}
```

- `link.setLag({ ms, jitter, loss })` holds every message of the link,
  both ways, `ms` plus up to `jitter` milliseconds, and loses a `fast` one
  with probability `loss`, from 0 to 1: `stats.simulatedLoss` counts the
  app's, and `dropped` still counts only what the link dropped. `rel`
  messages are never lost and keep their order; a held one its path
  refuses as it comes due (the relay's rate spent) goes again a little
  later, and `send` on `rel` returns false meanwhile. `send` returns true
  for a message it holds, and `stats.sent` counts it once a path took it.
  The clock's pings and host mode's messages wait too, so `link.clock.rtt`
  reads the lagged round trip. A new lag leaves what is held on its time;
  `setLag(null)` (or all zeros) ends it, and what is held goes on the next
  task, in order. `link.lag` reads it, and `random` takes a seeded
  generator, so a run repeats. The server never sees the lag.

### Host mode

One player's client can run a room's authoritative simulation as the
room's host (design: section 12.5). A contract declares the channels and
streams the host serves (`serve: "host"`): a player's messages and feeds
of them go to the room's host over the player's link, and never reach the
server. The server only says who hosts: a method makes the calling socket
the room's host (`ctx.rooms.setHost(room)`), and each socket of the room
hears it (`qd:host`). Host mode runs over peer links, so the server needs
`peers: true` (`createServer` throws without it):

<!-- example: packages/shared/src/kits/host.ts#contract -->

```ts
export const arena = defineContract("arenaService", {
  describe: "Arenas whose simulation one player's client runs, as the arena's host.",
  methods: {
    enterArena: mutation({
      input: z.object({ arenaId: z.string() }),
      output: z.boolean(),
      describe: "Joins the caller's socket to an arena's room.",
    }),
    hostArena: mutation({
      input: z.object({ arenaId: z.string() }),
      output: z.boolean(),
      describe: "Makes the caller's socket the arena's host, while it has none.",
    }),
  },
  channels: {
    // a player's input: to the arena's host over the player's link, never to the server
    steer: {
      payload: z.object({
        arenaId: z.string(),
        dx: z.number().min(-1).max(1),
        dy: z.number().min(-1).max(1),
      }),
      ratePerSecond: 30,
      requires: { room: (steer) => arenaRoom(steer.arenaId) },
      serve: "host",
    },
  },
  streams: {
    // the host's world, to each player of the arena: the latest snapshot seeds a newcomer
    world: {
      item: snapshotSchema,
      scope: "arenaId",
      seed: 1,
      volatile: true,
      access: { room: arenaRoom },
      serve: "host",
    },
  },
});
```

<!-- example: apps/api/src/services/kits/host.ts#service -->

```ts
// on a server created with peers: true, as host mode runs over peer links
export const arenaService = qd.defineService(arena, {
  methods: {
    enterArena: {
      access: "authenticated",
      handler: ({ input, ctx }) => ctx.rooms.join(arenaRoom(input.arenaId)),
    },
    hostArena: {
      // the app picks the host, never the server: here the first player who asks
      access: "authenticated",
      handler: ({ input, ctx }) => {
        const room = arenaRoom(input.arenaId);
        return ctx.rooms.hostOf(room) === null && ctx.rooms.setHost(room);
      },
    },
  },
  // no handler for steer and no options for world: the arena's host serves both
});
```

A player reads and sends as with a server's stream and channel:

<!-- example: apps/web/src/components/kits/ArenaHost.tsx#player -->

```tsx
// a player reads the world and sends input as with any stream and channel: both reach the host
export function useArena(arenaId: string) {
  useJoin(qd.arena.enterArena, { arenaId });
  const { items } = qd.arena.world.useStream(arenaId);
  const { send } = qd.arena.steer.useChannel();
  return {
    world: items.at(-1),
    // on the link's fast: never resent, so send input every frame, not once
    steer: (dx: number, dy: number) => send({ arenaId, dx, dy }),
  };
}
```

The host's client serves the contract's host-served members with
`defineHost`, while the server names its socket the room's host:

<!-- example: apps/web/src/components/kits/ArenaHost.tsx#host -->

```tsx
// the arenas this client simulates as their host: each player's position, by user
const arenas = new Map<string, { tick: number; players: Map<string, { x: number; y: number }> }>();

// a peer's input arrives checked against the contract (schema, room, rate), but it is still
// that player's word: the simulation applies it as it would any input
const arenaHost = defineHost(arena, {
  channels: {
    steer: (steer, { peer }) => {
      const players = arenas.get(steer.arenaId)?.players;
      const at = players?.get(peer.userId) ?? { x: 0, y: 0 };
      players?.set(peer.userId, { x: at.x + steer.dx, y: at.y + steer.dy });
    },
  },
});

// serves the arena while the server names this socket its host (qd:host), and stops when not
export function useArenaHost(arenaId: string): void {
  const { connection } = useQuickdraw();
  useEffect(() => {
    const room = arenaRoom(arenaId);
    let host: Host<typeof arena> | undefined;
    const settle = (): void => {
      const hosting = hostOf(connection, room) === connection.socket.id;
      if (hosting && host === undefined) {
        arenas.set(arenaId, { tick: 0, players: new Map() });
        host = arenaHost.serve(connection, { room });
      } else if (!hosting && host !== undefined) {
        host.close();
        host = undefined;
      }
    };
    const stop = onHostChange(connection, (changed) => {
      if (changed === room) {
        settle();
      }
    });
    settle();
    // the host's loop: twenty snapshots a second to every player of the arena
    const loop = setInterval(() => {
      const state = arenas.get(arenaId);
      if (host !== undefined && state !== undefined) {
        state.tick += 1;
        host.stream("world").push(arenaId, {
          tick: state.tick,
          players: Object.fromEntries(state.players),
        });
      }
    }, 50);
    return () => {
      stop();
      clearInterval(loop);
      host?.close();
    };
  }, [connection, arenaId]);
}
```

- A host-served channel declares `requires: { room }`, the room whose
  host takes its messages (a name, a function of the payload, or
  `{ prefix }`); a host-served stream declares a scope and
  `access: { room: (scope) => room }`, and its `seed: n` is how many items
  the host keeps per scope for a newcomer. The service gives a host-served
  channel no handler and a host-served stream no options (`defineService`
  refuses them). The server drops a `qd:ch` to one (with a development
  warning), refuses a `qd:stream:sub` to one (`VALIDATION`), and
  `qd.stream(...).push` throws for one.
- `ctx.rooms.setHost(room)` makes the calling socket the room's host and
  returns true (false for a call without a socket); the socket must be in
  the room (`FORBIDDEN`). A new `setHost` replaces the host. `hostOf(room)`
  (on `ctx.rooms`, `qd.rooms` and `server.rooms`) returns the host's
  socket id or `null`, and `clearHost(room)` clears it.
- When the host leaves the room, is taken out of it or disconnects, the
  room has no host: its sockets hear `qd:host` with `null`, and
  `onHostLeave({ room, socketId, principal, reason })` (the service's and
  `createServer`'s) runs once. The server never picks the next host; the
  app does, as `hostArena` above lets the next player who asks. Behind a
  cluster adapter each node knows each room's host. A node that dies
  without closing its sockets leaves the hosts it held recorded on the
  other nodes until each room's host is set or cleared again, and no
  `onHostLeave` runs for them. So an app that picks a host only while
  `hostOf(room)` is `null`, as `hostArena` does, also needs a way for a
  player to take over a host that stops answering: a method that calls
  `ctx.rooms.setHost(room)` or `clearHost(room)` after a timeout of the
  app's own.
- `defineHost(contract, { channels, streams })` (from `./client`, or
  `./client/core` without React) takes one handler per host-served channel, whose `ctx` is
  `{ peer: { socketId, userId, link }, room }` (the user as the server
  named it, and the host's end of the player's link), and
  `streams.<name>.seed(scope)` to compute a newcomer's seed
  (default: the latest items pushed, as many as the contract's `seed`).
  `serve(connection, { room })` answers the links of the room's players and
  returns a `Host` with `stream(name).push(scope, item)` (checked against
  the stream's schema), `peers` and `close()`. The host checks each message
  as the server checks a channel's: its schema, its room, and a bucket per
  player and channel; it ends the link of a player who floods. A player
  subscribes at most 500 times at once and then 50 times a second
  (`RATE_LIMITED`). A seed goes whole or not at all: one with an item too
  large for a message of its own is refused (`INTERNAL`), and what the
  relay drops on `rel` is sent again, in order. The host's own
  `useChannel` and `useStream` for its room reach it over an in-process
  link, so the host's own client is one of its `peers` too. A feed held
  before `serve` gets its seed once the page serves it. One
  connection serves several contracts in a room, one `serve` each, over
  the same links; serving one contract twice in a room throws.
- `hostOf(connection, room)` and `onHostChange(connection, listener)`
  (from `./client`) say who hosts a room the socket is in. A player's feed
  subscribes again each time a link to the room's host opens (a new host,
  a reconnect), and its seed replaces what it showed. A channel message is
  dropped while no link is open, and goes on the link's `fast`, never
  resent: send input every frame. After a link to the host
  closed, the next waits 1 s, doubling to 15 s while links keep closing
  unopened.
- The server never sees what a host and its players send each other. A
  host is one player's client: trust what it reports no more than any
  client's word, and check on the server whatever a service keeps of it.
  A service's `kinds` does not reach its host-served members either: the
  host knows each player's user, not its kind, so any signed-in socket of
  the room can link to it. Guard who joins the room.

Each of a host's `peers` comes with `link`, the host's end of that
player's link: `link.clock.rtt` is the player's round trip, and
`link.setLag(...)` lags that player's messages both ways. The host's own
client is one of them, over its in-process link, so a host can play over
a link as laggy as its players':

<!-- example: apps/web/src/components/kits/ArenaHost.tsx#fair -->

```tsx
// the host's own play goes through an in-process link, one of host.peers: lag it to the median
// player's one-way delay, at most 100 ms, so the host plays over a link as laggy as its players'
export function matchPlayersLag(host: Host<typeof arena>, self: string | undefined): void {
  const oneWay = host.peers
    .filter((peer) => peer.socketId !== self)
    .map((peer) => peer.link.clock.rtt / 2)
    .sort((a, b) => a - b);
  const median = oneWay[Math.floor(oneWay.length / 2)] ?? 0;
  // call it now and then, as the players' round trips change: what is held keeps its time
  host.peers.find((peer) => peer.socketId === self)?.link.setLag({ ms: Math.min(100, median) });
}
```

### Auth routes kit

Sign-in for Google, Discord, GitHub, a development mock and guests, as one
Express middleware (design: section 12.6). An app of `defineApp`'s has it already
([Who signs in](#who-signs-in)). This is what stands below it, for whoever puts a
server together by hand. The app supplies how a provider's profile becomes its
user (`onLogin`, returning the user's id) and where sessions are stored (a
`SessionStore`); `socketAuth` then authenticates the server's sockets and HTTP
calls by those sessions. `upsertOAuthUser` and `prismaSessions` are both, over
the tables of [Who signs in](#who-signs-in):

<!-- example: apps/api/src/auth/routes.ts#routes -->

```ts
import {
  createAuthRoutes,
  createGrantsLoader,
  discord,
  github,
  google,
  listDemoUsers,
  mock,
  prismaSessions,
  socketAuth,
  upsertOAuthUser,
} from "@fitzzero/quickdraw-core/server/auth";
import { createCallLimiter } from "@fitzzero/quickdraw-core/server/express";

// the web app's origins: one list for both
const allowedOrigins = [env.CLIENT_URL];
// in the table Session: nobody watches a session, so through the untracked client
const sessions = prismaSessions(prisma);

export const app: Express = express();
// behind a proxy, so the rate limits see the client's IP; with none, a client would pick its own
app.set("trust proxy", env.TRUST_PROXY);
// a web app on another origin also needs CORS with credentials on these routes
app.use(
  createAuthRoutes({
    providers: [
      // nothing without its credentials: the routes skip it
      google.optional({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }),
      // emailVerified only for an address GitHub's /user/emails lists as verified
      github.optional({ clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET }),
      discord({ clientId: env.DISCORD_CLIENT_ID, clientSecret: env.DISCORD_CLIENT_SECRET }),
      // served only while isMockOAuthEnabled()
      mock({ listUsers: () => listDemoUsers(prisma) }),
      guests(prisma),
    ],
    sessions,
    // 32 characters or more
    jwtSecret: env.JWT_SECRET,
    // the user's id, or null to refuse; in a unit of work, so the pages hear what it writes
    onLogin: (profile, provider) => qd.run(() => upsertOAuthUser(db, profile, provider)),
    allowedOrigins,
    // redirect URIs: {publicUrl}/auth/{provider}/callback
    publicUrl: env.API_URL,
    successPath: "/auth/callback",
    errorPath: "/auth/login",
    // a revoked session's open sockets: logout ends its own, logout-all every one of the user
    onRevoke: (userId, sessionId) =>
      server.access.disconnectUser(userId, sessionId === null ? {} : { sessionId }),
  }),
);

export const server = qd.createServer({
  app,
  services,
  db,
  auth: {
    authenticate: socketAuth({
      sessions,
      jwtSecret: env.JWT_SECRET,
      allowedOrigins,
      loadPrincipal: (userId): AppPrincipal => ({ userId, kind: "user" }),
    }),
    loadServiceAccess: createGrantsLoader({
      prisma,
      serviceNames: () => services.map(({ name }) => name),
    }),
    // a tracked write to it changes at once what that user's open pages may do
    serviceAccessSource: { model: "user", column: "serviceAccess" },
  },
  // the HTTP transport has no limit of its own
  http: { rateLimit: createCallLimiter() },
});
```

The routes, under `basePath` (default `/auth`). Each POST needs
`Content-Type: application/json`, which a cross-site form cannot send; a
failure answers `{ error: <code>, message }` with the code's HTTP status, and
nothing is cached:

| Route                                  | Answer                                                                                                                                                      |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /{provider}/start?returnTo=<url>` | 302 to the provider                                                                                                                                         |
| `GET /{provider}/callback`             | 302 to the page of `returnTo`, or to `{origin}{successPath}`, with the session cookie; a failure to `{origin}{errorPath}?error=state`, `denied` or `failed` |
| `POST /guest`                          | `createUser(body)`, then `{ userId, name? }` with the session cookie (and `token` with `guest({ token: true })`)                                            |
| `GET /providers`                       | `{ providers: [{ id, name, kind }] }`: the sign-ins served now (`routes.providers()` on the server)                                                         |
| `GET /me`                              | `{ userId }`, or 401; 403 for a cookie from a page `allowedOrigins` does not list                                                                           |
| `POST /logout`                         | 204: revokes the session, clears the cookie                                                                                                                 |
| `POST /logout-all`                     | 204: revokes every session of the user; 401 without a live session                                                                                          |
| `/mock/provider/*`                     | the mock provider's own endpoints, while `isMockOAuthEnabled()`                                                                                             |

- The OAuth state is 256 random bits, sent to the provider and kept in a
  10-minute HttpOnly, SameSite=Lax cookie (`__Host-qd_oauth` on `/` over a
  secure request or whenever `publicUrl` is https, else `qd_oauth` on
  `basePath`). The `__Host-` name is what keeps another site under the
  same parent domain from planting a state of its own (a state the routes
  issued to an attacker, to sign the browser in as them): only this host,
  over HTTPS, can set it. So serve the API over HTTPS with an https
  `publicUrl`: a plain `qd_oauth` keeps that risk. The cookie is also
  signed with an HMAC under a key derived from `jwtSecret`, so its state,
  return origin, provider and age cannot be forged; the MAC does not say
  which browser a state was issued to. The callback clears it whatever
  happens, and accepts only that state, for that provider, within its 10
  minutes, once (each redeemed state is remembered by the process), so a
  sign-in cannot be finished in another browser or replayed.
- `returnTo` is the page to come back to, `location.href` for example: its
  path, query and hash are kept in the signed state cookie. An origin alone
  (`location.origin`, without a `/` after it) lands on `successPath`, and so
  does a page of more than 2,048 characters, which the cookie has no room
  for. Its origin has to be one that `allowedOrigins` lists (exact origins, or
  patterns anchored with `^` and `$`; nothing is read from the environment,
  and localhost or Codespaces origins are allowed only when listed). Whatever
  could lead elsewhere is refused with 422: a path alone, another scheme than
  `http:` and `https:`, a user name in front of the host, a path that begins
  with `//` or has a `\`, a control character. All of it is checked before it
  is stored and again before the redirect. Without `returnTo` the sign-in
  lands on `successPath` of the first exact origin listed. A sign-in that
  fails lands on `errorPath`, never on the page.
- The session cookie holds a JWT naming the user and the session (`sid`).
  It is HttpOnly and SameSite=Lax, Secure in production or over HTTPS, and
  lasts `cookie.maxAgeMs` (7 days), as do the JWT and the stored session.
  `cookie.sameSite: "none"` (always Secure) serves a web app on another
  site; `COOKIE_DOMAIN` (or `cookie.domain`) shares it with subdomains. Its
  name is `cookie.name`; else `session` when it has a domain; else
  `__Host-session` on a request that came over HTTPS (`req.secure`,
  `X-Forwarded-Proto: https`, the `Origin` of an `https:` page, or for an
  OAuth callback an `https:` return origin), which a browser keeps only as
  a Secure, host-only cookie on `/`, so no other site under the same parent
  domain can plant or replace it; else, over plain HTTP, `session`.
- A cookie name a request repeats counts as no credential, for the session
  and the OAuth state alike: a sibling site can plant a second cookie of
  the same name, and the server cannot tell which is its own.
- `me` answers the same 401 whether the request had no credential, a forged
  or expired one, or one whose session was revoked. It, `logout` and
  `logout-all` read the cookie, else an `Authorization: Bearer` token. A
  cookie sent from a page `allowedOrigins` does not list is answered 403
  (`FORBIDDEN`), as on the HTTP transport, and `guest`, which sets the
  cookie, refuses such a page whatever it sends; a bearer token is not
  ambient, so any page may send it.
- `socketAuth` reads a socket's `auth.token` (a bearer token, for clients
  without cookies), else the session cookie from its handshake; an HTTP
  call's credential is the one the transport found. No credential is
  anonymous; a credential that does not stand for a live session in the
  store is refused with `UNAUTHENTICATED` (logged at debug), so a logged
  out or revoked session stops working at the next handshake or call even
  though its JWT has not expired. A socket that uses the cookie must also
  come from an allowed page: its `Origin` must be in `allowedOrigins`
  (WebSockets are not subject to CORS, and a browser sends the cookie with
  any page's handshake). A handshake without `Origin` is refused unless it
  is a browser's same-origin request (`Sec-Fetch-Site: same-origin`) or
  `allowMissingOrigin: true` is set for native clients that keep cookies.
  An HTTP call (`/qd/...`) that sends the cookie is checked the same way
  and answered `FORBIDDEN` (403) from an `Origin` outside `allowedOrigins`,
  besides needing its JSON content type. One without `Origin` is accepted:
  a browser sends `Origin` with every POST, so it comes from curl or a
  server rendering a page with the user's forwarded cookie (refused only
  when `Sec-Fetch-Site` names another site). Bearer tokens need no Origin
  on either transport. An app's own `authenticate` finds an HTTP call's
  session cookie in `request.sessionCookie`, never in `auth.token` (which
  holds only a bearer token for it), and `request.credential` says which
  one the transport chose (`"cookie"` or `"bearer"`, type
  `HttpCredentialSource`). One that accepts the cookie applies the same
  rule with `cookieOriginAllowed(request, allowedOrigins)` and checks the
  session in the store on every call (`liveSession`); a
  `QuickdrawError("FORBIDDEN")` it throws on HTTP is answered as it is. A
  hook that takes bearer tokens only (the MCP bridge's `principal`, an
  `authenticate` reading `auth.token`) uses `bearerAuth`.
- `socketAuth({ devCredentials })` signs a socket in by the user id its
  handshake names (`auth: { userId }`, no token), as the function answers
  (the principal, or `null` to refuse): for a game editor or load-test bots
  in development. It runs only when `NODE_ENV` is `development` or `test`:
  `socketAuth` throws when it is given otherwise (an unset `NODE_ENV`
  included: set `NODE_ENV=development`), refuses such a handshake once
  `NODE_ENV` says otherwise, and `createServer` warns at startup while it
  is on; pass it only behind the app's own flag.
- `google.optional(...)`, `discord.optional(...)` and `github.optional(...)`
  build nothing when neither credential is set (only one is a
  misconfiguration, refused), and `providers` skips `undefined`, `null` and
  `false` entries, so an environment without a provider's app leaves it out
  in place.
- `github({ clientId, clientSecret })` signs in with a GitHub OAuth app (or
  a GitHub App); register `{publicUrl}/auth/github/callback` as its
  callback URL. GitHub's `/user` gives only the profile's public email
  (`null` when the user keeps it private) and never says whether it is
  verified, so with the default scopes (`read:user user:email`) the
  profile's `email` comes from `/user/emails`: the primary verified address,
  else another verified one, with `emailVerified: true`; with none
  verified, the primary address, else the public one, with
  `emailVerified: false`. A failed `/user/emails` request fails the sign-in
  (`?error=failed`), as a failed `/user` does. `scopes` naming neither
  `user:email` nor `user` skip that request: the public address,
  unverified. A GitHub App ignores scopes, so give it the "Email
  addresses" (read) permission, or pass `scopes: ["read:user"]`. GitHub
  refuses a bad or used code with HTTP 200 and an `error`, which
  `exchangeOAuthCode` takes for a failed exchange (it refuses any token
  response without an `access_token`).
- Each request a sign-in makes to Google, Discord or GitHub ends after 10
  seconds at the latest, its body included: the sign-in lands with
  `?error=failed`, and the log says which provider did not answer. A sign-in
  makes two requests, with GitHub three, so a person waits on the provider
  for 20 seconds at most, 30 with GitHub. `exchangeOAuthCode` and
  `fetchGitHubEmails` keep the same limit; an app's own provider whose
  `profile` calls `fetch` itself sets its own. On Node 26, run 26.15 or
  newer: earlier ones keep sending requests over an HTTP/2 connection that
  died silently for as long as new ones keep coming, so sign-ins keep failing.
- A guest's `createUser` may return `{ userId, name }` when the name it gave
  differs from the one asked (a numbered one after a collision), and the
  route answers it; `guest({ createUser, token: true })` also answers the
  session's token, for clients that keep no cookies (a game engine, a page
  in a third-party iframe), at the cost of the token being readable by the
  page's scripts.
- `requireSession({ sessions, jwtSecret }, { loadPrincipal?, allowedOrigins?, tokenPrecedence?, logger? })`
  guards the app's own REST routes (below): the credential is read as `/me`
  reads it, the JWT verified once and the session checked in the store;
  otherwise 401 `{ error: "UNAUTHENTICATED", message }`. The session cookie
  gets the `/qd` calls' Origin rule: from an `Origin` outside
  `allowedOrigins` (by default the list of the `createAuthRoutes` writing to
  the same store object, `sessions`: a second store over the same table is
  another object) it answers 403 `{ error: "FORBIDDEN", message }`, so
  another site's form cannot post to a route as the user; a request without
  `Origin` is accepted unless `Sec-Fetch-Site` names another site, and a
  bearer token needs none. With neither list no page may use the cookie
  there: the first refusal logs an error naming both fixes (to `logger`,
  default the console), and a page in development is told them in the 403.
  `optionalSession` takes the same options and refuses nothing (below).
  4.1's `createRequireAuth` stays for token-keyed sessions.
- `tokenPrecedence` says which credential wins when a request carries both
  the session cookie and an `Authorization: Bearer` header:
  `"cookie-first"` (the default, as `/me`, `logout` and the `/qd`
  transport read them) or `"bearer-first"`, for clients that send a token
  of their own from a browser that may also hold the cookie (a CLI's
  sign-in page, a preview). Under `"bearer-first"` a header that names the
  Bearer scheme decides alone, with no Origin check: a token that is bad,
  expired, revoked or empty (the header with nothing after `Bearer`)
  answers 401, never the cookie's user; a request without that header uses
  the cookie, under its Origin rule. `requireSession`, `optionalSession` and
  `createRequireAuth` take it as an option, and `extractBearerOrCookieToken`
  as its third argument; any other value is a `TypeError`.
- Rate limits: the sign-in routes share `createAuthLimiter({ max: 60 })` (60
  requests per 15 minutes per IP), the session routes
  `createAuthStatusLimiter()` (120), and `GET /providers` has
  `createPublicApiLimiter()` (60 per minute) to itself, so the login pages
  loaded from one address cannot use up its sign-outs; pass
  `rateLimit: { signIn, session, providers }` to replace them (a shared
  store across instances, say; one left out keeps its default) or `false`.
  The defaults need the optional peer `express-rate-limit`. The HTTP transport
  (`/qd`) is not limited unless `http.rateLimit` is set;
  `createCallLimiter()` (300 calls per minute per IP) refuses in the
  transport's own `RATE_LIMITED` reply. A web server that prefetches for
  many users calls from one address: give it its own `keyGenerator` or a
  higher `max`.
- The mock provider is mounted only while `isMockOAuthEnabled()`
  (`ENABLE_MOCK_OAUTH=true` and `NODE_ENV` `development` or `test`; an
  unset `NODE_ENV` mounts nothing and logs an error saying to set
  `NODE_ENV=development`), mounting it logs a warning, and every request
  checks again. Set `mock({ internalUrl })` where the API
  cannot reach itself at `publicUrl`. Routes made with nothing that can
  sign anyone in (only a mock that is off) warn when they are made.
- The mock is this same server, so its sign-in redirects by path, to its
  picker and back to the callback. A server that answers at two addresses in
  development, localhost and a preview's, keeps the browser at the one it came
  by. Nothing that a request says about its host is in a redirect, and a real
  provider is always told `publicUrl`'s address.
- `publicUrl` is where providers send the browser back, so a deployment
  must set it to the API's public URL. A loopback `publicUrl`
  (`http://localhost:4000`, the usual fallback for an unset `API_URL`)
  warns when the routes are made if every allowed origin is a page on
  another machine, and the first request that arrives for another host
  (`X-Forwarded-Host`, else `Host`) logs an error naming it, once.
- One rule names the session cookie, written and read: the routes,
  `setSessionCookie`, `socketAuth` and the HTTP transport give a request
  the same name, and read `__Host-session` first wherever it is present:
  only this host, over a secure context, can have set it. Without a
  domain, a request over HTTPS reads only `__Host-session`, never
  `session`: another site under the same parent domain can set that cookie
  for the whole domain, and while the user holds no `__Host-session` it
  would sign them in as whoever set it. A plain HTTP request reads
  `__Host-session`, then `session` (the name the routes set there); when
  the routes or `setSessionCookie` and `clearSessionCookie` set or clear
  `session`, they also clear a stale `__Host-session` the request carries,
  which would otherwise shadow it, or outlive a sign-out. A configured name is read as it is, on
  any request, so a changed name goes in all three places:
  `createAuthRoutes({ cookie: { name } })`, `socketAuth({ cookieName })`
  and `createServer({ http: { cookieName } })`. The transports see the
  cookie's domain through `COOKIE_DOMAIN` only: share the cookie with
  subdomains by setting `COOKIE_DOMAIN`; a `cookie.domain` given only to
  the routes needs `cookieName: "session"` on the other two, and the routes
  warn at startup until the cookie is named. They also warn for
  `cookie.domain: ""` while `COOKIE_DOMAIN` is set: the transports then
  take a `session` cookie over HTTPS too, which the routes never set there
  and any site under that domain can. Behind a proxy that ends TLS,
  have it send `X-Forwarded-Proto`, which every request carries, so the
  name does not depend on which requests carry an `Origin`.
- A socket whose session expires is disconnected then (`io server
disconnect`; `socketAuth` records the expiry, and an app's own
  `authenticate` may, through `recordSocketSession(socket, sessionId,
expiresAt)`, with `expiresAt` a `Date` or epoch milliseconds: a JWT's
  `exp` is in seconds). A handshake whose recorded session expired before
  it ended (a slow `loadPrincipal`) is refused, `UNAUTHENTICATED`. Otherwise a socket keeps the principal it authenticated
  with until it reconnects, so a revoked session's open sockets are ended with
  `server.access.disconnectUser(userId, { sessionId?, reason? })`: every
  socket of the user, or those `socketAuth` recorded for one session
  (`recordSocketSession` on `./server` for an app's own `authenticate`), on
  every node behind a cluster adapter. `onRevoke(userId, sessionId | null)`
  tells the app when `logout` (the session's id) or `logout-all` (`null`)
  revoked; wire it as above. It's told, too, when the session store failed,
  and the request then fails: the sessions may be gone, and only the
  database's answer got lost. A disconnected client does not reconnect on
  its own; its next connect is authenticated afresh. It forgets the user
  and everything quickdraw cached (`isKnown` false, `status`
  `"disconnected"`), and calls waiting to be sent when a reconnect is
  refused fail with `CANCELLED`, so a shared machine shows nothing of
  theirs.
- `issueSession({ sessions, jwtSecret }, userId, { provider })` starts a
  session for an app's own sign-in flow (login codes, an embedded activity),
  and `liveSession` reads a token back; both work with `socketAuth`.
- `bearerAuth({ sessions, jwtSecret, loadPrincipal? })` is `socketAuth`'s
  counterpart for a hook handed a bearer token alone (the MCP bridge's
  `principal`, `authenticate: ({ auth }) => verify(auth.token)`): no token
  is anonymous, a token whose session is not live is refused with
  `UNAUTHENTICATED`, on every call, and it never reads cookies. It records
  no socket session: use `socketAuth` for `createServer`. `verifyJWT`
  checks a token's signature and expiry only, never the store, and warns
  once in development when it verifies a session token.

From the browser, `./client` speaks to these routes: `authProviders({
apiUrl })` lists the sign-ins the API serves (`GET /providers`: a provider
`google.optional` built nothing for is not in it, nor the mock where it is
off), so a login page shows only those, whatever the web app was built
with. `waysToSignIn({ apiUrl })` asks the same with a time limit (8 s) and
one more try, sorts the answer into `{ all, oauth, hasDemo, hasGuest }`, and
gives `undefined` instead of a rejection when no answer came.
`signInUrl(provider, { apiUrl, returnTo })` is the start route's URL to
navigate to: with `returnTo: location.href` somebody comes back to the page
they were on, and by default they land on `successPath`.
`signOut()` and `signOutEverywhere()` post to `logout` and `logout-all`. Each POST sends the
session cookie (`credentials: "include"`, so the API's CORS must allow the
web app's origin with credentials) with `Content-Type: application/json`,
and the token `setAuthToken` stored, if any, as a bearer token; the stored
token is forgotten either way, and a refusal or an unreachable server
rejects with a `QuickdrawError`. A socket keeps the user it signed in as
until it connects again, so reconnect the provider's connection after
signing out: `connection.close()`, then `open()`, as below, or a reload
(with a token in `auth`, clearing it does that). A page with `editsOf` needs
the reload after a sign-out with a cookie, or what somebody typed and didn't
save stays in its fields:

<!-- example: apps/web/src/components/SignIn.tsx#browser -->

```tsx
export function SignIn() {
  // GET /auth/providers: only the sign-ins this API serves (no Google button without its keys)
  const { data: providers = [] } = useQuery({
    queryKey: ["auth", "providers"],
    queryFn: () => authProviders({ apiUrl: API_URL }),
  });
  return (
    <nav>
      {providers
        .filter((provider) => provider.kind !== "guest")
        .map((provider) => (
          // the kit's GET /auth/{id}/start: back to this page's origin with the session cookie
          <a key={provider.id} href={signInUrl(provider.id, { apiUrl: API_URL })}>
            {`Sign in with ${provider.name}`}
          </a>
        ))}
    </nav>
  );
}

export function SignOut() {
  const { connection } = useQuickdraw();
  const leave = async (): Promise<void> => {
    // POST /auth/logout with the cookie: the session is revoked, the cookie cleared
    await signOut({ apiUrl: API_URL });
    // the socket keeps its user until it connects again, as nobody now
    connection.close();
    connection.open();
  };
  return (
    <button type="button" onClick={() => void leave()}>
      Sign out
    </button>
  );
}
```

An app's own REST route (a file to download, an upload) signs the
user in with `requireSession` and calls the services in process, so the
method's validation, access check and tracked writes are a socket call's.
`sessionOf(req)` gives the route `{ userId, sessionId, principal }`, typed,
with no cast of `req` (`sessionOf<AppPrincipal>(req)` when `loadPrincipal`,
like `socketAuth`'s, builds the app's own principal; by default it is
`{ userId, kind: "user" }`); they are also set as `req.userId`,
`req.sessionId` and `req.principal`. `qd.caller(principal)` then loads the
user's grants as the user's sockets get them, so a method behind
`{ service: L }` passes or answers `FORBIDDEN` as it would over a socket:

<!-- example: apps/api/src/auth/routes.ts#rest -->

```ts
import { httpStatus, toWire } from "@fitzzero/quickdraw-core";
import { requireSession, sessionOf } from "@fitzzero/quickdraw-core/server/auth";

// 401 without a live session; the principal built as socketAuth builds a socket's
const signedIn = requireSession(
  { sessions, jwtSecret: env.JWT_SECRET },
  { loadPrincipal: (userId): AppPrincipal => ({ userId, kind: "user" }) },
);

app.get("/api/projects/:projectId/task-count", signedIn, (req, res) => {
  void (async () => {
    const { principal } = sessionOf<AppPrincipal>(req);
    try {
      // the method's validation, access check (with the user's grants) and writes, as over a socket
      const count = await qd.caller(principal).taskService.countOnBoard({
        projectId: req.params.projectId,
      });
      res.json({ count });
    } catch (error) {
      const failure = toWire(error);
      res.status(httpStatus(failure.code)).json(failure);
    }
  })();
});
```

A route anyone may call (a public page's data, a share link whose own token
is the permission) uses `optionalSession` instead. It reads the session as
`requireSession` does but refuses nothing: a request without a live session
goes on anonymous, with nothing set on it. That is a request with no
credential; a token that is bad, expired, revoked or empty; a user
`loadPrincipal` has no principal for; or the session cookie from a page
`allowedOrigins` does not list, which never stands for its user there.
`optionalSessionOf(req)` is then `null`, and for a live session it is what
`sessionOf(req)` gives. It throws a `TypeError` for a request no
`optionalSession` checked, so a route mounted without it does not take every
caller for anonymous. A failing store or `loadPrincipal` still goes to
`next(error)`. `qd.caller(null)` calls anonymously, so the method's access
check decides what such a caller gets:

<!-- example: apps/api/src/auth/routes.ts#optional -->

```ts
import { optionalSession, optionalSessionOf } from "@fitzzero/quickdraw-core/server/auth";

// never 401: a request without a live session goes on anonymous
const maybeSignedIn = optionalSession(
  { sessions, jwtSecret: env.JWT_SECRET },
  {
    loadPrincipal: (userId): AppPrincipal => ({ userId, kind: "user" }),
    // a CLI's token decides alone, even beside the browser's cookie; a bad one is anonymous
    tokenPrecedence: "bearer-first",
  },
);

app.get("/api/projects/:projectId/public-task-count", maybeSignedIn, (req, res) => {
  void (async () => {
    // null without a live session: the method's access check decides what an anonymous caller gets
    const principal = optionalSessionOf<AppPrincipal>(req)?.principal ?? null;
    try {
      const count = await qd.caller(principal).taskService.countOnBoard({
        projectId: req.params.projectId,
      });
      res.json({ count });
    } catch (error) {
      const failure = toWire(error);
      res.status(httpStatus(failure.code)).json(failure);
    }
  })();
});
```

`prismaSessions(prisma)` keeps sessions in the table `Session`, whose columns are under
[Who signs in](#who-signs-in). Nobody watches a session, so it gets the untracked
client. `createMemorySessionStore()` keeps them in the process, for development and tests.
A store over another database is an object with `create`, `get`, `revoke` and `revokeAll`
(`SessionStore`), and `deleteExpired` when it can. Sessions that are over let nobody in,
but their rows stay: an app of `defineApp`'s asks for `deleteExpired` as it starts and once
an hour, and any other does so by itself. `deleteExpiredSessions(prisma)` goes a thousand at
a time, so no statement of it runs into the database's limit.

The rest of a sign-in is there too: `createGrantsLoader({ prisma, serviceNames })` is what
somebody may do (`ADMIN_EMAILS` and `SERVICE_DEFAULT_ACCESS`, then their row),
`listDemoUsers(prisma)` whom the mock shows, `prismaDevCredentials(prisma)` a socket by a
user's id alone, `withFreeName(prisma, name, create)` a name for a guest that nobody has,
and `safeImageUrl(url)` a picture's address, or `null` unless it is an `https:` one.

### Push kit

Notifications for whoever doesn't have the app open (Web Push; design: section 12.7).
An app has the table, two lines that load the service worker, and says who hears of
what. The rest comes with the kit: who has which browsers, sending, a browser that is
gone, the service worker, and the switch on a page.

The table is in the app's own Prisma schema, with the other side of its relation in
`User` (`browsers PushSubscription[]`). Another column has to have a default or to hold
null. Without `entity` in the contract it needs no `createdAt` and no `updatedAt`. What
is missing, TypeScript says, or the server as it starts:

<!-- example: ../prisma/schema.prisma#push -->

```prisma
// a browser in which somebody wants notifications
model PushSubscription {
  id        String   @id @default(cuid())
  userId    String
  // the address at the browser's push service: whoever asks again with it is the same browser
  endpoint  String   @unique
  p256dh    String
  auth      String
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
}
```

Its contract, in the shared package:

<!-- example: packages/shared/src/kits/push.ts -->

```ts
import { defineContract, push } from "@fitzzero/quickdraw-core";

export const pushContract = defineContract("pushService", {
  describe: "The browsers in which somebody wants notifications.",
  // what an admin's screen shows of them; without `admin` it can go, too
  entity: push.entity,
  methods: {
    // subscribePush, unsubscribePush and sendTestPush, and for admins a list that they can delete from
    ...push.contract({ admin: true }),
  },
});
```

The service, and what somebody hears:

<!-- example: apps/api/src/services/kits/push.ts#service -->

```ts
import { push, type PushSource } from "@fitzzero/quickdraw-core/server";

// one of the app's services, like any other
export const pushService = qd.defineService(pushContract, push.service(pushContract));

/** Tells somebody that they have a task: a handler calls it with its own `ctx`, once the task is stored. */
export function tellAssignee(
  ctx: PushSource,
  task: { readonly id: string; readonly projectId: string; readonly title: string },
  assigneeId: string,
): void {
  // returns at once; whoever has the app open gets none, they see it there
  push.send(ctx, {
    to: assigneeId,
    title: "You have a new task",
    body: task.title,
    // where a click goes
    url: `/projects/${task.projectId}`,
    // the next one about this task takes its place
    tag: `task-${task.id}`,
  });
}
```

The web app's `public/sw.js`. A browser takes a service worker from the pages' own
address alone, so this file loads the kit's from the server. A new release of the package
brings a new one by itself:

<!-- example: apps/web/public/sw.js -->

```js
// the page says where the server is, as it registers this file
const api = new URL(location.href).searchParams.get("apiUrl") || location.origin;
importScripts(new URL("/api/push/sw.js", api).href);
```

And the switch on a page:

<!-- example: apps/web/src/components/kits/PushSwitch.tsx#component -->

```tsx
import { usePush } from "@fitzzero/quickdraw-core/client";

export function PushSwitch() {
  const { toggle, sendTest, wrong } = usePush(qd.push, {
    // the server's VAPID_PUBLIC_KEY, as the web app's build gets it
    key: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
  });
  return (
    <fieldset>
      <label>
        <input
          type="checkbox"
          checked={toggle.on}
          // while it's under way, and where there can be none
          disabled={toggle.onToggle === null}
          onChange={(event) => toggle.onToggle?.(event.target.checked)}
        />
        Notifications
      </label>
      <p>{wrong ?? "When somebody gives you a task."}</p>
      <button type="button" disabled={sendTest === null} onClick={() => sendTest?.()}>
        Send a test
      </button>
    </fieldset>
  );
}
```

Without React, `pushOf` on `./client/core` gives a page the same:

<!-- example: apps/web/src/components/kits/showPush.ts#switch -->

```ts
import { pushOf, type QuickdrawConnection } from "@fitzzero/quickdraw-core/client/core";

/** Ties a page's switch, its sentence and its button to the notifications. Returns what lets go of them. */
export function showPush(
  connection: QuickdrawConnection,
  box: HTMLInputElement,
  text: HTMLElement,
  test: HTMLButtonElement,
) {
  const bell = pushOf(connection, { contract: pushContract, key: PUSH_KEY });
  const draw = (): void => {
    const { toggle, sendTest, wrong } = bell.current();
    box.checked = toggle.on;
    box.disabled = toggle.onToggle === null;
    box.onchange = () => toggle.onToggle?.(box.checked);
    text.textContent = wrong ?? "When somebody gives you a task.";
    test.disabled = sendTest === null;
    test.onclick = sendTest;
  };
  draw();
  return bell.subscribe(draw);
}
```

- **The keys** say to a push service whose notifications these are. Add `web-push` to the
  server, and make a pair once: `bunx web-push generate-vapid-keys`. They go into
  `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`, and into `VAPID_SUBJECT` an address of
  whoever runs the app, such as `mailto:ops@example.com`. The web app's build gets the
  public one, too. Without all three nobody gets notifications, and the log says so once.
  With one or two of them, or with keys that are no pair, the server doesn't start. Keep
  them: with others a browser gets nothing until somebody switches it off and on again.
- **`push.send(ctx, message)` returns at once.** No reply and no transaction waits for a
  push service, and what goes wrong is one line in the log. So call it once the write is
  stored. `ctx` is a handler's, that of `qd.run` or of `onStart`, or else `qd` or the
  server itself. `await push.deliver(ctx, message)` does the same and says how many
  browsers took it. A server that ends waits for those on their way. A process without one,
  such as `startMcp`'s, sends none.
- **Who gets it:** `to` is one user's id, or many. Whoever has the app open gets none, on
  whichever node they are, unless the message says `evenWhenOpen: true`. Somebody has up to
  50 browsers, and one more takes the place of the oldest. One that its push service
  doesn't know any more is deleted. One that was switched on a moment ago gets its first
  notification after two seconds: push services need that long to know it.
- **What it shows:** `title` and `body`, each up to 140 characters. A click goes to `url`, a
  page of the app, in the window that shows it already or in a new one. The pictures are
  `/web-app-manifest-192x192.png` and, in Android's status bar, `/favicon-96x96.png`,
  unless the service says otherwise (`push.service(pushContract, { icon: "/logo.png", badge: null })`),
  or a message does.
- **What the switch says:** `toggle` is `{ on, onToggle }`, and `onToggle` is `null` while
  nobody can move it. `wrong` is a sentence: why there can be none here, or what went wrong
  with the last press. `why` has an app's own words for that, and `onError` and `onTest`
  are for a toast. An iPhone or iPad has notifications only for an app on the home screen,
  which needs a web app manifest, and `wrong` says so there. Both functions register the
  service worker. `registerServiceWorker(apiUrl)` does so on the other pages, where an app
  wants that.
- **A sign-out leaves them on.** The browser goes on showing what the person gets who
  switched them on there. It's the next person's once they open the page with the switch:
  that tells the server of the browser each time, also when the server has lost it. Where
  people share a browser, switch them off before the sign-out:
  `await switchPushOff({ unsubscribePush: (input) => qd.push.unsubscribePush.call(input) })`.
- **The server has two addresses for the service worker.** `GET /api/push/sw.js` is its
  text, and at `POST /api/push/resubscribe` it brings a browser's new address, as whoever
  is signed in there. `defineApp` mounts both. Any other server does so behind its CORS
  middleware: `app.use(push.routes({ server, keys: { sessions, jwtSecret } }))`.
- **A `Content-Security-Policy` can forbid the line in `sw.js`,** when it lets no script in
  from the server's address. Then the web app's build writes the whole file:
  `writeFileSync("public/sw.js", pushWorkerScript())`, with the function from `./bundler`.
- **The server posts to the address that a browser names,** so it stores only those of the
  browsers' push services (`PUSH_SERVICE_HOSTS`). `hosts: ["push.example.com"]` adds one,
  and the log names the host of a browser that was refused.
- **It's for people alone:** for principals of the kind `"user"`, as quickdraw's own sign-in
  makes them. An app that authenticates by itself returns `{ userId, kind: "user" }`. No
  agent gets at anybody's browsers, not even an administrator's. `kinds` admits others.
  `startMcp` leaves the whole service out all the same, whatever `kinds` says, with the
  methods that an app has added to it: a method for agents belongs in another service.
- **A test says what sends:** `push.service(pushContract, { transport: async ({ endpoint }, payload) => { … } })`
  gets each browser with the notification as JSON, and nobody asks for the keys.
- **With more methods in the service:** `{ ...push.service(pushContract), methods: { ...push.handlers(pushContract), mute } }`.

## Testing

`@fitzzero/quickdraw-core/testing` boots the app's real server on a free
port, so a test exercises the same dispatcher, access engine, tracked writes
and frames production does (design: section 13):

<!-- example: apps/api/src/services/task.test.ts#app -->

```ts
it("sends a rename to the other members' boards", async () => {
  const app = await createTestApp({
    services: [projectService, taskService],
    db,
    strictWarnings: true,
  });
  const { call } = await app.connect(bo); // a real protocol 5 socket
  await call.taskService.get({ id: taskId });
  await app.as(ada).taskService.rename({ id: taskId, title: "Ship it" }); // in process
  await app.frames.waitFor({ event: "qd:e", userId: bo.userId }); // the entity frame bo receives
  await app.close();
});
```

- `createTestApp` takes `createServer`'s options, plus `strictWarnings`
  (below). Its sockets act as the principal they connect with, its rate
  limiter is off, and its dispatcher becomes the current one of the
  `initQuickdraw` instance that defined its services, so
  `qd.stream(...).push`, `qd.presence` and `qd.run` reach the test app (the
  last one created).
- An app that `defineApp` made has said all this already:
  `testServer(app, { database })` ([An app in one file](#an-app-in-one-file)).
- Seed rows with the untracked client (`prisma`), or inside `qd.run` once
  an app runs: a tracked write outside any unit of work flushes on its own,
  with an `ambient-write` warning.
- `app.as(principal)` calls in process (with transport `"internal"`, or
  another, below) and `app.connect(principal)` over a real socket
  (`{ call, socket, hello, close }`); both are keyed by service name.
  `app.frames(match?)` lists every frame the server sent, with its
  socket and user; `frames.waitFor(match)` waits for one. A query of one
  event (`EventQuery`) takes `where`, a predicate over its frames typed by
  the event (`{ event: "qd:presence", where: ({ data }) => data.joined === id }`), and
  `streamFrames(contract, stream, where?, scope?)` and
  `eventFrames(contract, event, where?)` match one stream's items or one
  event's payloads, typed by the contract, to spread beside `socketId` or
  `userId`. `emitWithAck` and `waitForEvent` send raw frames and wait for
  events.

`app.as(principal, { transport, mcp })` calls in process as another
transport would, so a guard that reads `ctx.mcp` or `ctx.transport` is
tested like any other access. Here the handler example's `assign` (under
Services), which refuses an agent's token without the `tasks` scope:

<!-- example: apps/api/src/services/task.test.ts#token -->

```ts
it("lets an agent's token assign tasks only with the tasks scope", async () => {
  // the handler example's assign, which reads the token's scopes from ctx.mcp
  const app = await createTestApp({ services: [assigningService], db });
  const agent: AppPrincipal = { ...ada, kind: "agent", serviceAccess: { taskService: "Moderate" } };
  const input = { id: taskId, assigneeId: bo.userId };
  // in process, as an MCP tool call arrives: transport "mcp", and the context hook's fields as ctx.mcp
  const reader = app.as(agent, { transport: "mcp", mcp: { scopes: [] } });
  await expect(reader.taskService.assign(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
  const writer = app.as(agent, { transport: "mcp", mcp: { scopes: ["tasks"] } });
  expect(await writer.taskService.assign(input)).toMatchObject({ assigneeId: bo.userId });
  await app.close();
});
```

- `transport` is `"internal"` (the default), `"http"` or `"mcp"`; a
  socket's call is `app.connect`'s. `mcp` is the call's `ctx.mcp`, typed by
  the app's `QuickdrawTypes["mcp"]`: with `transport: "mcp"` the call is an
  MCP tool call's, and with the default transport it is a call an MCP call
  made through `ctx.services`.
- Bound arguments and the registry's `principal` and `context` hooks belong
  to the MCP registry, not the dispatcher, so test them through the
  registry: `registry.callMethod(service, method, input, { request })`
  calls a method's tool as an agent would, with the input as the method
  takes it, and resolves with `{ ok: true, data }` or
  `{ ok: false, error }`.

### Access matrices

`describeAccessMatrix(app, { service, principals, cases, via? })` runs each
case as each principal, and anonymously, through the app's real dispatcher
(in process, or over a socket per principal with `via: "socket"`), and fails
listing every cell that differs from the expected table:

<!-- example: apps/api/src/services/task.test.ts#matrix -->

```ts
it("lets the owner rename, members read, and nobody else in", async () => {
  const app = await createTestApp({ services: [projectService, taskService], db });
  await describeAccessMatrix(app, {
    service: taskService,
    principals: { owner: ada, member: bo, stranger: ed },
    cases: [
      { method: "get", input: { id: taskId }, allow: ["owner", "member"] }, // everyone else is denied
      {
        method: "rename",
        input: { id: taskId, title: "x" },
        expect: { owner: "allow", member: "FORBIDDEN" },
      },
    ],
  });
  await app.close();
});
```

`"deny"` (the default for everyone `allow` does not name) means
`UNAUTHENTICATED` without a principal and `FORBIDDEN` with one. Mutations run
for real, once per allowed principal: give inputs that can run again, or
`input` as a function of the cell (a `MatrixInputFactory` of the
`MatrixCell` `{ name, principal }`, sync or async), called before each
cell's call, that makes a row of its own (a task
to delete, an unused name), so no cell depends on the order of the
principals. Each cell of the report records its principal's `kind`, and a
cell that differs is listed with it: on a service or method with `kinds`,
give the matrix a principal of each kind it refuses.

### Access snapshots

`snapshotAccessMatrix(app, { principals, reset, rows })` records the whole
matrix instead of chosen cases: every method of the app's services (or of
`services`), each entity subscribe (`qd:sub`) and each collection scope
(`qd:col:sub`), as every principal and anonymously. A stream that declares
`kinds` of its own is in it too (`qd:stream:sub`), unless an app room decides
who may subscribe: the matrix joins none. The first run writes the
outcomes to `__access__/<test file>.json` beside the test, and every later
run compares its matrix with that file, so each changed cell is a decision
someone made. Commit the file. Use it to pin a service's table, and before
a migration, a policy refactor or a new kind of principal:

<!-- example: apps/api/src/services/task.test.ts#snapshot -->

```ts
it("pins who may call what, for every method, subscribe and scope", async () => {
  const app = await createTestApp({ services: [projectService, taskService], db });
  const report = await snapshotAccessMatrix(app, {
    principals: { owner: ada, member: bo, stranger: ed },
    reset: async () => {
      await reset(); // at the start, and after each write access let through
      return await seed();
    },
    rows: (board) => ({ projectService: board.projectId, taskService: board.taskId }),
  });
  expect(report.inconclusive).toEqual([]); // every cell ran, with an input its schema accepts
  await app.close();
});
```

- `reset()` empties the database and seeds it (`testDatabase`'s `reset`, then the
  app's seed, with the untracked client), and
  resolves with what the seed made: the fixture. It runs first, and again
  after every mutation the pipeline did not refuse, so no cell sees the
  writes of another. `principals` may be a function of the fixture, for a
  seed that makes new ids; its names stay the same.
- `rows(fixture)` names the row each service's cells are about: a row id,
  or named variants (`{ own: p1, other: p2 }`), each a row of the matrix of
  its own. It names every service an access form, an entity subscribe or a
  collection anchor of the matrix reads; a missing one is a `TypeError`
  before any cell runs. A `"self"` scope is subscribed with the caller's own
  user id.
- Inputs are made from each method's input schema (Zod 4.2 or later
  describes itself as JSON Schema): the row goes where the access form reads
  it (`id`, the key an `entry` or `scope` form names, or where a function
  `id` finds it; for any other form, the input's `id`), and every other
  required value is as small as the schema allows. `inputs(ref, fixture)`
  gives a method's input instead (`ref` names the service, method, kind,
  variant, row and principal of the cell); `undefined` keeps the made one.
  A cell whose input fails the schema, or names no row where an `entry` or
  `scope` form reads it, is never called: it is `VALIDATION`, and the
  report lists it in `inconclusive`.
- Each cell is the exact outcome: `"ok"`, or the error code
  (`UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, ...). Each principal's
  `kind` is recorded beside the cells.
- A cell whose outcome changed fails, naming the cell, both outcomes and
  whether the change opens or closes access (a changed `kind` fails too):

  ```text
  snapshotAccessMatrix: 1 cell differs from the access snapshot (src/services/__access__/task.test.ts.json):
    taskService.rename as member: FORBIDDEN → ok (opens access)
  ```

  When each change is meant, run the tests with
  `QD_UPDATE_ACCESS_SNAPSHOT=1` and commit the file.

- Cells added or removed (a new method, principal or exclusion) rewrite the
  file in a local run. Under CI (`CI=1` or `CI=true`) they fail, and so do a
  missing file and `QD_UPDATE_ACCESS_SNAPSHOT`: a snapshot that writes
  itself pins nothing.
- Leave out a method whose outcome differs from run to run with
  `exclude: ["taskService.roll"]`; the file lists it. Take one snapshot per
  test file (one test file per service keeps merges small), or pass
  `{ file }`.

### Performance budgets

`expectBudget(run, { name })` makes performance something a test can fail
on. It runs one step of a test against the apps `createTestApp` started,
records what the step cost, and compares that with the entry `name` in the
budget file beside the test, `__budgets__/<test file>.json`. Commit the
file.

<!-- example: apps/api/src/services/task.test.ts#budget -->

```ts
it("counts a board within its budget", async () => {
  const app = await createTestApp({ services: [projectService, taskService], db });
  const result = await expectBudget(() => app.as(ada).taskService.countOnBoard({ projectId }), {
    name: "count a board",
  });
  expect(result.measured.calls).toHaveLength(1); // what the step cost: calls, statements, bytes
  await app.close();
});
```

It counts statements and bytes, never time, so a budget is the same on every
machine and on PGlite or PostgreSQL. It records:

- **each call** of the step (through `app.as(...)`, a socket or HTTP): its
  service and method, the statements its handler ran and its reply's bytes,
  from its completion record (`CallRecord.sqlStatements` and `bytes`;
  `app.as(...)` replies count as their JSON). The access check before the
  handler is not among a call's statements; the reads a kit's handler makes
  to filter by access are. A query that joined another call's shared run
  counts none: the run is counted once.
- **the whole step**: every statement the apps' tracked database clients ran
  while `run` did (access checks, handlers, flushes and subscription reads),
  and every byte the apps' servers wrote to sockets (a frame sent to a room
  counts once per socket that receives it), plus the in-process replies.

What it does with them:

- A missing entry is written. A step that costs less rewrites its entry, so
  the budget tightens as the code improves; under CI (`CI=1` or `CI=true`)
  it fails instead ("budget changed; rerun locally to accept"), so removed
  work is noticed and the lower budget is committed from a local run.
- A step that costs more fails, naming every number that grew with its old
  and new values. Set `QD_ALLOW_BUDGET_GROWTH=1` to accept every new budget,
  or `QD_ALLOW_BUDGET_GROWTH="list a page,count a board"` for the ones it
  names, and commit the file. A step whose calls changed (other methods,
  outcomes or how many) counts as growth.
- Each step of a test file has its own name: a name another test of the
  file already measured is a `TypeError` (the same test measuring it again,
  a retry, is fine).
- Statements must match exactly; bytes may move by up to 5% either way
  (ids and timestamps vary in length) without counting as a change.
- Await, inside `run`, everything the step should cost: the replies and the
  frames it is about. Measure one step at a time.
- Whether an order column may hold null comes from the client's own schema,
  with no statement; only a client that carries no schema text makes the
  storage adapter ask the database, once per column and process. When a step
  could be the first to pay for such a read, run it once before measuring it,
  so its budget does not depend on the order tests run in.

### Development warnings

While `NODE_ENV` is not `"production"`, a running app warns about the slow
and untracked patterns lint cannot see, as they happen. Every warning has
one format and names the method call it happened in (except for three:
`untracked-access-model` is checked as the server starts and logged as an
error under `category: "quickdraw.access"`, in every environment, at each
start, and `authenticate-threw` and `mcp-principal-threw` come from a
handshake, an HTTP request or an MCP tool call's session, before any
method's call):

```text
[quickdraw:n-plus-one] taskService.board: task.findUnique by id ran 10 times in one call, once per item (N+1); ...
```

| Kind                       | Raised when                                                                                                                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `n-plus-one`               | a call ran 10 statements of one shape (model, operation, `where` keys), outside a `$transaction([])`                                                                                                                      |
| `unbounded-read`           | a call ran `findMany` with neither `take` nor ids to read (`id`, `{ in }` or `{ equals }`)                                                                                                                                |
| `oversized-response`       | a reply was larger than `maxResponseBytes` (default 1 MiB)                                                                                                                                                                |
| `nested-write`             | a write's `data` wrote a related row, which is not tracked                                                                                                                                                                |
| `ambient-write`            | a tracked write ran outside any unit of work                                                                                                                                                                              |
| `batch-read`               | a write in an array-form `$transaction` read its rows outside the batch                                                                                                                                                   |
| `batch-create-many`        | a `createMany` in an array-form `$transaction` could not report its rows                                                                                                                                                  |
| `repeated-call`            | one connection repeated a call or was refused `RATE_LIMITED` again and again (below)                                                                                                                                      |
| `tiered-field-in-output`   | a method's own output schema declares a field the contract tiers, which only projection outputs strip; raised when the server is made (for an output without JSON Schema, when a reply carries it)                        |
| `resolver-without-reads`   | a service's policy is, or combines in `anyOf`, a `resolver` without `reads`, so no tracked write re-checks it; raised when the server is made                                                                             |
| `untracked-access-model`   | a model a policy, a membership table or a `via` junction depends on has no `id` the write tracker can key its rows by, so no write to it revokes; checked when the server starts, logged as an error in every environment |
| `shared-principal`         | the handler of a `share: "all"` run (an app's, not a kit's) read `ctx.principal`, `ctx.services`, `ctx.mcp` or `ctx.access`: the run has the first caller's, and every caller gets its result                             |
| `channel-without-requires` | a channel's contract declares no `requires` and its service no `access`, so every signed-in user may send it; raised when the server is made                                                                              |
| `authenticate-threw`       | the server's `authenticate` threw anything but a `QuickdrawError`, which both transports take for the server's failure (`INTERNAL`), so a refusal made that way never signs a client out; once per server                 |
| `mcp-principal-threw`      | an MCP registry's `principal` hook threw anything but a `QuickdrawError`, which the bridge answers `INTERNAL`, so an agent whose token it refused that way is told the server failed; once per registry                   |

Updates and deletes by id inside an interactive transaction are not counted
toward `n-plus-one`: that is how per-row writes are written (see tracked
writes). Each is logged once per kind, service, method and subject (the
model, the field of a nested write, or the member a shared run read), under
`category: "quickdraw.dev"`.
Only an app's own statements are checked: the framework's reads and the
kits' own reads are not, while the app's callbacks a kit calls (`prepare`,
`onWrite`, `onChange`, `resolveUser`, a search strategy) are. A statement filtered by
an `id` list (`{ id: { in: ids } }`, one per chunk of ids) never counts
toward `n-plus-one`, and neither does a `createMany` (one per chunk of
rows, as a large insert is split). In tests, `createTestApp({ strictWarnings: true })`
(under vitest or jest) throws every warning raised in that app's method
calls as a `DevWarningError` where it is raised, so the test that caused it
fails: the call it happened in fails with `INTERNAL` and the error as its
`cause`, and an in-process call whose reply was oversized rejects with it
once the reply was recorded (over a socket or HTTP the reply was already
sent, so that error is logged, not thrown). Strictness belongs to the app:
warnings outside its calls (an ambient write while seeding, an
`authenticate` that threw, another app's calls) are logged as usual, and
`app.close()` ends it. The ones raised when
the app is made, `tiered-field-in-output`, `resolver-without-reads`,
`untracked-access-model` and `channel-without-requires`, are thrown from
`createTestApp` itself, so a strict app over such a method, policy, table
or channel does not start.

A `repeated-call` warning names a client caught in a loop (a mutation fired
from an effect that its own result runs again, a refetch that triggers
itself) before the socket's rate limit answers `RATE_LIMITED` without saying
why: when one connection (a socket, an MCP session) calls a method with the
same input more than 10 times within a second, once per connection, service
and method; and when one is refused `RATE_LIMITED` more than 30 times within
a minute, once per connection. Calls without a connection (in-process,
HTTP) are not counted.
The client names the same loops from its side, in development, with the
same format: `repeated-mutation` when one `useMutation` issues its mutation
more than 5 times within a second (with the component that holds it), and
`repeated-invalidation` when `qd.invalidate` asks for one query key more
than 20 times within a second, or the invalidation coordinator refetches
or marks it stale that often. The coordinator's work is counted after its
coalescing, so a watched topic that changes 25 times a second (a few
refetches) is not named a loop.

### Components

`@fitzzero/quickdraw-core/testing/client` renders components against the
test app, with the real provider, hooks and socket:

<!-- example: apps/web/src/components/TaskBoard.test.tsx#render -->

```tsx
it("shows a task another user adds", async () => {
  const app = await createTestApp({ services: [projectService, taskService], db });
  const view = await renderWithQuickdraw(<TaskBoard projectId={projectId} />, {
    app,
    as: ada,
    client: qd,
  });
  await app.as(ada).taskService.create({ projectId, title: "Added elsewhere" });
  await view.findByText("Added elsewhere"); // the collection delta reached the component
  await app.close();
});
```

`renderWithQuickdraw(ui, { app, as, client, queryClient?, wrapper? })` is
async (Testing Library, an optional peer, is loaded lazily) and returns
Testing Library's result plus `connection`, `queryClient`, `disconnect()`
and `reconnect()`, which drop and restore the socket as a lost network does.

The web app's test imports the API's services across apps, as above, and
needs a database: run such tests in a jsdom project of their own, with the
API's global setup (it migrates the test databases, below) and a
setup file that calls `installJsdomShims()` from `./testing/client`. That
adds what jsdom lacks, and keeps what it has: `scrollTo`, `scrollBy` and
`scrollIntoView` on elements (they do nothing; a list that follows its newest
item calls them) and `Blob.prototype.arrayBuffer` (PGlite reads a database
dump through it). This repository runs the README's example app that way:
`packages/core/vitest.config.ts`, project `readme`, with
`test/readme/globalSetup.ts` and `test/readme/workerSetup.ts`.

For a component test or a story without a server, `createMockClient(contracts)`
gives the typed client's shape with stubs; give it to the components in place
of the app's client (a module mock of the file that exports `qd`, say). It
comes from `./testing/client`, or from `@fitzzero/quickdraw-core/testing/mock`,
which names no Testing Library, for a browser bundle (Storybook):

<!-- example: apps/web/src/components/TaskBoard.test.tsx#mock -->

```tsx
const mock = createMockClient(contracts); // the typed client's members, with stubs
mock.task.board.mockScope(projectId, [card]); // what useCollection shows for the scope
mock.task.countOnBoard.mockResolvedValue(1); // what the query answers
mock.task.useEntity.mockRow({ ...card, notes: null }); // what useEntity shows for t1
afterEach(() => mock.$reset()); // forget it all (automatic when the runner has a global afterEach)
```

Each method member has `mockResolvedValue`, `mockRejectedValue`,
`mockImplementation`, `mockReset` and `calls`; streams have `mockItems`,
channels `sent` and events `mockEmit`. A new answer refetches, once, the
method's results cached when it is set; a component rendered after it reads
the new answer with its own first fetch, so `calls` counts one call per
mount. Everything set is forgotten after
each test only when the test runner has a global `afterEach` (vitest with
`globals: true`, or jest), where the mock registers its own reset
(`resetAfterEach: false` opts out); otherwise call `mock.$reset()` in an
`afterEach` of your own, as above. Optimistic updates are not shown.

The members' hooks need no provider. A component that reads the connection
(`useQuickdraw()`, `usePresence(room)`) renders inside the mock's own
provider, `mock.$Provider`, where those real hooks read the mock's session:
who it acts for, set with `createMockClient(contracts, { session })` and
`mock.$session({ userId, serviceAccess, isConnected, isKnown })` (each field
left out keeps its starting value, and the reset after each test puts the
starting session back), and the rooms `mock.$presence(room, userIds)` sets.
Its views select members for the session's user, and its cache follows the
session by the real client's rules: a `$session` naming another user
empties it of quickdraw's queries and mutations, a mutation hook shows a
call only to the user it was made as (and refuses one whose user changed
before it ran), a query reads once a hello names the session's user, and
`isKnown: false` after a known session is new credentials awaiting their
hello: the hooks show nothing of what is cached, and the same user's hello
after it reads every query again. It does not model two of the real
client's rules: a mutation made before new credentials whose attempt
starts while they await their hello calls its stub where the real client
refuses it `CANCELLED`, and calls are not held until the socket's hello.
Test those against `createTestApp` and the real client. A test sets the
session, then renders under `mock.$Provider`:

<!-- example: apps/web/src/components/TaskBoard.test.tsx#session -->

```tsx
it("lets a signed-in user through the gate", () => {
  mock.$session({ userId: "ada", serviceAccess: { taskService: "Admin" } }); // useQuickdraw() shows it
  render(<AuthGate>Board</AuthGate>, { wrapper: mock.$Provider });
  expect(screen.getByText("Board")).toBeTruthy();
});
```

In Storybook, a decorator renders every story inside `qd.$Provider`, and a
story's `beforeEach` sets its session (`qd.$session(...)`) beside its data.
A docs page renders its stories side by side, where one mock session would
show the last story's in all of them: give each its own with the
provider's `session` prop, `<qd.$Provider session={{ userId: null }}>`
(a `MockSession`, the type `$session(...)` takes too), laid over the
mock's session field by field for that subtree alone (the
real `useQuickdraw()` and `usePresence`, and the mock's views, admin
grants, queries and mutation hooks, read it there; the mock's one cache
follows the mock's own session, not a provider's).

### Test databases

`testDatabase` from `@fitzzero/quickdraw-core/testing/prisma` gives each test
worker a database of its own, with the function that `openDatabase` takes:

<!-- example: packages/db/src/testing.ts -->

```ts
import { testDatabase } from "@fitzzero/quickdraw-core/testing/prisma";
import { PrismaClient } from "../prisma/generated/client";

// one database for each test worker: PostgreSQL with TEST_DATABASE_URL, else PGlite, in memory
export const database = testDatabase((options) => new PrismaClient(options), {
  migrations: new URL("../prisma/migrations", import.meta.url),
  name: "acme",
});
export const { db: testDb, prisma: testPrisma, setup, eachTest, reset } = database;
```

Vitest's `globalSetup` names a file that migrates it once for each run:

<!-- example: globalSetup.ts#setup -->

```ts
export { setup } from "@project/db/testing";
```

and the tests' set-up file opens this worker's, empties it before each test, and
closes it in the end:

<!-- example: workerSetup.ts#hooks -->

```ts
eachTest({ beforeAll, beforeEach, afterAll });
```

- It needs `@prisma/client` 7.8, as `openDatabase` does.
- With `TEST_DATABASE_URL` it is a real PostgreSQL, on the same line as the
  server's, but with an hour for an answer: a test may move its clock on with
  fake timers. Its databases begin with `test_` and `name`: one that is migrated,
  and a copy for each worker. Say `workers` when `maxWorkers` is more than the
  computer has processors.
- Without it, it is PGlite: PostgreSQL in memory, with nothing to install. Each
  worker loads it migrated from `node_modules/.cache` (`cacheDir`), under jsdom
  too, and nested transactions run as on PostgreSQL.
- Pass `db` to `createTestApp`, so pages hear of the services' writes. Seed and
  look at rows with `prisma`.
- `reset()` empties every table. It only touches the database that `open()` or
  `use()` gave it, and throws without either. It never opens `DATABASE_URL`.
- `open()` and `close()` are for a runner without such hooks. `use(client)` puts
  another client in its place, for a test about the line itself, and `url` says
  where this worker's database is (`undefined` on PGlite).

The pieces are there for a set-up of an app's own: `createPrismaTestGlobalSetup`,
`workerDatabaseUrl`, `openPgliteFromTemplate`, `resetDatabase`, and
`withSavepoints(new PrismaPGlite(pglite))`, without which Prisma refuses a nested
`tx.$transaction(...)` on PGlite.

### Browser tests

`@fitzzero/quickdraw-core/testing/browser` runs an app that `defineApp` made in a
real browser, with Playwright. Each of Playwright's workers has the app's whole
server over a database of its own, in the test's process, and its browser is led
there from the API's address. Install the browser once:

```bash
bun add -d playwright
bunx playwright install --only-shell chromium
```

One call makes Playwright's config. This one is in `apps/browser-tests`, whose
`package.json` has `"type": "module"`: without it, Playwright can't load the package.

<!-- example: apps/browser-tests/playwright.config.ts -->

```ts
import { browserTests } from "@fitzzero/quickdraw-core/testing/browser";
import type { app } from "../api/src/app";
import { seed } from "./seed";

export default browserTests({
  app: "../api/src/app.ts",
  // starts the web app that is built already, in apps/web
  web: "quickdraw-ui start",
  // the rows that every test starts with
  seed,
});

// what the tests are typed by
declare module "@fitzzero/quickdraw-core/testing/browser" {
  interface BrowserTestRegister {
    app: typeof app;
    seed: typeof seed;
  }
}
```

and a test opens pages as anybody, while somebody else acts without one:

<!-- example: apps/browser-tests/tests/tasks.spec.ts -->

```ts
import { expect, test } from "@fitzzero/quickdraw-core/testing/browser";

test("shows a task that somebody else adds", async ({ open, seeded, server }) => {
  const page = await open("ada", `/projects/${seeded.projectId}`);
  await server.as("bo").taskService.create({ projectId: seeded.projectId, title: "Ship it" });
  await expect(page.getByText("Ship it")).toBeVisible();
});
```

The rows are the seed's:

<!-- example: apps/browser-tests/seed.ts -->

```ts
import type { PrismaClient } from "@project/db";

/** Ada has a project, and Bo may write in it. */
export async function seed(prisma: PrismaClient) {
  const ada = await prisma.user.create({ data: { name: "Ada", email: "ada@example.com" } });
  const bo = await prisma.user.create({ data: { name: "Bo", email: "bo@example.com" } });
  const members = { create: { userId: bo.id, role: "Moderate" } };
  const project = await prisma.project.create({
    data: { name: "Launch", ownerId: ada.id, members },
  });
  return { ada, bo, projectId: project.id };
}
```

- **`app`** is the file that exports it. **`database`** is the module that exports
  `database`, all of what `testDatabase` gives: a file, or a package's export such as
  `"@project/db/testing"`. Without it, that's
  `packages/db/src/testing.ts` of the workspace, or `testing.ts` beside the config.
- **`web`** is the command that starts the web app, which is built already, with
  `http://localhost:4000` as the API's address (`apiUrl` says another). It runs in
  `../web` beside a folder that holds nothing but the tests, else in the config's
  folder, on the port in `PORT`. That's 0, for a free one, which is read from what the
  command prints: `quickdraw-ui start`, `next start` and
  `{ command: "wrangler dev --port 0" }` do so. `{ command, cwd, env, port, stdout }`
  says it otherwise. It ends with the tests, also when somebody kills them.
- **`seed`** is a function, the name of one that the database's module exports, or a
  file that exports `seed`. Before each test, the database is emptied, the seed runs,
  and a server that the last test stopped starts again. What it gives is `seeded`.
- **`env`** has settings of the server. The app's modules load after them, in the
  workers and where the database is migrated, so a test
  file imports an app's types and not its values. An app in which one only signs in with
  Google needs `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` here, of any value.
- Whatever else Playwright's config takes goes beside these. The tests are in
  `./tests`, and run on a desk (1280×800) and a phone (390×844), or on `screens`.

`open(who, path)` opens a page in a window of its own and gives Playwright's `Page`.
`who` is a name, `{ id }`, or `null` for a visitor. A name is whoever the seed has
returned by it (`{ ada }`, `{ adaId }` or `{ people: { ada } }`, a row or an id), or an id in
the table `User`. Any other one is somebody new, with a row of their own and no more
rights than everybody has: whoever needs more is made in the seed. A page that logs
an error fails its test, and so does one that its own Content Security Policy refuses
something. When that has to happen, `open(who, path, "words of it")` says so, and the
test fails without it. `page.goto("/tasks")` and `toHaveURL("/tasks")` take a path too.

`open(who)` without a path gives a page that has loaded nothing yet, and is signed in and
heard already. A test gives it a route, a clock or a script of its own, or its window
(`page.context()`), and then calls `page.goto`. `open(who, undefined, "words of it")` names
an error that has to come.

A script that builds the web app and then runs the tests starts both with `runWatched`:

<!-- example: apps/browser-tests/run.ts -->

```ts
import { runWatched } from "@fitzzero/quickdraw-core/testing/browser";

const built = await runWatched("turbo", ["run", "build"]);
// 0 says that it went well, and only then do the tests run
process.exitCode =
  built === 0 ? await runWatched("playwright", ["test", ...process.argv.slice(2)]) : built;
```

`runWatched(command, args, { cwd, env })` resolves with the command's exit code, and finds
the commands that the packages in `cwd` and above it brought. However the script ends, also
by a `SIGKILL`, the command ends with all that it started: with a `SIGTERM`, and 3 seconds
later with a `SIGKILL`. What is left of it once the command itself has ended goes the same
way, before the exit code comes. A program that leaves its group of processes, as a daemon does, goes
on. A `SIGINT`, `SIGTERM` or `SIGHUP` to the script goes to the command, and the script gets
its exit code. When that is 0, as `turbo`'s is after a Ctrl+C, the script gets 128 and the
number of the first signal instead: 130, 143 or 129. So the script above starts no tests
then. It works on Linux and macOS.

The server counts nobody, since every test comes from the same address: it has none of
quickdraw's limits for sign-ins, calls and sockets, and none that the app gives under
`server`. A limiter in the app's own `routes` still counts, across all tests of a worker.

`server` is the worker's:

- `as(who)` calls a service as `who`, typed by the contracts. `person(name)` gives
  their `id` and `sessionFor(who)` their session's token.
- `database.prisma` writes and reads rows that no page hears of. `url` is the
  server's own address, for a test over HTTP.
- `refuseNext("taskService.rename", "CONFLICT")` refuses the next such call of a
  page. `failRows()` and `failLists()` refuse all live rows or lists, until the
  function that they return runs. With `"when asked"`, a page doesn't ask again by itself.
- `stop()`, `start()` and `restart()` are a deploy. `onStart` and `onStop` in the
  config start and end what else runs with the server.

`test` is typed by `BrowserTestRegister`, as above. In a workspace with several
apps, and for fixtures of one's own, `browserTest<typeof app, typeof seed>()` is the same
`test` for one app. Only Chromium can be led to a worker's server, so the tests run in no
other browser. The database is always PGlite, also with `TEST_DATABASE_URL`.

## Observability

Logs go to `createServer({ logger })`, any logger with Winston's methods
(default `consoleLogger`). The console default drops `debug` when
`NODE_ENV` is `"production"`, since a call's record logs at debug with its
caller's user id: `createConsoleLogger({ level: "debug" })` keeps it, and
`level: "warn"` drops `info` too. An error is logged with its message and
stack, but a Prisma client error only with its class, `code`, the schema
names and codes of its `meta` (never a value, nor the database's own text,
which quotes the row), the reason a validation error gives, and its stack
frames: its message renders the call, values included.

A logger that throws stops nothing. Winston's does when a `printf` format
stumbles over one entry, and a server logs in many places where an error would
end the process. So quickdraw guards your logger wherever it takes one: the
entry is lost, the server goes on, and the console says so, at most once a
minute (`category: "quickdraw.logger"`). `ctx.log` is a child of your logger,
guarded too: `debug`, `info`, `warn`, `error` and `child` never throw. All else
your logger has, such as Winston's `http` or pino's `level`, is there as it is.

An app of `defineApp`'s has the next two on, `callStats` with 200 names, and draws
traces once `OTEL_EXPORTER_OTLP_ENDPOINT` is set
([An app in one file](#an-app-in-one-file)).

`createServer({ callStats: true })` says what is slow from the log alone.
Slow calls are logged one by one and fast ones are not, so a log holds no
method's p50 or p95. With the option on, the server counts every call in
memory, in a small histogram per method, and each minute it logs a line for
each of the 40 busiest methods and starts again:

```json
{
  "message": "messageService.postMessage: 412 calls in 60 s, p50 3.98 ms, p95 19 ms, slowest 120 ms",
  "category": "quickdraw.stats",
  "kind": "call",
  "name": "messageService.postMessage",
  "seconds": 60,
  "count": 412,
  "errors": 3,
  "p50": 3.98,
  "p95": 19,
  "max": 120,
  "queueP95": 0,
  "accessP95": 1.17,
  "bytesP95": 871,
  "totalMs": 2198,
  "h": "77:210,78:175,109:26,147:1",
  "hBytes": "13:3,25:175,26:234"
}
```

| Field                          | Holds                                                                                                                                                                      |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`                         | `call`; `collection`, a read of a live list, named `service.collection.sub`, `.resume` or `.items`; or `flush`, a batch of live updates, named after the method that wrote |
| `count`                        | how many there were                                                                                                                                                        |
| `errors`                       | how many failed with `INTERNAL` or `TIMEOUT`; not on a `flush` line, where a batch that failed counts like any other                                                       |
| `p50`, `p95`, `max`, `totalMs` | how long they took, in milliseconds: a call and a read with their wait for a slot, a batch of live updates without its wait                                                |
| `queueP95`                     | the p95 of that wait: for a slot, or behind the batches before it                                                                                                          |
| `accessP95`                    | the p95 of a call's access check                                                                                                                                           |
| `bytesP95`                     | the p95 of the replies' sizes; not there when no reply had one, as for calls from inside the server                                                                        |
| `names`                        | how many names the minute had, when they were more than get a line                                                                                                         |
| `h`, `hQueue`, `hBytes`        | the histograms of the times, of a batch's waits and of the sizes, as `bucket:count`                                                                                        |

The lines are logged at `info`, for the 40 names of each kind with the most
total time in that minute. The rest share one line, `_others`. So in an app
with more than 40 methods, one that is not always among them has lines of
some minutes only, and they do not add up to its day. `callStats: { top }`
changes the 40: above the number of methods the app has, each of them gets
its line. `{ everyMs }` changes the minute (at least 1 s).

A line carries no user id, no input and no scope. A call to a method that
does not exist counts as `_unknown`, so no client can add a name, and the
live updates of a write outside any call as `_outside`. `server.close()` logs
what was counted since the last lines. A line is 0.3 to 1.3 KB and a process
logs at most 123 a minute, so one with every line in use writes about 130 MB
a day.

Percentiles of two minutes, or of two servers, cannot be averaged, but
histograms can be added. The `quickdraw-stats` command does that: it reads a
log of any length on stdin and prints each name's percentiles over all of it.
The times (`p50 ms`, `p95 ms`, `p99 ms`) are within 5% of the exact ones, from
0.1 ms up. `size p95` and `wait p95 ms` are within about 10%, because their
scale is coarser.

```bash
# Cloud Logging: the last day of every instance
gcloud logging read 'jsonPayload.category="quickdraw.stats"' --freshness=1d --format=json |
  npx -p @fitzzero/quickdraw-core quickdraw-stats

# pm2: everything its log files still hold
cat ~/.pm2/logs/api-out*.log | npx -p @fitzzero/quickdraw-core quickdraw-stats
```

```
Calls                        count  p50 ms  p95 ms  p99 ms  slowest ms  size p95  total s
chatService.listMine        51,204    11.1    67.4     147       1,224   40.1 KB    1,054
messageService.postMessage  38,410    4.18    11.6    17.2        54.9   1.05 KB      195
searchService.search *       1,096    94.9     354     549         843   19.3 KB      139

* May lack minutes: a server logs a line for each of a minute's busiest names,
  and one for the rest together (_others). A marked row has only some of its
  minutes, so its times may look better or worse than they were. A minute had
  up to 47 names here: createServer({ callStats: { top: 47 } }) logs a line
  for each.
```

- A row marked `*` may lack minutes in which its name was not among the
  busiest. Do not take its count and its times for the whole day.
- `total s` can add up to more than the server worked. A call that a handler
  makes through `ctx.services` counts under its own name, and in the time of
  the method that made it.
- The table of live updates starts with the writer whose batches take the most
  time. It has no size but `wait p95 ms`: how long the writer's batches waited
  for the ones before them.

The command finds the entries in whatever a log system wraps around them
(`jsonPayload`, JSON written as a string in `message`, a timestamp before the
line) and ignores every other line. An entry that the log system keeps twice,
as text and parsed, counts once. A line that names `quickdraw.stats` but
cannot be read, such as one that was cut off, is skipped, and the command says
how many it skipped. The logger has to write its fields as JSON, as Winston's
`format.json()` does: the default `consoleLogger` prints them for people.

`createServer({ stallWatchdog: true })` watches the event loop. It samples
the loop's delay every 20 ms (`perf_hooks.monitorEventLoopDelay`), reads it
every 10 s, and logs a warning (`category: "quickdraw.stall"`) when the 99th
percentile delay of that window is above 200 ms, or when one delay in it is
above 1 s, naming the window's slowest methods. `{ thresholdMs, maxMs,
intervalMs, slowest }` change the two thresholds, the window (at least 1 s)
and how many methods it names. A percentile needs repeated stalls: one
300 ms block in a 10 s window is one sample of about 500 and does not move
it, while a single block over `maxMs` warns on its own. On an idle process
the watchdog costs about 0.05% of one CPU.

`./server/otel` does the rest with OpenTelemetry (`@opentelemetry/api` is an
optional peer dependency, and only this entry imports it):
`otelOnCall({ meter })` is an `onCall` handler that records every call, and
`otelTracing({ tracer })` draws each one as a span.

<!-- example: apps/api/src/observability.ts#otel -->

```ts
import { metrics, trace } from "@opentelemetry/api";
import {
  otelOnCall,
  otelOnCollectionRead,
  otelOnFlush,
  otelTracing,
} from "@fitzzero/quickdraw-core/server/otel";

const meter = metrics.getMeter("api");
const tracer = trace.getTracer("api");

export const server = qd.createServer({
  app,
  services,
  db,
  // logs each method's p50 and p95 once a minute
  callStats: true,
  // warns when the event loop's p99 delay passes 200 ms
  stallWatchdog: true,
  // runs each call inside a span, with its queries in it
  tracing: otelTracing({ tracer }),
  onCall: otelOnCall({ meter }),
  // qd:col:sub and qd:col:items are not calls: they have their own hook
  onCollectionRead: otelOnCollectionRead({ meter }),
  // the live updates a call's writes send leave after its reply
  onFlush: otelOnFlush({ meter }),
});
```

| Instrument                      | Kind      | Unit          |
| ------------------------------- | --------- | ------------- |
| `quickdraw.calls`               | counter   | `{call}`      |
| `quickdraw.call.duration`       | histogram | `s`           |
| `quickdraw.call.response.size`  | histogram | `By`          |
| `quickdraw.call.sql_statements` | histogram | `{statement}` |

Every point carries `quickdraw.service`, `quickdraw.method`,
`quickdraw.outcome` (`ok`, `not-modified` or the error code) and
`quickdraw.transport`; a call to a method that does not exist is recorded as
`_unknown`, so no client can add attribute values. With or without them,
calls slower than `slowMs` (default 1 s) or larger than `maxResponseBytes`
(default 1 MiB) log at `warn`. A method that waits on purpose has a `slowMs`
of its own, which counts instead for its calls ([Services](#services)).

`tracing` runs each call inside its span, so whatever the call does lands
inside it: the spans the handler starts, the calls it makes through
`ctx.services`, the live updates its writes send, the requests of an
instrumented `fetch`, and its queries, once the app registers
`@prisma/instrumentation`, which draws them. One trace then shows a call, its
stages and every query it made. A read of a live list gets a span too,
`service.collection.sub` (`.resume`, `.items`).

- A call's span is named `service.method`. It has the attributes above, and
  `quickdraw.request_id`, `quickdraw.queue_ms`, `quickdraw.duration_ms`,
  `quickdraw.response.size`, `quickdraw.sql_statements` and
  `quickdraw.shared`: true for a call that joined another's identical run,
  whose span then holds the queries, if the sampler picked that one.
- It has an event for each stage the call reached (`quickdraw.access`,
  `quickdraw.handler`: the table below), when it entered it, with
  `quickdraw.duration_ms`.
- It ends once the call's live updates were sent. `quickdraw.duration_ms` is
  the time to the reply, as in the log. After a `TIMEOUT` it ends with the
  reply, before the live updates of what the handler still writes, which are
  in the trace all the same. `INTERNAL` and `TIMEOUT` set an error status.
- The call's log entry has `trace_id`, `span_id` and `trace_sampled`, so a
  slow call in the log leads to its trace. With `trace_sampled: false` there is
  none to look up: the sampler left the call out, and the ids only tie its log
  lines together.
- Work that a handler starts and does not wait for stays in that call's trace
  for good: all that a queue does, if the first call starts it.
  `context.with(ROOT_CONTEXT, startQueue)`, from `@opentelemetry/api`, starts it
  outside.

quickdraw starts no OpenTelemetry SDK and picks no sampler: the app does. Its
context manager, which the SDKs for Node register, is what puts one span
inside another. A call the sampler leaves out sets its context all the same,
so its queries follow it and start no traces of their own; that costs a few
microseconds a call, sampled or not. Streams and channels get no span: 20 or
40 a second for every viewer would cost more than they tell. Nor does a
subscription to single rows (`qd:sub`) or to a change topic (`qd:watch`).

`otelOnCall` and `otelOnCollectionRead` also take a `tracer`, and draw their
spans once the work is over, with nothing inside them. Use that or `tracing`:
both together draw every call twice. A tracer that is not OpenTelemetry's
plugs into `tracing` too: `ServerTracing`, from `./server`, is two functions,
`run` and `ids`.

A slow call's message names what took longest,
`cardService.list ok in 1240 ms (handler 1190 ms)`, and every call's record
(`onCall`, and the log entry's fields) has all of it in `stages`, in
milliseconds:

| Stage     | What the call was doing                                                                       |
| --------- | --------------------------------------------------------------------------------------------- |
| `input`   | finding the method, checking the input, then the caller's kind and claims, and building `ctx` |
| `access`  | the access check, its own reads included                                                      |
| `version` | the version check, for a query that has one                                                   |
| `handler` | the handler, or the wait for the identical run it joined (`shared` is true)                   |
| `output`  | checking the handler's result, then leaving out fields this caller may not see                |

With `queueMs`, the wait for a query slot (`queue` in the message), they add
up to `durationMs`. A stage the call did not reach is 0, and one the time
limit stopped it in lasted until its answer. A query cancelled while it
waited for its slot has all of its time in `queueMs`.

The live updates a call's writes send leave after its reply, one batch at a
time for the whole server, so a slow batch holds up everybody's.
`createServer({ onFlush })` (and `createDispatcher`) receives a `FlushRecord`
for each batch once its frames were sent: `requestId`, the `service` and
`method` that wrote (`undefined` for a write outside any call), `rows`,
`waitMs` (behind the batches before it) and `runMs` (reading what changed and
sending every frame). A long `waitMs` points at another batch: the one with
the long `runMs` before it. So a batch whose `runMs` passes `slowMs` logs one
warning (`category: "quickdraw.flush"`), with or without the hook, and the
batches it held up log none.

Live updates also come late when more batches come than can leave, and they
stop when one never ends, because one of its queries hangs for example. While
they leave more than `slowMs` after their write, `waitMs` and `runMs` together,
one warning a minute says so, for as long as it lasts: how late they came, how
many batches, and which one took the longest. A batch that doesn't end is named
within a minute, once another one waits behind it, and once a minute from then
on:

```
Live updates came up to 4900 ms late (214 batches), because they leave one batch at a time. The longest batch: taskService.rename took 90 ms for 1 row
The live updates of taskService.rename took 20000 ms for 1 row so far and have not ended, and 3 batches wait behind them: no live update leaves until they end. Look for a query that hangs
```

The hook may write to the database, in `qd.run` like any job. What it writes
is a batch too: it leaves in its turn, counts in the statistics, and gets the
warning when it is slow. But the hook is not called for it, so one that writes
a row a batch writes one for each batch of the app. There is one exception.
When a handler awaits `qd.run(fn, { detached: true })` and writes nothing else,
the hook runs twice for that one batch: its first write leaves as the
handler's. A hook that writes in `qd.run(fn, { detached: true })` too has no
exception.

Rows that the hook hands to a timer or a queue started elsewhere count as the
app's own, and it hears of them again. Start the timer or the queue in the
hook, and let nothing else use it: the hook hears of nothing that goes through
it, the app's own rows included. What the hook throws, or its promise rejects
with, is logged and ignored. `otelOnFlush({ meter })` records both times:

| Instrument             | Kind      | Unit |
| ---------------------- | --------- | ---- |
| `quickdraw.flush.wait` | histogram | `s`  |
| `quickdraw.flush.run`  | histogram | `s`  |

Their points carry no attribute.

Collection reads (`qd:col:sub` and `qd:col:items`) are not calls, so they
never reach `onCall`. `createServer({ onCollectionRead })` (and
`createDispatcher`) receives a `CollectionReadRecord` for each one once its
reply was sent: `service`, `collection`, `scope`, `kind` (`"sub"`, `"resume"`
for a `since`, `"items"`), `cursor`, `resumed` (answered from the delta
buffer), `outcome`, `durationMs`, `queueMs` (the wait for a slot in the
socket's lane of subscription work), `bytes`, `itemCount` (deltas, for a
resumed read) and, on a page with an index, `indexCount` or
`indexTruncated`. `onCollectionReadStart` receives the same `requestId`
when the read arrives, before it waits, to count reads in flight. `known`
is false when the server serves no such collection: the names come from the
client's frame. What either hook throws, or rejects with, is logged and
ignored.
`otelOnCollectionRead({ meter, tracer })` records them:

| Instrument                           | Kind      | Unit     |
| ------------------------------------ | --------- | -------- |
| `quickdraw.collection.reads`         | counter   | `{read}` |
| `quickdraw.collection.duration`      | histogram | `s`      |
| `quickdraw.collection.response.size` | histogram | `By`     |

Every point carries `quickdraw.service`, `quickdraw.collection` (`_unknown`
when `known` is false), `quickdraw.kind`, `quickdraw.resumed` and
`quickdraw.outcome`, never the scope, which has a value per row. A read's
span carries the scope, the queue wait, the size and the item count. The
scope of a list with `scopeAccess: "self"` is the reader's user id, so those
spans hold user ids.

## API docs from contracts

The `quickdraw-docs` command writes Markdown API docs from the contracts:
one page per service (its `describe`, its entity and field tiers,
projections, methods with their `describe`, kind, default MCP tool name
(`{service}_{method}`: a registry's `name`, `include` and `exclude` options
are not visible to the command), the MCP read-only hint on a query, input
fields and output, with their limits and their own `describe`, collections,
streams, channels and events with their
`describe`, from the schemas' JSON Schema where they have one) and a
`README.md` index that lists each service's `describe`. It reads contracts (and, with `--services`, the
services' definitions), never source code.

```bash
quickdraw-docs packages/shared/src/index.ts --out docs/api           # write the pages
quickdraw-docs packages/shared/src/index.ts --out docs/api --check   # exit 1 when they are stale
quickdraw-docs packages/shared/src/index.ts --services apps/api/src/services/index.ts --out docs/api
```

With `--services <module>` (a module exporting the services, each or in a
list, as the server takes them; importing it must not start the server),
each page also says who may call what, read from the services'
definitions: an "Access" section with the row policy, whether a
service-wide `Admin` grant passes every check, who may watch the change
topic (`watchAccess`) and the field levels; each method's access form, in
words, its `rowless` and its `claims` check; who may open a collection's scope; a channel's
access; a stream's computed seed and when its items are checked. Each
page also gets a "Depends on" section: the other services its
declarations name, and which declaration names each one. A service depends
on another when its row policy `inherit`s from it, it `writes` the model
that service's rows live in, it `affects` that service's rows, one of its
methods, channels or streams takes a `{ scope, of }` form of it, or one of
its collections is anchored on that service's rows. A `writes` model that no
service's rows live in is listed as a model. The index adds a Mermaid
`graph LR` of the same edges, each labelled with how. Only declarations are
read: a handler that reads another service's rows without declaring it adds
nothing. A contract the services module has no service for says so, and a
service without a contract is an error. Pass the same flag to `--check`. The
services module is imported with everything it imports, as the server
loads it: the workspace packages it uses (`@project/db`, `@project/shared`)
load from their built output when their `package.json` points there, so
build them first (`bun run build`, or `turbo run build --filter` for those
packages) in a script that runs the docs on a fresh checkout; the error
says so when a built file is missing. The contracts module, which imports
only the shared package's own sources, needs no build.

The module may export each contract, or a map of them as given to
`createQuickdrawClient`. A TypeScript module loads through Node's type
stripping, or through `tsx` when the project has it installed (for
extensionless imports and `tsconfig` paths, which Node's loader refuses); a
module whose own code throws runs once and its error is reported as is. Pages are only ever replaced
or removed when they start with the generator's marker, and they are laid
out as oxfmt and Prettier format Markdown, so formatting them changes
nothing.

Where the pages live depends on how busy the repository is:

- **Few pull requests at a time:** commit the pages and run `--check` in
  CI next to the lint step.
- **Many at a time** (several agents, each changing methods): a committed
  generated file is a merge conflict in every pair of pull requests that
  touch contracts. Regenerate the pages on each push to the base branch
  instead, with the workflow the `quickdraw-api-docs` skill of
  [`@fitzzero/quickdraw-skills`](https://github.com/fitzzero/quickdraw/tree/main/packages/skills) ships (a job with a
  read-only token generates them, a second job commits them), and never
  commit them by hand.

## Lint rules and agent guidance

[`@fitzzero/quickdraw-lint`](https://github.com/fitzzero/quickdraw/tree/main/packages/lint) is the oxlint plugin and base
config every 5.0 app extends: it reports untracked and foreign writes, nested
and raw SQL writes, hand-sent frames, inline auth guards, unbounded reads,
database calls and emits in loops, layering breaks, bypasses of the typed
client, hand-written copies of kit methods (`prefer-kit`, a warning),
contract members without a `describe` (`require-describe`, a warning), and
every removed 4.x API with its replacement. Each rule supports a baseline,
so an app can adopt it before fixing old code.

The guards follow one order of preference, so an agent moving fast meets a
mistake as early as it can be caught: a type error; then a refusal when the
service is defined (an access form that asks the policy nothing about the
row a method's `id` names, unless it says `rowless: true`); then lint; then a
development warning as it happens (`repeated-call`, `repeated-mutation` and
`repeated-invalidation` name a client loop before the rate limit does).

[`@fitzzero/quickdraw-skills`](https://github.com/fitzzero/quickdraw/tree/main/packages/skills) ships agent rules, skills
and a hook for quickdraw apps and links them into `.claude/` with
`quickdraw-skills link`, so every app's agents read the same, current
guidance:

```jsonc
// package.json
{
  "scripts": {
    "prepare": "quickdraw-skills link",
  },
}
```

## Upgrading

`quickdraw-codemod upgrade` moves an app from one 5.x version to another. It sets
the version in every `package.json`, installs it, links the skills and generates
the API docs again. Then it prints what an app may have to do for the versions in
between, but only what touches this one, with file and line:

```bash
bunx @fitzzero/quickdraw-codemod@latest upgrade .
```

`--dry-run` shows all of it first and writes nothing. A patch release changes
nothing for an app. What a minor changes stands under "Behavior changes" in the
[changelog](https://github.com/fitzzero/quickdraw/blob/main/CHANGELOG.md). The command's options and exit codes are in
[its README](https://github.com/fitzzero/quickdraw/blob/main/packages/codemod/README.md).

An app can also get every release as a pull request, with the upgrade already done,
from a workflow that runs once a day. The `quickdraw-upgrade` skill of
[`@fitzzero/quickdraw-skills`](https://github.com/fitzzero/quickdraw/tree/main/packages/skills) says how to install it, and what to do
when such a pull request leaves something by hand.

## Migrating from 4.x

[`@fitzzero/quickdraw-codemod`](https://github.com/fitzzero/quickdraw/tree/main/packages/codemod) moves a 4.x app to 5.0:
contracts from the method maps, `defineService` from the service classes,
the typed client for the hooks, and a report of everything left to decide.
[`MIGRATION.md`](https://github.com/fitzzero/quickdraw/blob/main/MIGRATION.md) explains each step, the access mapping and
the defaults that changed; [`UPGRADE-PROMPT.md`](https://github.com/fitzzero/quickdraw/blob/main/UPGRADE-PROMPT.md) is the
procedure for an agent. Both ship with the codemod, at
`node_modules/@fitzzero/quickdraw-codemod/MIGRATION.md` and
`node_modules/@fitzzero/quickdraw-codemod/UPGRADE-PROMPT.md`.

```bash
bunx @fitzzero/quickdraw-codemod v5 .
```

## Package exports

| Export              | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.`                 | `defineContract`, `query`, `mutation`, `nullable`, `listOf`, `via`, the kits' contract halves, inference types, `QuickdrawError`, error codes, `ACCESS_LEVELS` and `isAccessLevel`, protocol types, room and topic names, `consoleLogger` and `createConsoleLogger`, the types `Tracked` and `TrackedTransaction`                                                                                                                                                        |
| `./server`          | `initQuickdraw`, `createServer`, `createDispatcher`, `createHttpRouter`, policies, `custom`, the kits' handlers, `requireRow`, `nextOrdinal`, `storageOf`, dev warnings, the Redis adapter, the socket rate limiter, env and encryption helpers                                                                                                                                                                                                                          |
| `./server/app`      | `defineApp`, `startMcp`: a server in one file; `createServerLogger`, and for routes of the app's own `validateRequest` and `rawBodyOf`; `apiUrl`, `allowedOriginsFromEnv` and other settings                                                                                                                                                                                                                                                                             |
| `./server/auth`     | `createAuthRoutes`, `socketAuth`, `bearerAuth`, `requireSession` and `sessionOf`, `optionalSession` and `optionalSessionOf`, providers (`google`, `discord`, `github`, `mock`, `guest`), people in the app's own tables (`upsertOAuthUser`, `prismaSessions`, `createGrantsLoader`, `withFreeName`), `issueSession`, `liveSession`, JWT, cookie and origin helpers                                                                                                       |
| `./server/express`  | Express rate limits: `createAuthLimiter`, `createAuthStatusLimiter`, `createCallLimiter`, `createPublicApiLimiter`, `createWebhookLimiter`                                                                                                                                                                                                                                                                                                                               |
| `./server/mcp`      | `createMcpRegistry`, `describeTools`, `createMcpStdioServer`, `createMcpHttpRouter`, `bootstrapMcpServer`                                                                                                                                                                                                                                                                                                                                                                |
| `./server/otel`     | `otelOnCall`, `otelOnCollectionRead`, `otelOnFlush`, `otelTracing`                                                                                                                                                                                                                                                                                                                                                                                                       |
| `./prisma`          | `trackPrisma`, `isUnknownOutcome`, `isTaken`, `storageOf`, the types `Tracked` and `TrackedTransaction`                                                                                                                                                                                                                                                                                                                                                                  |
| `./prisma/postgres` | `openDatabase`: an app's PostgreSQL, tracked and not, on a line that never waits for ever                                                                                                                                                                                                                                                                                                                                                                                |
| `./client`          | `createQuickdrawClient`, `QuickdrawProvider`, `useQuickdraw`, `usePresence`, `useJoin`, `useAdminServices`, `adminOf`, `placeholderFromSession`, `usePush`, `liveDataOf`, the coordinator; everything in `./client/core`                                                                                                                                                                                                                                                 |
| `./client/core`     | without React or TanStack: `createQuickdrawConnection`, `callMethod`, `callData`, `whyOf`, `newId`, `whoIsHere`, auth helpers (`waysToSignIn`, `signInUrl` and more), notifications (`pushOf`, `registerServiceWorker` and more), peer links, host mode, a live store (`liveStoreOf`, `mutationOf`, `holdEntity`, `holdEntities`, `holdQuery`, `holdSearch`, `holdAdminServices`, `adminScreenOf`, `holdJoin`, `channelOf`, `onEvent` and more); everything in `./utils` |
| `./utils`           | `createServerCaller`, cache keys (`methodKey`, `entityKey`, `collectionKey`), formatting, navigation, `parseJWTPayload`, `safeImageUrl`                                                                                                                                                                                                                                                                                                                                  |
| `./page`            | what a contract is made with in a page: `forPages` writes this import, and nobody else                                                                                                                                                                                                                                                                                                                                                                                   |
| `./bundler`         | for an app's build: `forPages.esbuild()` gives each page only the client functions it uses, and with `contracts`, as `forPages.vite` does, only what the client reads of a contract; `pushWorkerScript()` is the [push kit](#push-kit)'s service worker                                                                                                                                                                                                                  |
| `./parser`          | the JSON-only Socket.IO parser                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `./testing`         | `createTestApp`, `testServer`, `describeAccessMatrix`, `snapshotAccessMatrix`, `expectBudget`, `createRecordingSink`, `DevWarningError`                                                                                                                                                                                                                                                                                                                                  |
| `./testing/client`  | `renderWithQuickdraw`, and everything in `./testing/mock`                                                                                                                                                                                                                                                                                                                                                                                                                |
| `./testing/mock`    | `createMockClient` alone, without Testing Library: for browser bundles such as Storybook                                                                                                                                                                                                                                                                                                                                                                                 |
| `./testing/prisma`  | `testDatabase`: a database for each test worker, on PostgreSQL or PGlite, and its pieces                                                                                                                                                                                                                                                                                                                                                                                 |
| `./testing/browser` | `browserTests`, `test`, `expect`: an app in a real browser, with a server and a database for each worker; `browserTest`, `BrowserServer`, `webUrl`, `runWatched`                                                                                                                                                                                                                                                                                                         |

[Clients](https://github.com/fitzzero/quickdraw/blob/main/docs/clients.md#pages-that-only-load-what-they-use) says which
builds need `./bundler`.

The package also ships two commands, `quickdraw-docs`
([API docs from contracts](#api-docs-from-contracts)) and `quickdraw-stats`
([Observability](#observability)).

## Developing this repository

A bun workspace with turbo: `packages/core` (this package), `packages/lint`,
`packages/skills` and `packages/codemod`. See
[CONTRIBUTING.md](https://github.com/fitzzero/quickdraw/blob/main/CONTRIBUTING.md).

```bash
bun install
bun run build && bun run typecheck && bun run lint && bun run test
bun run format:check
```

The README's examples live in `packages/core/test/readme/`: edit them there,
then run `bun run readme:sync` in `packages/core` to copy them in here.

## License

MIT
