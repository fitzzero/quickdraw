# quickdraw-core — Project Context

`@fitzzero/quickdraw-core` is an npm package providing typed real-time
fullstack services: contracts (`defineContract`), services
(`qd.defineService`) with declared access and row policies, tracked Prisma
writes that drive live entities, collections and change topics, kits
(read/write, search, sharing, admin, presence and streams, auth routes, push),
Socket.IO, HTTP, MCP and in-process transports, and a typed React client over
TanStack Query. The reference consumer is the template,
`fitzzero/quickdraw-starter`, migrated to 5.0 on the release candidates. It was
`quickdraw-chat` until 29 December 2026: the CHANGELOG, the RFCs and the source
comments that cite its migration and review keep that name.

## Branches and design

`dev` is the integration branch; a release merges it into `main`. 4.x lives
on `release/4.x` (4.1.1 is `daf3d48`): 4.x hotfixes are cut from there, and
source comments cite 4.1's code as 4.1 `src/<path>:<line>`, a line of that
tree. `docs/rfcs/0003-v5.md` is the 5.0 design, and
`docs/rfcs/0003-v5-audit.md` is the audit and rationale behind it. Where a
card's plan and the RFC disagree, follow the RFC and say so in the PR.

## Layout

A bun workspace monorepo driven by turbo (`turbo.json`). Packages per
`docs/rfcs/0003-v5.md` section 1:

```
packages/
├── core/        # @fitzzero/quickdraw-core — the framework (5.0)
│   ├── src/         # 5.0 sources; built by tsup → dist/ (one entry per export,
│   │                #   plus src/cli/quickdraw-docs.ts and quickdraw-stats.ts, the two bins;
│   │                #   src/cli/quickdraw-protocol.ts writes docs/protocol-v5.md, not built)
│   └── test/        # e2e suite (test/e2e, fixture app test/fixtures/app.ts),
│                    #   PGlite test schema (test/prisma), README examples (test/readme)
├── lint/        # @fitzzero/quickdraw-lint — oxlint plugin (plugin/, .mjs shipped
│                #   verbatim), oxlint.base.jsonc + oxlint.template.jsonc, `quickdraw-lint`,
│                #   and `quickdraw-audit`, the dependency audit (`auditIgnore` in an app's
│                #   root package.json)
├── skills/      # @fitzzero/quickdraw-skills — agent rules (rules/*.md), skills
│                #   (skills/*/SKILL.md), hooks (hooks/*.mjs) and the
│                #   `quickdraw-skills link` bin (bin/cli.mjs)
└── codemod/     # @fitzzero/quickdraw-codemod — the `quickdraw-codemod` bin (ts-morph, src/
                 #   built by tsup → dist/): `upgrade` moves an app between 5.x versions
                 #   (src/upgrade, with one file for each upgrade note in src/upgrade/notes;
                 #   its tests run it on test/fixtures/v5-app, and on the same app with the
                 #   work done, v5-app.done, with the fake npm and bun of test/fakes;
                 #   scripts/try-history.mjs runs the notes on the template's past)
                 #   and `v5` a 4.x app to 5.0; that one's tests run it
                 #   on a 4.1 fixture app (test/fixtures/v4-app, snapshot in v4-app.expected)
                 #   and typecheck the guide's 4.x examples (test/guide-v4) against 4.1.0
examples/godot/  # the GDScript reference client for protocol v5 (private workspace, never
                 #   published): addons/quickdraw/quickdraw_client.gd, its Node wire test
                 #   (`test`) and its Godot check (`check:godot`, CI's godot job)
bench/           # load harness (private workspace) + bench/apps/* + committed baselines;
                 #   a release tool, not a CI gate (bench/README.md, docs/benchmarks.md);
                 #   bench/micro/ has the small scripts a card's performance gate names,
                 #   which run core from another commit beside today's (`--base`)
docs/rfcs/       # design records; 0003-v5.md is the 5.0 design
docs/protocol-v5.md  # the wire specification for non-JS clients, generated from
                 #   packages/core/src/protocol/envelope.ts (`bun run protocol:sync` in
                 #   packages/core; never edited by hand); docs/clients.md, the ways in
README.md        # the core package's README (5.0); its code examples are copies
                 #   of packages/core/test/readme (see "README examples" below);
                 #   packages/core/README.md and each package's LICENSE are copies
MIGRATION.md     # the 4.x→5.0 guide; examples copied the same way (5.0 from
                 #   test/readme, 4.x from packages/codemod/test/guide-v4); its
                 #   removed-names appendix comes from `bun run guide:sync` in
                 #   packages/codemod; packages/codemod/MIGRATION.md is a copy
UPGRADE-PROMPT.md  # the 5.0 upgrade procedure for agents (codemod, report, order)
tsconfig.base.json  # shared compiler flags; each package's tsconfig.json extends it
```

Each package's export map lives in its own `package.json`. Core's has `.`
(contracts, kits' contract halves, errors, protocol types; browser-safe and
dependency-free), `./server`, `./server/app` (`defineApp`, `startMcp`: an app's server in
one file, the only entry that loads Express itself; nothing else in core imports
`src/server/app`, except that `./testing`'s `testServer` reads its `app.ts`, which has no
imports but types, and its `managedSignIn.ts`, which loads no Express), `./server/auth`
(the auth routes, and who signs in over an app's `User`, `Account` and `Session`: what
those tables need is one list, `src/server/auth/tables.ts`, which the types, the check
before a server starts and the README's table of columns follow), `./server/express`,
`./server/mcp`, `./server/otel`, `./prisma`, `./prisma/postgres` (`openDatabase`, the
only entry that loads `pg` and Prisma's adapter), `./client` (opens with
`"use client"`), `./client/core` (the client without React or TanStack:
the connection, calls, auth helpers, the switch for notifications, peer links and
host mode, the live store (`liveStoreOf`, `holdEntity`, `holdCollection`, `holdStream`), plus
`./utils`; `./client` re-exports it), `./utils` (isomorphic:
`createServerCaller`, cache keys, formatting), `./bundler` (`forPages`, for an
app's build in Node: plugins that give each page only the client functions it
uses, and only what the client reads of a contract; `pushWorkerScript`, the push kit's
service worker as text), `./page` (what such a cut
contract is made with; only `forPages` imports it), `./parser` (the JSON-only Socket.IO parser, kept out of the root), `./testing`, `./testing/client`,
`./testing/mock`, `./testing/prisma` and `./testing/browser` (an app in a real browser:
`browserTests`, Playwright's config in one call, `test`, and `runWatched` for a script that
builds and then tests; the only entry that loads Playwright,
and in its sources only `index.ts` and `fixtures.ts` do, since vitest's `expect` and
Playwright's can't be in one process: `index.test.ts` runs `playwright test` over
`test/browser`, its tests with a page only where Chromium is installed, which CI lacks), with one tsup entry per export and
shared chunks (`splitting`), an entry for each file that `src/client/core.ts`
names (so a bundler can split an app between them; no exports), the root's file
for a page (`src/index.browser.ts`, the `"browser"` condition: the same names,
contracts without checks and kit schemas), plus the
`quickdraw-docs` and `quickdraw-stats` bins (`src/cli/`).
`packages/core/scripts/dist-smoke.mjs` checks the built output, including
the `"use client"` that must open `dist/client/index.js`, and that
`./client/core` reaches no React or TanStack Query in its code or its
declarations (it also runs `scripts/client-core-smoke.mjs`, which calls a
built server through it with both refused).
`packages/core/scripts/page-size.mjs` bundles small pages with the built
package and fails when one is over its limit or has another page's code, and does the same
for what contracts add to a page; CI runs both. What the client reads of a
contract is one list, `src/contract/facts.ts`: a new fact goes there, into
`src/contract/page/definers.ts` when a kit has it, and out of what
`src/bundler/cut.ts` cuts.
Tests sit next to sources (`*.test.ts(x)`) and are typechecked. Core's vitest
config has seven projects: `node` (`*.test.ts`), `client-core`
(`test/client-core`, run with React and TanStack Query refused), `dom`
(`*.test.tsx`, jsdom), `client-core-page` and `dom-page` (the client's tests
against a server once more, with contracts cut as a page gets them:
`test/fixtures/forPages.ts`), `readme` (the README app's component tests,
`test/readme/apps/web`) and `types` (`*.test-d.ts`).

### README examples

Every TypeScript block in `README.md` and in the
`quickdraw-new-service` skill is a copy of a file (or a `// #region <name>`
of one) under `packages/core/test/readme/`, a small app in the template's
layout that `bun run typecheck` compiles through
`packages/core/test/readme/tsconfig.json` (it maps the package's own name to
`src/`, `@project/db` to a client over the test schema). A block follows a
`<!-- example: <file>[#region] -->` marker. Edit the source file, then run
`bun run readme:sync` in `packages/core` and `bun run format`;
`test/readme/readme.test.ts` fails on a stale copy or an unmarked
TypeScript block. Of the example app Vitest runs the component tests and
`apps/api/src/app.test.ts`, its whole server through `testServer`. The same
command writes the copies the packages ship (`npm pack` adds a package's
own README.md and LICENSE): `packages/core/README.md` (the root README with
its relative links made relative to `packages/core`) and the `LICENSE` of
core, lint and skills (`test/readme/packageFiles.ts`); the test checks them
too, so run it after any README change.

## Commands (bun, never npm/pnpm)

Run from the repo root; turbo fans out to the packages that define the script.

```bash
bun install            # workspace install; `prepare` runs husky, conveyor-skills link
                       #   and quickdraw-skills link
bun run build          # turbo: tsup → packages/core/dist/ (ESM + d.ts + sourcemaps)
bun run typecheck      # turbo: tsgo --noEmit per package (core: src + tests, then test/readme)
bun run lint           # turbo: oxlint -c ../../.oxlintrc.json per package (core: src test)
bun run test           # turbo: vitest run per package; node --test for packages/skills
                       #   (the two-node cluster suite is separate: `bun run test:cluster` in
                       #   packages/core, QD_CLUSTER=1, Valkey from test/cluster/docker-compose.yml)
bun run format         # oxfmt --write . (repo-wide, not through turbo)
bun run format:check   # oxfmt --check . (repo-wide)
```

In `packages/core`: `bun run readme:sync` (README examples, above),
`bun run protocol:sync` (rewrites `docs/protocol-v5.md` from the protocol's
sources; `protocol:check` fails when it is stale, and a test does too) and
`bun run db:generate` (the gitignored test Prisma client; turbo runs it before
typecheck and test). `quickdraw-skills link --check --strict` (from the root) checks
the committed `.claude/` links; CI runs it. In `examples/godot`:
`bun run check:godot` runs the GDScript client in Godot 4 (on the PATH, or
`GODOT`) against a real server, after `bun run build`.

Husky hooks: pre-commit runs `bun run format:check`; pre-push runs
`bun run typecheck && bun run lint`. Node 24 (`.nvmrc`, `engines`).
CI (`.github/workflows/ci.yml`) runs the `quickdraw-skills link --check --strict`,
`protocol:check` (in `packages/core`), lint, format:check, typecheck, build
(plus the dist smoke test, the page size check, publint and arethetypeswrong), test and a secret
scan on every pull request, whatever its base branch, and on pushes to `main`
and `dev`. Two more jobs are path-gated on pull requests (a `*-changes` job
decides; on pushes they always run, and a skipped one counts as passed): the
`godot` job runs `check:godot` with the official Godot build when a pull
request touches `examples/godot`, core's protocol, realtime, transport or
testing code, its client's peer links or host mode (`src/client/peer`,
`src/client/host`), `docs/protocol-v5.md`, the dependencies or the workflow; the
`cluster` job runs `test:cluster` behind a Valkey service when it touches
core's sources or tests, its vitest config or manifest, the lockfile, the
root `package.json` or `tsconfig.base.json`, or the workflow.

A third one, the `template` job, tries a change to shipped source on an app, on
pull requests and on pushes to `dev`: it installs the packed packages in a clone
of `fitzzero/quickdraw-starter` (its `dev`), with the packed `quickdraw-codemod
upgrade`, and runs the template's own checks. It
fails when one of them passes with the base commit and not with the change,
unless the change adds an entry under `### Behavior changes` or
`### Breaking changes`, and `upgrade` lists a place in the template that it doesn't
list with the base (`docs/releasing.md`, "Trying a change on the template").

`.github/workflows/upgrade-app.yml` is no part of this CI: apps call it once a day at
`@main` to get a release as a pull request. Its jobs are `scripts/upgrade-app*.sh`
(tested by `scripts/upgrade-app.test.sh`, in the `test` job), and
`packages/skills/test/upgrade-app.test.mjs` holds the file to its rule: a job that runs
code of packages can't write, and one that writes runs none
(`docs/releasing.md`, "From a release to the apps").

`.github/workflows/app-ci.yml` (an app's whole CI) and `app-advisories.yml` (its daily
look for advisories) are no part of this CI either: apps call them at `@main`, the
template at `@dev`. Their scripts are `scripts/app-ci.mjs`, `scripts/app-advisories.sh`
and `quickdraw-audit`, and `packages/skills/test/app-ci*.test.mjs` test them and hold
both files to their rules: every job of the first only reads, and the second, which
writes issues, installs nothing. Their job names are in apps' branch protection, so
don't rename one (`docs/releasing.md`, "An app's own checks").

## Linting

`packages/lint/oxlint.base.jsonc` is the framework's shipped lint baseline —
consumers extend it from `node_modules/@fitzzero/quickdraw-lint/` (see
`packages/lint/README.md`; the design-system rules are in
`oxlint.template.jsonc`). This repo dogfoods it via the root `.oxlintrc.json`,
which downgrades currently-violated rules to `warn` (tracked debt — fix over
time, then re-tighten), exempts `**/src/client/**` from the client rules
(`no-raw-socket`, `no-untyped-client`, `no-manual-refetch`,
`no-await-void-mutate`: the framework's client is the sanctioned home of raw
sockets and TanStack calls; these rules find client code by its imports as
well as by path), exempts `**/src/testing/**` and bench's `**/src/drivers/**`
and `**/micro/**` from `no-raw-socket` (the test helpers and the load harness
drive sockets by hand), exempts the framework's own `*.test.ts(x)` from
`no-nested-write` and `no-foreign-write` (they make those writes on purpose),
and lets the README examples (`**/test/readme/**`) keep inline comments.
oxlint matches `overrides` and `ignorePatterns` globs against paths as seen
from where it runs, so keep them `**/`-prefixed: lint runs from each package
directory. When adding a lint rule
that all quickdraw apps should get, put it in `packages/lint/oxlint.base.jsonc`
(or a new rule in `packages/lint/plugin/`, with a test under
`packages/lint/plugin/test/`), not in downstream repos.

## Developing against the template

The template depends on the published npm version. For local iteration, point a
clone of the template beside this repository at it temporarily (e.g. `bun link`, or for
lint-config work just extend `../quickdraw/packages/lint/oxlint.base.jsonc`), but always
verify + commit against a published version. To try the packages on it as CI does,
from their tarballs and in a scratch clone, run `scripts/try-template.sh`
(`docs/releasing.md`).

## Conveyor pods

A card on the Conveyor `quickdraw` project runs in a pod that boots from an
image Conveyor bakes from `dev` on the repository's self-hosted runner. The
bake's setup command is `bash scripts/bake-setup.sh`: the frozen install CI
makes, then `turbo run db:generate build`. Change what a pod starts with
there; on `dev`, a change under `scripts/`, to a `package.json` or to
`bun.lock` starts a new bake. `.github/workflows/conveyor-prebake.yml` and
`.devcontainer/conveyor/` are generated by Conveyor from the project's
settings and committed by it to `main` and `dev`: never edit them (Conveyor
overwrites an edit), and keep them in `.oxfmtrc.json`'s `ignorePatterns`,
because Conveyor does not run the formatter. A pod has the bake image's Node
and bun, which are newer than `.nvmrc` and `packageManager`, and no Docker,
Valkey or Godot: `test:cluster` and `check:godot` run in CI only.

## Publishing

A release is a merge to `main`. `.github/workflows/publish.yml` runs on every
push to `main`: it publishes every package npm does not have at the
repository's version (npm trusted publishing, `latest`, or `next` for a
prerelease) and tags each `<package>-v<version>`. When that version is already
on npm and a package's shipped source changed since its tag,
`scripts/auto-release.sh` takes the next version and writes it into
`packages/*/package.json`, `packages/core/src/version.ts` and `bun.lock` for
the workflow to commit on `main`, so a release never waits on a bump nobody
made; its `carry` job then merges that commit into `dev`
(`scripts/carry-release.sh`). The four packages share one version (a test holds
them to it). A change's CHANGELOG entry goes under `## [Unreleased]`, which the
release that ships it dates (while the version in the repository has no
`core-v<version>` tag, a major bumped by hand for example, it goes under that
version instead), and the heading decides the version: an entry under
`### Behavior changes` makes the release a minor, anything else a patch. A patch
changes nothing for an app: when the same app with the same input gets another
reply, refusal, type error, lint report or default, the entry goes under
`### Behavior changes`, a security fix's too. Such an entry ends with
`(note: <id>)`, an upgrade note that finds the places in an app's code
(`packages/codemod/src/upgrade/notes`; `docs/releasing.md`, "An upgrade note"), or
with `(note: none, <reason>)`: a test fails without one. The words "behavior change" and
"breaking" anywhere else stop the release (`scripts/changelog.mjs`), and so do
the headings `### Changed`, `### Removed`, `### Deprecated`, `### Migration`
and `### Upgrading`. An entry under `### Breaking changes` needs a major, which
the pull request that brings it bumps by hand. CI runs the script on every pull
request. Agents never publish or push tags, and never bump a version except when
the owner asks for that minor or major. The rule, the by-hand run and the
one-time npm setup are in `docs/releasing.md`.

## Domain-Specific Context

The 5.0 usage guidance ships in `@fitzzero/quickdraw-skills` (`packages/skills`)
and is linked into this repo the way consumers get it: `.claude/rules/quickdraw-*.md`,
`.claude/skills/quickdraw-*` and `.claude/hooks/no-bare-bun.mjs` (named in
`.claude/settings.json`) are committed symlinks into
`node_modules/@fitzzero/quickdraw-skills` (which here is `packages/skills`), made
by `quickdraw-skills link` in `prepare`. Edit the files in `packages/skills`,
never the links; a new rule, skill or hook needs `quickdraw-skills link` and its new
link committed. The rules' `paths` follow an app's layout (`apps/api/**`,
`apps/web/**`, `packages/shared/src/contracts/**` from the repo root), which
no file of this repo matches, so they never load here on their own (except
`quickdraw-testing.md`, whose `packages/**/*.test.ts`, `**/testing.ts` and
`**/vitest*.config.ts` match this repo's tests and vitest configs): when you change how apps
use the framework, read the matching `packages/skills/rules/*.md` and keep it,
the skills and the README accurate. `docs/rfcs/0003-v5.md` section 17 records
what each 5.0 card actually built.
