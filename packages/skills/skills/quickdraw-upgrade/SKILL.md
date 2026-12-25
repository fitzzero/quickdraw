---
name: quickdraw-upgrade
description: Take a quickdraw 5.x app to a newer 5.x release - finish an upgrade pull request that has notes left (a branch named quickdraw/<version>), run the upgrade by hand, or install the daily workflow that opens those pull requests. Use when asked to "finish the quickdraw upgrade", "update quickdraw", "get quickdraw releases automatically", or when a pull request says "Left to do by hand". For a 4.x app use quickdraw-migrate-v5.
---

# Upgrade a quickdraw 5.x app

`quickdraw-codemod upgrade` does what a machine can do: it sets the version,
installs it, links the skills, makes the safe edits and generates the API docs. It
prints the rest as a list, with file and line. An app with
[the daily workflow](#install-the-daily-workflow) gets all of that as a pull request
from the branch `quickdraw/<version>`.

## Finish a pull request that has notes left

1. **Check out its branch** and install: `git switch quickdraw/<version>`, then
   `bun install`.
2. **Work through "Left to do by hand"** in the pull request's text. Each entry says
   what changed, what to do and where. Do every place it names, because an error at
   start-up shows only the first one.
   - **A note about access is a decision.** `rowless`, `requires`, `reads` and
     `editable` say who may do what. Find out what the code allows today and keep
     exactly that. When you can't tell, ask.
   - **"`<command>` failed"** means that this command has to run again once the app
     works, `bun run docs:generate` for example. Commit what it writes.
   - **A place that is right as it is** needs no change. Say so in the pull request.
3. **Read the changelog's "Behavior changes"** for the versions in between. What no
   code can show is only there:
   <https://github.com/fitzzero/quickdraw/blob/main/CHANGELOG.md>.
4. **Run the app's own checks**: format, lint, typecheck, tests and build.
5. **Push to the same branch.** From then on the workflow leaves the branch alone, and
   never merges it by itself. When a newer version comes, it opens another pull
   request and this one stays open: finish one of them and close the other.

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

   | Input           | Default  | What it is                                                                |
   | --------------- | -------- | ------------------------------------------------------------------------- |
   | `base`          | `dev`    | The branch that the pull requests go into                                 |
   | `ci`            | `ci.yml` | The app's CI, a file in `.github/workflows`                               |
   | `merge-patches` | `false`  | Merge a patch release by itself, once its CI is green and nothing is left |

3. **Give the CI a `workflow_dispatch:`** under `on:`, if it has none. GitHub holds
   back the CI of a pull request that a workflow opened until a person presses
   "Approve workflows to run". So the workflow starts the CI itself, and that one
   runs at once.
4. **Ask an admin of the repository to turn on one setting**: Settings, Actions,
   General, "Workflow permissions", "Allow GitHub Actions to create and approve pull
   requests". It's off by default, and without it no pull request can be opened.
5. **Merge it, up to the default branch**, and start it once with "Run workflow" in
   the Actions tab.

Know these before you install it:

- **It only works from the default branch.** GitHub runs a schedule, and shows "Run
  workflow", only for a file that is there. Where `main` is the default and pull
  requests go into `dev`, it begins with the app's next release.
- **In a public repository GitHub switches a schedule off** after 60 days without
  activity. The Actions tab says so, and has the button that turns it on again.
- **What the CI binds to `pull_request` doesn't run for such a pull request** until
  somebody approves those runs, a check for new security advisories for example. Look
  at the CI for `github.event_name == 'pull_request'`. With `merge-patches: true` a
  patch is merged without those checks.
- **A merge by the workflow starts no `on: push` workflow**, so a site that is
  deployed from the base branch updates with the next push.

### What it does with a pull request

- **Merges it by itself** only with `merge-patches: true`, on the run after the one
  that opened it, and only when all of this holds: the release is a patch for this
  app, nothing is left to do, nobody else pushed to it, it still gives what the
  upgrade gives today, and the CI that the workflow started is green. The log of the
  job `merge` says what was missing. To hold one back, turn it into a draft.
- **Leaves it alone** once somebody else pushed to its branch.
- **Doesn't open it again** once somebody closed it, or merged and reverted it.
  Reopen a closed one to get the upgrade after all.
- **Replaces it** when a newer version is out.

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
