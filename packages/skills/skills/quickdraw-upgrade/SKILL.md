---
name: quickdraw-upgrade
description: Take a quickdraw 5.x app to a newer 5.x release - finish an upgrade pull request that has notes left (a branch named quickdraw/<version>), run the upgrade by hand, install the daily workflow that opens those pull requests, or let quickdraw's own workflows do the app's CI and dependency audit. Use when asked to "finish the quickdraw upgrade", "update quickdraw", "get quickdraw releases automatically", "use quickdraw's CI", "ignore an advisory", or when a pull request says "Left to do by hand". For a 4.x app use quickdraw-migrate-v5.
---

# Upgrade a quickdraw 5.x app

`quickdraw-codemod upgrade` does what a machine can do: it sets the version,
installs it, links the skills, makes the safe edits and generates the API docs. It
prints the rest as a list, with file and line. An app with
[the daily workflow](#install-the-daily-workflow) gets all of that as a pull request
from the branch `quickdraw/<version>`.

## Finish a pull request that has notes left

1. **Check out its branch** and install: `git switch quickdraw/<version>`, then
   `bun install`. Push your first commit soon: as long as nobody did, a later run can
   make the branch anew.
2. **Work through "Left to do by hand"** in the pull request's text. Each entry says
   what changed, what to do and where. Do every place it names, because an error at
   start-up shows only the first one.
   - **A note about access is a decision.** `rowless`, `requires`, `reads` and
     `editable` say who may do what. Find out what the code allows today and keep
     exactly that. When you can't tell, ask.
   - **"A patch of the app's own no longer applies"** means that the app runs without
     that repair now. Read its file for what it repairs, and look whether the new
     version does the same. If not, make it again with `bun patch <package>`, and look
     at the code there first, because it changed. Take the old entry and its file out
     either way.
   - **"`<command>` failed"** means that this command has to run again once the app
     works, `bun run docs:generate` for example. Commit what it writes.
   - **A place that is right as it is** needs no change. Say so in a comment. The text
     of the pull request belongs to the workflow, which writes it again.
3. **Read the changelog's "Behavior changes"** for the versions in between. What no
   code can show is only there:
   <https://github.com/fitzzero/quickdraw/blob/main/CHANGELOG.md>.
4. **Run the app's own checks**: format, lint, typecheck, tests and build.
5. **Push to the same branch.** From then on the workflow leaves the branch alone, and
   merges neither it nor a later version by itself. When a newer version comes, it opens
   another pull request and this one stays open: finish one of them and close the other.

To see the list again, run it on the base branch, where it writes nothing:
`bunx @fitzzero/quickdraw-codemod@latest upgrade . --check`.

## Upgrade without a pull request

On a clean working tree, at the root of the repository:

```bash
bunx @fitzzero/quickdraw-codemod@latest upgrade . --dry-run   # what it would change
bunx @fitzzero/quickdraw-codemod@latest upgrade .
```

Exit code 0 means that nothing is left, and 3 that something is: go on with step 2
above. Right after a release npm can be without some of its files. The command says
so, and works some minutes later.

## Install the daily workflow

1. **Write `.github/workflows/quickdraw-upgrade.yml`:**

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

2. **Set what differs in this app**, under `with`:

   | Input           | Default  | What it is                                                             |
   | --------------- | -------- | ---------------------------------------------------------------------- |
   | `base`          | `dev`    | The branch that the pull requests go into                              |
   | `ci`            | `ci.yml` | The app's CI, a file in `.github/workflows`                            |
   | `merge-patches` | `false`  | Merge a patch release by itself, [as below](#when-it-merges-by-itself) |

3. **Give the CI a `workflow_dispatch:`** under `on:`, if it has none. GitHub holds
   back the CI of a pull request that a workflow opened until a person presses
   "Approve workflows to run". So the workflow starts the CI itself, and that one
   runs at once.
4. **Ask an admin of the repository to turn on one setting**: Settings, Actions,
   General, "Workflow permissions", "Allow GitHub Actions to create and approve pull
   requests". It's off by default, and without it no pull request can be opened. With
   `merge-patches: true`, squash merges have to be allowed too (Settings, General).
5. **Merge it, up to the default branch**, and start it once with "Run workflow" in
   the Actions tab.

Know these before you install it:

- **It only works from the default branch.** GitHub runs a schedule, and shows "Run
  workflow", only for a file that is there. Where `main` is the default and pull
  requests go into `dev`, it begins with the app's next release.
- **In a public repository GitHub switches a schedule off** after 60 days without
  activity. The Actions tab says so, and has the button that turns it on again.
- **GitHub doesn't show the CI that the workflow starts** on the pull request, and
  doesn't count it for required checks. The text of the pull request links to it and
  shows how it went. So **in an app whose base branch requires checks nothing merges by
  itself**: a person has to approve the waiting runs first. Where it has a merge queue,
  only a person can merge.
- **What the CI binds to `pull_request` doesn't run for such a pull request** until
  somebody approves those runs, a check for new security advisories for example. Look
  at the CI for `github.event_name == 'pull_request'`. With `merge-patches: true` a
  patch is merged without those checks.
- **What the CI keeps from pull requests does run**, before anybody looked, and with the
  CI's secrets: a job with `github.event_name != 'pull_request'`, a deployment for
  example. Bind such a job to its branch, `github.ref == 'refs/heads/main'`.
- **A merge by the workflow starts no `on: push` workflow**, so a site that is
  deployed from the base branch updates with the next push. The workflow starts the CI
  on the base branch itself. With `base: main` that includes every job that the CI file
  binds to `main`, a deployment for example, right after a merge that nobody watched.
- **Packages from a private registry can't be installed**, because the workflow hands
  over no secret.
- **`merge-patches: true` trusts all code that runs in the job `upgrade`**: quickdraw's
  command, the app's `docs:generate` and what the two load. That job says whether
  something is left to do, and writes `bun.lock`. Nobody looks at either before it's on
  the base branch.

### What it does with a pull request

- **Leaves it alone** once somebody else pushed to its branch.
- **Doesn't open it again** once somebody closed it, or merged and reverted it.
  Reopen a closed one to get the upgrade after all.
- **Replaces it** when a newer version is out. One that the workflow closed itself can
  come back.
- **Tries again** when its CI isn't green and the base branch has new commits: the next
  run puts the upgrade on them and starts the CI again.

### When it merges by itself

With `merge-patches: true`, on a later run than the one that opened the pull request,
and only when all of this holds. Otherwise it waits for a person, and the notice of the
job `merge` says why.

- **It's a patch release for this app, and nothing else is in it**: quickdraw's versions
  in `package.json` files, `bun.lock`, the skill links and the generated pages in
  `docs/api`. It still gives exactly what the upgrade gives today.
- **Nothing is left to do by hand.**
- **The CI that the workflow started is green**, and no other run of it on this commit is
  red or still running. Runs that wait for an approval don't count. When one that a
  person approved was red, that counts on a new commit too, until a person approves one
  that is green.
- **Nobody said no.** These are a no: closing an upgrade pull request, turning it into a
  draft, asking for changes in a review, pushing to its branch, and taking an upgrade
  back that was on the base branch. After a no every version waits, until a person
  brought the base branch that version or a newer one, or took the no back: reopened the
  pull request, marked the draft as ready, or approved. A draft that the workflow closed
  since needs "Restore branch" and "Reopen" first. After a prerelease that you tried and
  closed, reopening doesn't help: as long as it's open, no patch comes at all.
- **All quickdraw packages of the base branch have the same version.** When they differ,
  somebody may have taken one back, core alone for example. One merge by a person makes
  them the same again.

### Try quickdraw before it's released

A second workflow file runs the app's own checks with quickdraw's unreleased `dev`.
It opens nothing. A red run means that the next release needs work here, or has a
bug: report it at <https://github.com/fitzzero/quickdraw/issues>.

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

`steps` names those of the four scripts `check`, `knip`, `build` and `test` that the
app's root `package.json` has. They run without a database, and without a secret.

## Let quickdraw's workflows check the app

The app's CI and its daily look for security advisories can come from quickdraw too. The
app keeps two small files, and a fix to the checks reaches it with the next release.

1. **Replace `.github/workflows/ci.yml`:**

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

   Look for a script `test:ci` in the app's root `package.json` before you switch. The
   workflow runs that script in place of all other tests, on every machine, with
   `--shard=<machine>/<machines>`. Rename one that was made for something else.

   Keep a job that only this app has, a deployment for example, in the same file beside
   `ci`. `needs: ci` makes it wait for all of the checks.

2. **Replace or add `.github/workflows/advisories.yml`:**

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

   It fails while `base` has an open advisory, and keeps one issue that lists them. It
   only works from the default branch, as every schedule does.

3. **Move the ignored advisories** to `auditIgnore` in the root `package.json`, and call
   the command there. Then take `scripts/audit.mjs` and its test out.

   ```json
   {
     "scripts": { "audit": "quickdraw-audit" },
     "auditIgnore": [
       {
         "id": "GHSA-g7r4-m6w7-qqqr",
         "package": "esbuild",
         "copy": "tsup's own esbuild 0.27, the only affected copy",
         "reason": "low: only esbuild's development server is affected, and tsup never starts it",
         "until": "tsup moves to esbuild 0.28.1 or later"
       }
     ]
   }
   ```

   All five fields are needed. Ignore an advisory only while no release fixes it and it
   doesn't reach the app: an update, or a line in `overrides`, comes first. An entry that
   matches nothing any more fails the audit.

4. **Rename the required checks**, if the branch protection or a ruleset names any. They
   have the caller's job in front now: `build` is `ci / build`, `test (1)` is
   `ci / test (1)` and `browser-tests` is `ci / browser-tests`. A name that no longer
   comes keeps every pull request waiting. Require `ci / discover` too: when it fails,
   the jobs that wait for it are skipped, and GitHub counts a skipped check as passed.

What can be set under `with` in `ci.yml`:

| Input              | Default | What it is                                                                 |
| ------------------ | ------- | -------------------------------------------------------------------------- |
| `base`             | `dev`   | The branch that work goes into                                             |
| `release-branch`   | `main`  | A pull request into it fails on every open advisory, any other on new ones |
| `migrations`       | `auto`  | Whether a migration is missing. `auto`: with a `prisma/schema.prisma`      |
| `images`           | `auto`  | The Docker images build and start. `auto`: with an `apps/api/Dockerfile`   |
| `cloudflare`       | `auto`  | The Worker. `auto`: with a script `build:cloudflare`                       |
| `test-machines`    | `2`     | Over how many machines the tests are split. `0` runs none                  |
| `browser-machines` | `6`     | The same for the browser tests, the root's script `test:browser`           |

`migrations`, `images` and `cloudflare` also take `true` and `false`. `advisories.yml` has
`base`, and `title` for the issue's title. An app that has only `main` sets
`base: main` and `release-branch: ""` in `ci.yml`.

- **It runs the app's own scripts**: `check:ci`, or `check` without it, `build`,
  `build-storybook`, `db:generate`, and the script `test` of every workspace, each on
  one machine. What it runs of `apps/api` depends on that folder's scripts:
  - With `test:unit`, that script and the integration tests (`src/**/*.int.test.ts`, with
    `vitest.int.config.ts`) are split over all machines, and `test` doesn't run.
  - With `test` and no `test:unit`, `test` runs whole on one machine. It has to run the
    integration tests too, and a notice says so when there are any.
  - With neither, only the integration tests run, split over all machines.
- **A root script `test:ci` replaces that split.** It runs alone, on every machine, and
  gets `--shard=<machine>/<machines>`.
- **It gives no secret to a job.** A check that needs one stays in the app's own file.
