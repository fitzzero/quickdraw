# Releasing

**A release is a merge to `main`.** `.github/workflows/publish.yml` runs on
every push to `main` and publishes what that push released, to npm, with
provenance, under npm trusted publishing (a short-lived token exchanged for
the job's GitHub OIDC token, so no npm token is stored in the repository).
There is no tag to push, no workflow to start, and no version to remember.

Nothing else publishes. A push to `dev`, a pull request, a merge into a
feature branch: none of them reach npm.

## What a push to `main` does

[`scripts/auto-release.sh`](../scripts/auto-release.sh) decides, from the four
packages' version (they share one, the framework's) and the registry:

- **The version in the repository is not on npm.** That is the release:
  publish it, as it is. Somebody bumped it by hand, or an earlier publish
  failed.
- **It is on npm, and a package's shipped source changed since the
  `core-v<version>` tag of that release.** Nobody bumped, so the script does,
  to the next minor or patch, whichever the CHANGELOG asks for
  ([below](#releasing-a-version)). It writes the new version into
  `packages/*/package.json`, `packages/core/src/version.ts` and `bun.lock`,
  dates the CHANGELOG's `## [Unreleased]` heading if there is one, and the
  workflow commits that on `main` before publishing it.
- **It is on npm and nothing shipped changed.** Nothing to publish.

Then the workflow publishes every package npm does not already have at that
version, and tags the release `<package>-v<version>` for each package that is
on npm at it. The tags are records, and the anchor the next push diffs
against; nothing is triggered by them.

Every step asks the registry, so the whole thing is idempotent: re-running a
run, or pushing to `main` again, publishes only what is missing. A release
whose publish half failed is finished by the next push to `main`. While a
version is committed but not on npm yet, the entry of the fix goes under that
version and not under `## [Unreleased]`, because the next push publishes that
version as it is. The script refuses to publish such a version:

- while `## [Unreleased]` has entries, or the changelog has a section for a
  newer version: what stands there would ship too, under the wrong heading;
- when it is a patch and its own section says that something changes for apps:
  bump it to the next minor by hand;
- when it is no major and its own section has a breaking change: bump it to the
  next major by hand;
- when it is no major and its own section has a heading that decides no version,
  such as `### Changed` ([below](#releasing-a-version)).

It also refuses to run when npm doesn't show a version whose `core-v<version>`
tag exists. That version is out, and npm can take a few minutes to show it: run
the workflow again.

**Shipped source** is what npm hands a consumer, by each package's `files`
list ([`scripts/shipped-source.sh`](../scripts/shipped-source.sh) has it):
`packages/core/src`, `packages/lint/plugin`, `bin` and the two
`oxlint.*.jsonc`, `packages/skills/rules`, `skills`, `hooks` and `bin`,
`packages/codemod/src` and `bin`, and the four manifests. Tests, `dist`, and
Markdown are not — except under `packages/skills`, whose rules and skills
_are_ Markdown. So a docs change, a test, a benchmark, the Godot example or a
workflow never cuts a release on its own; a change to the published code
always does.

To see what a push would do before making it, run the script. It never
reaches the network, so it takes a version with a `core-v` tag as published:

```bash
bash scripts/auto-release.sh --by-tag
```

The workflow asks npm instead, and passes `--published` or nothing.

## Releasing a version

Write the change, with its entry under `## [Unreleased]` in `CHANGELOG.md`, and
merge `dev` into `main`. The release takes its version from the headings of
that section, and puts the version and the date on it.
[`scripts/changelog.mjs`](../scripts/changelog.mjs) reads them. After 5.1.6:

| What `## [Unreleased]` has                                                                          | Next version                               |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| An entry under `### Behavior changes`                                                               | 5.2.0                                      |
| An entry under `### Breaking changes`                                                               | None: the script stops and says what to do |
| An entry under `### Changed`, `### Removed`, `### Deprecated`, `### Migration…` or `### Upgrading…` | None: the script stops and says what to do |
| Anything else                                                                                       | 5.1.7                                      |

An entry is a line that starts with `- `. **A patch means that nothing changes
for an app**, so an app can take every patch without reading it. An entry goes
under `### Behavior changes` when, for the same app and the same input:

- a call, reply, frame or refusal differs;
- code that compiled no longer does;
- lint, or another check the packages ship, reports something it didn't before;
- start-up refuses something it accepted;
- a default changes;
- a log line or field that a log search or an alert may rely on changes.

Two lines need judgement:

- **A fix or a behaviour change?** A fix is a patch when an app that was written
  by the documents notices nothing, except that something works now. The
  codemod's fix for an inline `import("./x.js")` type was one (5.1.1). The admin
  kit's `staleTime: 0` was a behaviour change (5.1.3): it fixed stale rows, and
  every admin screen reads more often since.
- **A behaviour change or a breaking one?** It's breaking when something that
  apps use is gone or renamed, or when stored data or older clients no longer
  fit. `AdminSetACLPayload` in place of `AdminSetEntryACLPayload` was breaking
  (4.0.0). A check that got stricter is a behaviour change:
  `socketOptions.retries` is a `TypeError` since 5.1.4.

A security fix gets no exception. One that has to refuse something an app may
rely on is a minor, and its entry says so. A new feature that changes nothing
for existing apps stays a patch. That bends semantic versioning on purpose: the
number answers the one question an app has, "do I need to look?"

**The script stops when the changelog says that something changes for apps and it
can't tell what that decides.** It names the lines. It stops when the words
"behavior change", "behavioral change" or "breaking" stand anywhere else than
under those headings, in an entry under `### Server` for example, and when what
stands under them isn't an entry. When nothing changes for an app, say it in
other words.

`### Changed`, `### Removed`, `### Deprecated`, `### Migration` and
`### Upgrading` stop it for the same reason: they say that something changes, and
not whether it does for an app. Put the entry under `### Behavior changes` or
`### Breaking changes` when it does, and under the part it is about when it
doesn't, `### Server` for example. Only a major or a prerelease may have such a
heading.

It also stops on a second `## [Unreleased]`, on one that is written differently,
and on a section for a version that is newer than the packages'.

**It can't see a change that is described in other words**, and takes a patch
for it. CI finds one that needs work in the template
([below](#trying-a-change-on-the-template)). The reviewer of a pull request looks
for the others: what #185 changed for apps stood under `### Server` without those
words, and only a reviewer found it.

CI runs the script on every pull request (`--by-tag`), so what it refuses fails
there, before the release. While a release is running, its version can be on
`dev` for some minutes without its tag. A pull request that fails then says so:
run its check again once the tag exists. A clone without tags gets the same
message: run `git fetch --tags`.

For a **major**, bump it yourself on `dev`, in the pull request that brings the
breaking change: once such an entry is on `dev` without the bump, every pull
request fails. A minor can be bumped this way too, when it should be one
although nothing changes for an app:

1. Set the same new version in all four `packages/*/package.json`, in
   `packages/core/src/version.ts`, and in `bun.lock` (`bun install` writes it),
   and change the CHANGELOG's heading `## [Unreleased]` to `## [6.0.0]`, with
   everything that stands under it. **Until that version is out, every entry goes
   under `## [6.0.0]`**, and there is no `## [Unreleased]`. A test holds the four
   manifests to one version and `QUICKDRAW_VERSION` to core's, so a half-done
   bump fails CI.
2. For a major, widen `packages/codemod`'s devDependencies on core and
   lint (`^5.0.0`): bun links them to the workspace packages only while the
   range matches, and npm ships the manifest as it is.
3. Merge to `main`. The version is not on npm, so it publishes as it is.

A prerelease (`5.1.0-rc.1`) is never bumped by machine: publish it, and the one
after it, by bumping on `dev` as above. It goes out under `next` (below).

For a **hotfix** that can't wait for what is on `dev`, branch from `main` and
merge the pull request into `main`, with the entry under `## [Unreleased]`. That
ships a patch with the fix alone, or a minor when the fix changes behaviour, by
the same table. The `carry` job then brings it to `dev`. When `dev` has entries
of its own under `## [Unreleased]`, the two changelogs conflict there, and the
job asks for a person (next section): keep the hotfix under its version, and
`dev`'s entries under `## [Unreleased]`.

The bump the workflow commits is pushed to `main`, and starts no workflow run,
because `GITHUB_TOKEN` pushed it. So that commit gets no CI of its own (and
cannot start a second release); it only moves version strings and a changelog
heading, and the publish job's install and build are the only check it gets
before npm.

## An upgrade note

`quickdraw-codemod upgrade` reads an app's code and lists every place that has to
change, with file and line. What it looks for are the upgrade notes in
`packages/codemod/src/upgrade/notes`. **Whoever changes something for apps writes the
note too**, because nobody knows better what an app has to do.

End the change's entry in `CHANGELOG.md` with the id of its note:

```md
- **A `resolver` policy without `reads` warns.** While `NODE_ENV` is ... (note: resolver-reads)
```

Or, when no code can show that the change is about an app, with the reason:

```md
- **A slow batch of live updates logs a warning.** A batch whose ... (note: none, only a
  running server shows a slow batch)
```

An entry under `### Behavior changes` or `### Breaking changes` that has neither fails
a test (`packages/codemod/test/notes.test.ts`). The heading that the entry stands
under is also the only place that says what version the note came with, so the release
that dates the heading dates the note.

A note is a file with the name of its id, and an item in the list of `notes.ts`. This
is a whole one:

```ts
// `resolver({ levelsFor })` without `reads`: no write tells the server to check what
// it decided again.

import { callsOf, withoutOption } from "../code/quickdraw";
import type { UpgradeNote } from "../notes";

export const resolverReads: UpgradeNote = {
  id: "resolver-reads",
  title: "A `resolver` policy says what its levels depend on",
  todo: 'Give each one `reads`: the columns and the membership tables that its `levelsFor` reads, or `"none"` when no write changes a level. Without it, a user who loses access keeps the live rows they have open. The server warns about it, and a test app with `strictWarnings` doesn\'t start.',
  detect: (app) =>
    withoutOption(app, callsOf(app, "resolver"), 0, "reads", () => "`resolver` without `reads`"),
};
```

- **`detect` returns the places.** It has the parsed TypeScript of every package that
  depends on core (`app.sources`), and the names and the text of all files
  (`app.files`, `app.read`), for an env file or a config. The app may not compile
  before its upgrade and may have nothing installed, so there are no types: match on
  syntax and imports.
- **`packages/codemod/src/upgrade/code` has what the notes share.** `callsOf` finds the
  calls of a function of quickdraw's, whatever the app named it. `optionOf` looks for
  an option through constants, imports, spreads and the app's own functions. It reads
  what this call gives such a function, and what the code sets on the object later. For
  an option of an option take `within`, which remembers the call that led there.
- **Name every place at once.** An error at start-up shows only the first one.
- **When the code doesn't show enough, name the place and say so in `detail`.** Silence
  would tell the app that nothing is left. So `optionOf` answers `there`, `missing` or
  `hidden`. Neither `hidden` nor the `undefined` that `valueOf` gives for what it can't
  follow means that something isn't there. But a place that needs nothing teaches
  people to skip the list, so leave out what the code shows to be right.
- **`fix` makes the edit**, when it's right for every app. A note never writes what
  decides who may do what: `rowless`, `requires`, `reads` and `editable` are for a
  person.

It needs three tests: a place in the app `packages/codemod/test/fixtures/v5-app`, the
same place as it should be in `v5-app.done`, and what is special about it in
`test/detectors.test.ts`. `bunx vitest run test/notes.test.ts --update` in
`packages/codemod` writes the report that the first app gets. Read it as the person
who upgrades. After a change to `code/`, `node scripts/try-history.mjs` (it needs the
build) runs all notes on the template as it was at 5.0.0, and compares the places with
those that its upgrade took. With a repository and a commit it tries any other app,
and prints how often each note came up.

### What the notes don't see

Each way to write code that a note follows costs code that every later note depends on. So
these are known, and left as they are. None was seen in an app. A note says nothing about:

- **A server or a service through a function that picks it:** `pick(qd)(contract, { ... })`,
  a company's function that starts quickdraw's server under a name of its own, and
  `defineService` out of an object with two sides.
- **Something of another package's** that comes by a computed name (`presets[env]`), from one
  of two `return`s, or in a class. Or that stands behind an option that a function of the
  app's writes out: `{ keyPrefix: "app", ...outside }`. Or a function of it that takes a
  value away or hands the same object back: `clean(options)`.
- **A change** by a function with rest parameters, by a name in brackets that a `const` of
  another file holds, in a loop over keys, in a JavaScript file, to what a file exports as
  its `default`, or under a name that a pattern exports: `export const { socket } = options`.
- **A `let` that holds `undefined`,** and a function that is bound with some of its arguments:
  `setupRedisAdapter.bind(null, io)`.
- **What the callers of a function give,** when quickdraw's call stands in the function itself:
  `const start = ({ keyPrefix }) => setupRedisAdapter(io, { url, keyPrefix })`.
- **A kit's method that is copied by hand** (`Object.assign({}, kit.list, { share: "all" })`),
  by a function that makes a function, or by its `handler` alone.
- **ArkType's spread** (`type({ "...": base })`), for `rowless-methods`.
- **A route that is built up** (`app.route("/mcp").post(handler)`), and a router whose path a
  function chooses, when the own route has no "mcp" in it, for `own-mcp-route`.
- **`cluster` that is set later** on options which a function makes, without an adapter in
  sight, and the second of two servers when only the first one is recognised, for
  `loader-reads-primary`.

And these get a word, though there is nothing to do:

- an input of `zod/v3`, which quickdraw can't read and never refuses, and a helper that hands
  `rowless` on only if it's given (`rowless-methods`)
- two functions that call each other and both get the options, and a default that makes sure
  of a value which the caller may leave out (`redis-key-prefix`)
- an app on one server whose server isn't recognised: an adapter's package in a build's
  config or in a mock, only its types, or any other library's `.adapter(x)`
  (`loader-reads-primary`)
- a script called `develop` or `server` that sets `NODE_ENV=development`: it isn't counted
  (`dev-sign-in-env`)

An edit is another matter: one in the wrong place is worse than silence, because the
workflow that upgrades apps can merge it by itself. So `connection-recovery` edits only what
goes right into a server that is surely quickdraw's, and names every other place.

`kit-share-all` writes `"caller"` unless it sees something take the method on, which can
give it a handler of the app's own. It doesn't see:

- a function or a loop that gets all the methods at once: `withOwn(all)`, `Object.entries(all)`
- a function, a class's field or `Object.freeze` that holds them
- a method that another file has from `export const { list } = all`, or from an `import * as`
  in brackets or by a pattern

Such an edit is safe, but the app then shares less than it could.

An app's own patch of a quickdraw package (`bun patch`) needs no note.
`upgrade` lists each one that is bound to another version than the new one, whatever the
release has in it.

## Trying a change on the template

CI tries every change to shipped source on an app before it merges. The
`template` job of `.github/workflows/ci.yml` packs the four packages as npm
would, installs them in a clone of the template (the public
`fitzzero/quickdraw-starter`, its `dev`) and runs the template's own `check`,
`knip`, `build` and `test`. It runs on pull requests and on pushes to `dev`. A
change that reaches no package, to documents or tests for example, skips it.

The install is what an app runs to try packages that aren't released: the packed
`quickdraw-codemod upgrade --from <folder>`
([its README](../packages/codemod/README.md)). The job's log has what it did and
which upgrade notes it leaves to a person. Such a note doesn't make the job red.

A step is red when it fails twice in a row, so a test that fails by chance does
not count. A red step then runs in a second clone, with the packages of the
commit the change goes on. That tells whether this change did it:

| With the change | With its base | An entry for apps | `upgrade` lists it | The job                                                                                                    |
| --------------- | ------------- | ----------------- | ------------------ | ---------------------------------------------------------------------------------------------------------- |
| Red             | Red           | –                 | –                  | Passes with a warning: it was red before                                                                   |
| Red             | Green         | Yes               | Yes                | Passes with a warning that has the entry and the places: the template needs work when it takes the release |
| Red             | Green         | Yes               | No                 | **Fails**: an app that upgrades hears that nothing is left, and is broken                                  |
| Red             | Green         | No                | –                  | **Fails**: the change breaks an app and doesn't say so                                                     |

An entry for apps is one that the change adds, or adds to, under
`### Behavior changes` or `### Breaking changes`. The size of the next version
wouldn't do: as soon as one behaviour change waits for its release, the next
version is a minor, and nothing would ever fail.

`upgrade` lists it when [an upgrade note](#an-upgrade-note) names a file of the
template that it doesn't name with the packages of the base, or one more place in the
same file. A place that only moved isn't new. Neither is a command that failed, which
stands in the same list.

**When it fails, the change needs work in an app.** Change it so it doesn't. Or put
it under `### Behavior changes` in `CHANGELOG.md`, with an upgrade note that finds the
place. A note can name any file of the app, so also one that isn't code. What the red
steps printed is in the job's log. The job's artifact `template-logs` has what every step
printed, with the base too.

Two things pass it:

- **A second break in a step that is red with the base too.** It only shows in the
  log. That lasts until the template has taken the release that made the step red.
- **What the template doesn't use or doesn't test.** It is one app.

To run it by hand, use a scratch clone, because the script rewrites the clone's
manifests, lockfile and generated files, and commits there:

```bash
work="$(mktemp -d)"
git clone --depth 1 --branch dev https://github.com/fitzzero/quickdraw-starter.git "$work/template"
bash scripts/pack-packages.sh . "$work/tarballs"
bash scripts/try-template.sh "$work/template" "$work/tarballs"
```

It prints a line for each step, such as `check ok 63` (seconds), and what the steps
print goes to `$work/tarballs/logs`. After another change, run the last two lines
again. What the clone has changed by then becomes a commit there, so an edit of the
template that you try stays in effect.
`bash scripts/try-template.sh "$work/template" "$work/tarballs" check` runs
that step alone. A run takes some minutes and up to 7 GB of memory, so don't start
two at once.

## From a release to the apps

Nothing here knows the apps. Each one asks for releases itself, once a day, with a
small workflow of its own that calls
[`.github/workflows/upgrade-app.yml`](../.github/workflows/upgrade-app.yml). This
repository is public, so a private app can call it too. The path of a change:

1. It merges into `main`, and the workflow above publishes it to npm.
2. Within a day an app's workflow runs `quickdraw-codemod upgrade`. When there is a new
   version, it opens a pull request from `quickdraw/<version>`. The text is what the
   command did and what it leaves by hand.
3. It starts the app's CI on that pull request.
4. When the app asked for it, a patch release merges by itself on a later run, and the
   app's CI starts on the base branch. Everything else waits for a person.

The caller, `.github/workflows/quickdraw-upgrade.yml` in the app:

```yaml
name: Quickdraw upgrade
on:
  schedule: [{ cron: "17 9 * * *" }]
  workflow_dispatch:
    inputs:
      to: { description: "latest or a version", default: latest }
jobs:
  upgrade:
    permissions: { contents: write, pull-requests: write, actions: write }
    uses: fitzzero/quickdraw/.github/workflows/upgrade-app.yml@main
    with:
      to: ${{ inputs.to || 'latest' }}
      merge-patches: true
```

The [`quickdraw-upgrade` skill](../packages/skills/skills/quickdraw-upgrade/SKILL.md)
goes through the installation and lists all inputs. An app has to know this first:

- **The caller only works from the app's default branch.** GitHub runs a schedule, and
  shows the "Run workflow" button, only for a file that is there. Where `main` is the
  default and pull requests go into `dev`, it begins with the app's own next release.
- **In a public repository GitHub switches a schedule off** after 60 days without
  activity.
- **A repository setting has to be on**, and it's off by default: Settings, Actions,
  General, "Workflow permissions", "Allow GitHub Actions to create and approve pull
  requests". Without it the job `open` fails, and says so.
- **The app's CI needs `workflow_dispatch:`.** GitHub holds back the runs of a pull
  request that a workflow opened until a person approves them. A run that is started
  with `workflow_dispatch` starts at once, so `open` starts the CI that way. **What
  the CI binds to `pull_request` is skipped there**, the template's check for new
  security advisories for example, and what it keeps from pull requests runs.
- **GitHub doesn't show that run on the pull request, and doesn't count it for required
  checks.** The text of the pull request links to it and shows how it went. **So in an
  app whose base branch requires checks nothing merges by itself**: a person has to
  approve the waiting runs first. Where it has a merge queue, only a person can merge.
- **A merge by the workflow starts no `on: push` workflow** of the app. `merge` starts
  the CI on the base branch, because nothing else tests that state.

What the jobs do is in `scripts/upgrade-app*.sh`, and
`bash scripts/upgrade-app.test.sh` tests them. Four rules hold them together:

- **The job that runs code of packages can only read, and the jobs that can write run
  none.** `upgrade` hands over a patch. `open` and `merge` use it with git alone, and
  refuse one that touches `.github/`.
- **A merge goes by what the run finds itself**: the versions in the lockfiles, the
  commit that `open` made and nobody changed, that a merge gives exactly what the
  upgrade gives today and nothing but an upgrade, the runs of the CI, and what people did.
  The title, the text and labels decide nothing. In every doubt it waits for a person,
  and the notice of the job `merge` says why.
- **A person's no stays until a person says yes.** Closing an upgrade pull request, a
  draft, a review that asks for changes, a push to the branch and a revert are a no.
  After one, a newer version still gets its pull request, but nothing merges by itself
  until a person brought the base branch the refused version or a newer one, or took the
  no back. The base branch has a version when all of its quickdraw packages do, because
  somebody can take back core alone. GitHub, `bun.lock` and its history have all of it, so
  the workflow keeps no list. What the workflow closed itself is nobody's no.
- **`merge-patches` trusts the code that runs in `upgrade`.** Whether something is left
  to do by hand comes from that job, and so does `bun.lock`. `merge` can't check either.
  Any other file than those of an upgrade it leaves to a person.

Apps call the workflow at `@main` on purpose: it's as trusted as the packages that it
installs, and a fix to it reaches every app with the next release.

**npm needs some minutes after a release.** A run in that gap ends red, says so, and
opens nothing. The next day's run picks the release up. When npm answers with an older
version than the open pull request has, the run changes nothing.

### How an app tries `dev`

A second caller, with `candidate: true`, packs this repository's `dev` and runs the
app's own checks with it, as CI does with the template (`scripts/try-template.sh`). It
opens nothing, and its run is red when a check fails:

```yaml
name: Quickdraw candidate
on:
  schedule: [{ cron: "47 9 * * *" }]
  workflow_dispatch:
jobs:
  try:
    # The job only reads. GitHub wants the rights of all jobs of the called file.
    permissions: { contents: write, pull-requests: write, actions: write }
    uses: fitzzero/quickdraw/.github/workflows/upgrade-app.yml@main
    with:
      candidate: true
      steps: check knip build test
```

`steps` names those of the four scripts that the app has. A run skips the try when no
shipped source changed on `dev` since the last one, unless a person started it. A try
takes some minutes and up to 7 GB of memory.

### An app's own checks

What an app checks on a pull request comes from here too, so that a fix to it reaches
every app and none keeps a copy.
[`.github/workflows/app-ci.yml`](../.github/workflows/app-ci.yml) does what the
template's CI does: a scan for secrets, the dependency audit, migrations, lint, types,
build, Docker images, the Cloudflare Worker, tests and browser tests. The caller,
`.github/workflows/ci.yml` in the app:

```yaml
name: CI
on:
  push: { branches: [main, dev] }
  pull_request:
  workflow_dispatch:
jobs:
  ci:
    permissions: { contents: read }
    uses: fitzzero/quickdraw/.github/workflows/app-ci.yml@main
    with:
      base: dev
      release-branch: main
```

[`.github/workflows/app-advisories.yml`](../.github/workflows/app-advisories.yml) audits
the dependencies of `base` every day and keeps one issue with what is open. Its caller,
`.github/workflows/advisories.yml`:

```yaml
name: Advisories
on:
  schedule: [{ cron: "17 6 * * *" }]
  workflow_dispatch:
jobs:
  audit:
    permissions: { contents: read, issues: write }
    uses: fitzzero/quickdraw/.github/workflows/app-advisories.yml@main
    with:
      base: dev
```

The [`quickdraw-upgrade` skill](../packages/skills/skills/quickdraw-upgrade/SKILL.md)
goes through the installation and lists all inputs. An app takes these up when it wants
to, and a job that only it has stays in its own file, beside `ci`. What to keep in mind
here:

- **Apps call them at `@main`, the template at `@dev`.** So a change to them is tried on
  the template before a release brings it to the apps. Both read their scripts from the
  same commit as the file (`job.workflow_sha`).
- **A job is there when the app has a use for it.** `scripts/app-ci.mjs discover` looks
  for files and scripts of the template's layout, and a fork that took a part out passes
  without a setting. An app can also say `true` or `false`.
- **The names of the jobs are an interface.** An app's branch protection names them, with
  the caller's job in front: `ci / build`, `ci / browser-tests`. A renamed job blocks
  every pull request of an app that requires it.
- **Every job of `app-ci.yml` only reads, and `app-advisories.yml`, which writes issues,
  installs nothing.** Neither gets a secret. `packages/skills/test/app-ci.test.mjs` holds
  the files to that.

The audit is the `quickdraw-audit` command of `@fitzzero/quickdraw-lint`. The workflows
run it from their checkout of this repository, without an install, and an app runs the
same one with `bun run audit`.

## Bringing the release back to `dev`

The workflow's `carry` job then merges that commit into `dev`, with
[`scripts/carry-release.sh`](../scripts/carry-release.sh), so `dev` is at the
released version and has the release's changelog heading. It is a merge commit,
`chore(release): bring <version> back to dev`: Conveyor merges `main` into
`dev` seconds after a release merge, before the bump exists, so `dev` never
fast-forwards to it. A release bumped by hand, or a run by hand, commits
nothing and skips the job.

**A card that was in progress during the release needs a look at its changelog
entry.** Its branch still has the entry under `## [Unreleased]`, or under what
was the newest version, and when it merges into `dev` after `carry` ran, the
entry can land under the released version, without a conflict. Move such an
entry under a new `## [Unreleased]`. `scripts/auto-release.sh` checks this, in
CI and at the next release: it compares the number of entries under every
released version with the number at its `core-v<version>` tag, and when there are
more, it stops and names the ones the tag doesn't have. (A release that shipped
without a section of its own, as 5.1.6 did, isn't compared.) An entry that did
ship and was forgotten, or split in two, stops it too: make it an indented line
of an entry that is there.

Nothing waits for `carry`. When it fails, the release is published and tagged
all the same, and the run is red because one of these needs a person:

- **The merge conflicts**, for example because `dev` was bumped by hand in the
  meantime, or a card changed a line beside a version. The job pushes
  `carry/<version>` at the release commit. Resolve the conflict there.
- **`dev`'s changelog section for the release isn't the one that shipped.** The
  log lists the lines. The job pushes the merge as `carry/<version>`; correct
  the section there. It also compares when `dev` has the release commit already.
  - Extra lines: a card reached `dev` after the release was cut, with its entry
    under the `## [Unreleased]` heading that the release dated. Move the entry
    under a new `## [Unreleased]`.
  - Missing lines: a card that shipped was taken back on `dev` in between, and
    its entry with it. Put the entry back, and write one about taking the change
    back under `## [Unreleased]`.
  - A line that is listed as both, in two wordings, was corrected on `dev` after
    the release. Leave it as it is.
- **`dev` couldn't be fetched, or refused the push, three times**, for example
  because of a new branch rule. The job pushes `carry/<version>` at the release
  commit.

The job then opens an issue that says what to do and mentions the repository's
owner, because a bot starts the run and GitHub's mail about a failed one goes
to the bot. There is one issue per version: a second run comments on it, and
opens it again if it was closed. The issue and the job's error link to the form
that opens the pull request into `dev` (this repository doesn't let workflows
create pull requests). **Merge that pull request with a merge commit, not a
squash.** After a squash `dev` has the release's content without its commit, so
git applies the release's new heading once more at the next release: it dates
`dev`'s next `## [Unreleased]` with the old version, without a conflict.

## Packages and tags

| Package                       | Directory          | Release tag          |
| ----------------------------- | ------------------ | -------------------- |
| `@fitzzero/quickdraw-core`    | `packages/core`    | `core-v<version>`    |
| `@fitzzero/quickdraw-lint`    | `packages/lint`    | `lint-v<version>`    |
| `@fitzzero/quickdraw-skills`  | `packages/skills`  | `skills-v<version>`  |
| `@fitzzero/quickdraw-codemod` | `packages/codemod` | `codemod-v<version>` |

All four packages are public. The workflow refuses to publish a package marked
`private`, and so does `scripts/release-tag.sh`, which validates a release and
prints its tag (a clean tree, a semantic version, the manifest at that version)
without creating anything.

`npm publish` ships a package's `package.json` as it is, and npm does not know
bun's `workspace:` ranges, so no published package names one: the codemod's
devDependencies on core and lint are semver ranges (`^5.0.0`), which bun links
to the workspace packages all the same while their versions match.
`packages/core/test/readme/readme.test.ts` checks the four manifests.

Pushing a release tag by hand publishes nothing. It used to be the whole
release, and that is why this moved to the merge: GitHub creates no push event
when more than three tags arrive in one push, so the four tags of `5.0.0-rc.2`
went up and started nothing, and 5.0.1's tags were never pushed at all, so
5.0.1 sat unpublished on `main`.

For 5.0, the sequence from the release candidates to 5.0.0 is
[`release-checklist-5.0.md`](release-checklist-5.0.md), which describes the
tag-pushing release this replaced.

## Which dist-tag

A version with a prerelease part (`5.0.0-alpha.1`, `5.1.0-rc.0`) is published
under the `next` dist-tag, so `npm install @fitzzero/quickdraw-core` keeps
resolving to the current release. Any other version is published under
`latest`. The workflow leaves `latest` implicit, which keeps npm's own guard:
npm refuses to move `latest` back to a version lower than one already
published, so a hotfix for an older major has to be published by hand with an
explicit `--tag`.

A 4.x release (4.1.1 is on `release/4.x`, at `daf3d48`) is published by hand
from a clean checkout of that branch: `bun install`, then
`npm publish --tag latest-4`, whose `prepublishOnly` builds. 5.x holds `latest`
since 5.0.0 (2026-10-05), so a 4.x release needs that tag of its own (a
dist-tag must not read as a semver range, so not `v4`).

## Publishing by hand

To publish from somewhere other than a push to `main` — an older commit, a
branch, a package whose run failed after the others went out — open the Publish
workflow in the Actions tab, choose "Run workflow", pick the ref under "Use
workflow from", and the `package` (one, or `all`). It publishes that ref
exactly as it is: no bump, no commit. `version` is an optional guard that
refuses the run unless that ref's `package.json` is at it. From a terminal:

```bash
gh workflow run publish.yml --ref main -f package=core -f version=5.0.2
```

**Nothing checks the changelog here**, so this also publishes what a push to
`main` refused, a behaviour change as a patch for example. After a refusal,
correct the changelog and merge that instead.

A version already on npm is skipped, so a run by hand can never republish or
clobber anything, and re-running one is safe.

## One-time npm setup for each package

Trusted publishing has to be configured on npmjs.com once per package, and npm
only allows that for a package that already exists. Until it is done for a
package, that package's Publish runs fail at the publish step.

1. **Publish the first version by hand** if the package has never been
   published:

   ```bash
   npm login
   cd packages/lint                         # then packages/skills, packages/codemod
   npm publish --access public --tag next   # a prerelease needs --tag
   ```

   A package with a build step (core, codemod) needs `bun install` and
   `bun run build` at the repository root first. All four exist on npm since
   5.0.0, so this is for a fifth package.

2. **Add the trusted publisher.** On npmjs.com, open the package, then
   Settings, then Trusted Publisher, choose GitHub Actions, and enter:
   - Organization or user: `fitzzero`
   - Repository: `quickdraw`
   - Workflow filename: `publish.yml`
   - Environment: leave empty

   That filename is load-bearing: npm checks it against the OIDC claim of the
   job that publishes. Renaming `publish.yml`, or moving `npm publish` into a
   reusable workflow (whose own path the claim would then carry), stops all
   four packages publishing until the trusted publishers are changed to match.

3. **Optional, once an automated publish has worked:** on the same settings
   page, set publishing access to require two-factor authentication and
   disallow tokens, so only the workflow (and you, with 2FA) can publish.

Trusted publishing needs npm 11.5.1 or newer. The Node 24 release that
`.nvmrc` resolves to ships a new enough npm, and the workflow checks the
version before publishing.
