# @fitzzero/quickdraw-codemod

Moves a quickdraw app to a newer version. `upgrade` takes an app from one 5.x
version to another, and [`v5`](#v5-from-4x-to-50) takes a 4.x app to 5.0.

## `upgrade`: from one 5.x version to another

```bash
bunx @fitzzero/quickdraw-codemod@latest upgrade . --dry-run   # what it would change
bunx @fitzzero/quickdraw-codemod@latest upgrade .
```

Run it from the app's repository root, on a clean working tree (files that git
doesn't have are no obstacle). It needs bun, and an app with a `bun.lock`, which
says what version the app has. In this order it:

1. **Sets the new version in every `package.json`**: the root's and those of all
   its `workspaces`, in dependencies, `overrides` and catalogs. `^`, `~` and an
   exact version keep their form. A range of another form (`>=5.1.0`) stays as it
   is.
2. **Installs it** with `bun install --ignore-scripts`, so no script of a package
   runs, and links the skills (`quickdraw-skills link`). When the install fails,
   the manifests and `bun.lock` are put back as they were. `node_modules` can hold
   the new version until the next `bun install`. npm names a new version some
   minutes before it has all of its files. The command says so when that is why,
   and a later run works.
3. **Makes the edits that an upgrade note can make safely**, and formats them with
   the app's formatter.
4. **Runs the app's `docs:generate`**, when the root `package.json` has that
   script.
5. **Prints what is left to do by hand**, with file and line, as Markdown that a
   pull request can take as it is.

An upgrade note is a change in a release that an app may have to follow. The
command knows the notes of every release up to its own version, so run it at the
version you want (`@latest`). It refuses to go further than that. It shows only the
notes that came after the app's version and that touch this app. It never writes
what decides who may do what: such a note is always left to you. A change that no
code can show is only in the
[changelog](https://github.com/fitzzero/quickdraw/blob/main/CHANGELOG.md).

A patch that the app made of a quickdraw package (`bun patch`) is on the list in
every upgrade. bun binds it to the version it was made for and leaves it out for the
new one, often without a word.

| Option            | What it does                                                                  |
| ----------------- | ----------------------------------------------------------------------------- |
| `--to <version>`  | The version, `latest` or `next`. The default is `latest`                      |
| `--from <folder>` | Take the packed packages in this folder instead of npm's                      |
| `--check`         | Write nothing; print the notes that touch the app                             |
| `--dry-run`       | Write nothing; print them, and what would change                              |
| `--heap <MiB>`    | The heap for a large app, see [Memory on a large app](#memory-on-a-large-app) |

| Exit code | What it means                                                                                                             |
| --------- | ------------------------------------------------------------------------------------------------------------------------- |
| 0         | Nothing is left to do                                                                                                     |
| 3         | Something is left by hand: a note, a patch of the app's own, or a command after the install that failed (`docs:generate`) |
| 1         | It refused, or the install failed: the manifests and `bun.lock` are as they were                                          |
| 2         | Wrong usage                                                                                                               |

It refuses a working tree with changes, an app below 5.0.0 (run `v5` first) and a
version older than the app's.

**To try a version that isn't released yet**, pack the packages and name the folder.
Run the codemod of the same checkout, because only that one knows its notes:

```bash
bash scripts/pack-packages.sh . ../tarballs   # in a checkout of quickdraw
node ../quickdraw/packages/codemod/bin/cli.mjs upgrade . --from ../tarballs   # in the app
```

`git checkout .` and `bun install` in the app take it back.

## `v5`: from 4.x to 5.0

Moves a quickdraw 4.x app to 5.0: contracts in the shared package, services
as `qd.defineService(...)`, the web app's hooks on the typed client. It does
the mechanical part, never changes who may call a method, and marks
everything that needs a decision. The guide to the rest is
[`MIGRATION.md`](MIGRATION.md), and the procedure for an agent
[`UPGRADE-PROMPT.md`](UPGRADE-PROMPT.md), both shipped beside it.

```bash
bunx @fitzzero/quickdraw-codemod v5 . --dry-run   # what it would change
bunx @fitzzero/quickdraw-codemod v5 .
```

Run it from the app's repository root, on a clean working tree, after
upgrading `@fitzzero/quickdraw-core` to 5.0. It formats what it writes with
the app's formatter (oxfmt, prettier or Biome, when the root `package.json`
has it and it is installed), so the output passes the app's format check as
written. Files the formatter's config ignores (an app that ignores Markdown
ignores the report) are left as written. When the formatter fails, the
codemod prints its exit code, the formatter's own error and the files it
left unformatted.

It expects the quickdraw template's layout; the options move each part:

| Option                | Default                                       |
| --------------------- | --------------------------------------------- |
| `--shared <dir>`      | `packages/shared`                             |
| `--api <dir>`         | `apps/api`                                    |
| `--web <dir>`         | `apps/web`                                    |
| `--db-package <name>` | `packages/db`'s name                          |
| `--dry-run`           | write nothing; list the files it would change |
| `--heap <MiB>`        | over 1,500 files: 75% of memory, ≤ 16384 MiB  |

### What it does

- **Contracts.** One `defineContract("<serviceName>", { ... })` per 4.x
  service in `packages/shared/src/contracts/`, from the service's method map
  and `defineMethod` calls. Each method's `input` is the schema its
  `defineMethod` validated with, moved into the shared package with the
  helpers it needs (or `todoSchema<Payload>({ keys })` when it had none,
  with the payload type's top-level keys, so `defineService`'s rowless check
  sees an `id` among them); its output
  is `"entity"` when the 4.x response was the service's DTO (or
  `todoSchema<Response>()`); its kind is `query` when its name starts with
  get, list, search, find or count, or the web app reads it with
  `useServiceQuery`. A type the method map wrote inline, as
  `import("./x.js").T`, keeps that form, its path written from the contract
  file. Same-named schemas of several method modules are written once when
  they are the same code and renamed `<name>Of<Module>` when not, and a
  schema passed by an import or re-export alias is written by its declared
  name. Service names are kept exactly.
- **Services.** Each `BaseService` (or `BaseRpcService`) class becomes
  `qd.defineService(contract, { model, access, methods })` in its own file.
  Handler bodies are kept, with `({ input, ctx, db })` for
  `(payload, ctx)`, `ctx.principal.userId` for `ctx.userId` and the tracked
  `db` for the Prisma field. Helper methods and getters become module
  functions (a getter's reads call it), and a field holding a function a
  `const` of it, unless the service replaces it: then it is a field like
  the others. Fields become module bindings with their initializers, marked
  (`let` for one the service writes after its initializer), and the
  constructor's other code, the values it gave fields included, an
  exported `setUp<Service>(...)` taking the constructor's parameters it
  uses, marked; only the Prisma client's field and a field holding another
  service go. A binding outside the class that would shadow a member
  hoisted beside it becomes `<name>Impl`. A call of the 4.x base class
  (`super.x(...)`) is dropped under a marker that names it: `super` outside a
  class does not parse. A `DTO | null` mutation of one row answers
  `"entity"`, marked (a tracked write throws `NOT_FOUND` rather than
  answering null, and only `"entity"` is optimistic by default). In a file
  whose helpers use the tracked `db`, handlers use that one rather than
  shadow it. A split service's method modules export typed method objects,
  whether their parameter is the class or a port of it, read from the
  source: `Pick`, `Omit`, `Partial`, `Readonly` or `Required` of the class
  or of `BaseService<...>` over its method map, through type aliases,
  interfaces, type parameters and intersections. The port type is marked.
  Each method object takes its method's name: where its module or the
  service file binds the name already, a local helper becomes
  `<name>Body`, an import `<name> as <name>Impl` and a binding inside a
  function `<name>Impl`, with every use; a helper the module exports, or a
  declaration of the service file, keeps its name, and the object is
  written or imported as `<name>Method` (`methods: { name: nameMethod }`).
  A service class's member of a module method's name is hoisted as
  `<name>Of<Class>`. A `defineMethod` call tied to no service is named at
  its file and line in the contract's marker for the method map's
  unimplemented methods. A function that only calls the modules' register
  functions, or other such functions (an aggregator, such as
  `defineQueryMethods(service) { defineGetTarget(service); ... }`), is
  removed with its calls, and so is a file it leaves empty that nothing
  imports; the summary counts the removed aggregators. One that does more
  (a condition, logging, another call) stays under a `[this]` marker that
  names the calls the codemod removed from it, and a register function
  loses its calls of the others the same way.
- **Which class.** A service is read from one class nothing extends, outside
  test code (`__tests__`, `testing`, `*.test.ts(x)`, `*.spec.ts(x)`): of
  several with one service name, the class `registerService` instantiates,
  else the one named after the service; the others are marked `[service]`.
  Test code's 4.x service classes are marked `[service]` and hide nothing;
  its uses of the services are rewritten. A contract whose class implements
  none of its method map is marked `[service]` and named on stderr.
- **Access.** Each method gets the 5.0 form that admits exactly the callers
  4.x admitted:

  | 4.x                                        | 5.0                                  |
  | ------------------------------------------ | ------------------------------------ |
  | `"Public"`                                 | `"public"`                           |
  | any level, with a row id                   | `{ service: L, entry: L, id }`       |
  | `"Read"` without a row id                  | `"authenticated"`, marked for review |
  | `"Moderate"` or `"Admin"` without a row id | `{ service: L }`                     |

  A row id is `resolveEntryId`, or a payload with `id`, which 4.x read
  implicitly. The service's policy is `jsonAcl("acl")` where 4.x set
  `hasEntryACL: true`, with one difference from 4.x, marked once per
  service: a user with several entries in a row's list gets the highest of
  their levels, where 4.x took the first.

- **The web app.** `useService`, `useServiceQuery`, `useSubscription` and
  `useCollection` become `qd.<service>.<member>` hooks, through the app's
  typed wrappers too, which are deleted once nothing calls them, with a file
  of types only they imported. A local type only a rewritten call's type
  arguments named goes, a one-argument `UseCollectionResult<Item>` gets
  5.0's second argument, and an import left holding only types becomes
  `import type`.
- **Other uses of a service class.** An import of `ChatService` becomes one
  of the service object `chatService`, `new ChatService(prisma)` becomes
  `chatService` (marked) and the class as a type `typeof chatService`. A
  file that already binds that name (a local `const chatService = new
ChatService(prisma)`, a parameter `pushService: PushService`) imports the
  object under an alias (`chatService as chatServiceDef`), so no output
  refers to itself.
- **Writers that take the Prisma client.** A module function with a
  parameter typed `PrismaClient` (or `Prisma.TransactionClient`) that
  writes through it, or hands it to one that does, gets that type wrapped
  once every caller the run sees gives it the tracked client:
  `Tracked<PrismaClient>`, or `TrackedTransaction<...>` when a caller gives
  it a transaction's `tx` or its 4.x type took one, imported from
  `@fitzzero/quickdraw-core/prisma`. The tracked client is a handler's
  `db`, the tracked `db` (where 4.x passed `this.prisma`), a client typed
  with one of those types, a transaction on one, or the parameter of
  another writer typed here. A writer a caller gives anything else keeps
  its type, and so do one nothing in the run calls (an exported job's
  helper: its callers are not the run's to vouch for), one passed around
  rather than called, and one that only reads. Lint's `no-untracked-write`
  reads the new type whatever the parameter's name; the summary counts the
  writers typed.
- **Every workspace package that depends on quickdraw** (the root
  `package.json`'s `workspaces`), not only shared, api and web: the
  database package's test helpers, say. An entry point that only moved is
  rewritten there and everywhere (`@fitzzero/quickdraw-core/server/testing/prisma`
  becomes `@fitzzero/quickdraw-core/testing/prisma`, with the same
  functions); the rest of the 4.x API there is marked.
- **New files**: the tracked `db`, `initQuickdraw` (with `AppTypes`,
  `MethodOf` and `PublicMethodOf`) and the web app's typed client.
- **Template carve-outs.** A service whose 4.x code sat between a
  carve-out's comments (`quickdraw-game:start`, `quickdraw-game:end`, around
  its `ServiceMethodsMap` entry) keeps them in `contracts/index.ts`, and its
  new contract file carries a `[carve-out]` marker, so the report lists it
  for the fork script that deletes the carve-out's files. An entity key the
  DTO declares inside a carve-out keeps its comments in the contract.

### What it leaves

Wherever a person has to decide, a marker on its own line above the code
says what to do:

```ts
// quickdraw-migrate: review [emit] hand emit: 5.0 sends entity frames from tracked writes; delete this once the write goes through db
this.emitUpdate(input.id, updated);
```

`quickdraw-migration-report.md`, at the repository root, lists every marker
with its file and line (in the formatted file), grouped by kind: the contracts' placeholders and
method kinds, the access forms to decide, access overrides to turn into a
policy, `toDto` and protected fields, collections to declare, hand emits,
`this.create/update/delete` calls, raw SQL writes, lifecycle hooks,
`installAdminMethods`, instance state, client hook options, a hook's
`error` read as the 4.x message string (`error.includes(...)`: it is a
`QuickdrawError` now), every use of a 4.x service instance's members
(`pushService.resubscribe(...)`, `gameService.sim`, found by type; the
service object has none), a dynamic `import()` of a service class and the
`new` that follows it, and the 4.x APIs left (the server set-up, room
events). The report is read back from the markers, so it always matches the
code. A dry run lists the report with the files it would change: `A` when
the run would create it.

Running the codemod again changes nothing at all: delete each marker once
its item is done, run it again, and the report lists what remains. Lint
(`@fitzzero/quickdraw-lint`'s `no-v4-api` and `no-todo-schema`) and the
typecheck report the same work; adopt lint on the output with
`quickdraw-lint baseline` and lint with `quickdraw-lint check`, since the
4.x code it keeps for review breaks rules (unused functions) until its
markers are done.

## Memory on a large app

Both transforms hold the whole app in one TypeScript program, which needs more
than Node's default heap on a large app. With more than 1,500 source files (the
`.ts` and `.tsx` files they read, outside `node_modules`, `dist`, `generated`
and other build output), the command starts itself again in a Node with a larger
heap: three quarters of the memory it may use (the container's limit, else the
machine's), at most 16384 MiB. It says so first:
`quickdraw-codemod: 4270 source files: running with a 10752 MiB heap (--heap to change)`.
Pass `--heap <MiB>` to choose the heap on any app, for example on a machine
shared with other work. A heap you give Node yourself
(`NODE_OPTIONS=--max-old-space-size=...`) is kept, and under `bun --bun`,
which ignores V8's heap flags, nothing changes. When the system stops the
run (SIGKILL), the machine most likely ran out of memory: pass a smaller
`--heap`. When it runs out of heap, pass a larger one.

## Development

`src/upgrade/` is `upgrade`, and `src/upgrade/notes.ts` says what an upgrade note
is and lists them all, each with a file in `src/upgrade/notes`. A note doesn't name
its version. Its entry in the repository's `CHANGELOG.md` ends with `(note: <id>)`,
the heading above that entry is the version, and the build writes both into
`dist/note-versions.json`. The repository's `docs/releasing.md` says how to write one.

The tests run the command on a 5.x app that has a place of each note
(`test/fixtures/v5-app`), and on the same app with the work done
(`test/fixtures/v5-app.done`, the files that changed). They bring a small `npm` and
`bun` of their own (`test/fakes`), so they never reach the network.
`node scripts/try-history.mjs` does: it runs the notes on the template as it was at
5.0.0, and compares what they find with what that upgrade took. CI's `template` job
runs the packed command on today's template.

The tests of `v5` run the codemod on a 4.1 app laid out like the template
(`test/fixtures/v4-app`, modeled on quickdraw-chat; it typechecks against
the published 4.1.0) and check that the output matches the committed
snapshot (`test/fixtures/v4-app.expected`; `bun run test -u` rewrites it),
that every file it writes parses and puts its markers on lines of their
own, that it typechecks against the built 5.0 core and passes the 5.0 lint
rules apart from what its markers cover, that the report lists every item
of the fixture at its file and line, and that a second run changes nothing
(`test/format.test.ts` runs it with the app's formatter installed, too).
`MIGRATION.md` and `UPGRADE-PROMPT.md` are copies of the repository's, with
their links pointing at GitHub (written by `bun run readme:sync` in
`packages/core`); the guide's appendix of removed names comes from `bun run
guide:sync`.
