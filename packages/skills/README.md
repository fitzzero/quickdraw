# @fitzzero/quickdraw-skills

Agent rules, skills and hooks for quickdraw 5.0 apps, and the `quickdraw-skills link`
command that wires them into an app's `.claude/` directory. Every app reads
the same guidance, written against the API as built, and it updates with
the package instead of drifting per app.

```bash
bun add -d @fitzzero/quickdraw-skills
```

```jsonc
// package.json
{
  "scripts": {
    "prepare": "quickdraw-skills link",
  },
}
```

Add the package to the repo's root `package.json`, so it installs at
`node_modules/@fitzzero/quickdraw-skills` and the links stay the same
whatever the version.

## What it links

| Link                                   | What it holds                                                                                                                                                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.claude/rules/quickdraw-services.md`  | contracts, `defineService`, tracked writes, derived frames, `affects`, `ctx.touch`, kits                                                                                                                           |
| `.claude/rules/quickdraw-access.md`    | access forms, row policies, service grants, failing closed, one policy on every surface                                                                                                                            |
| `.claude/rules/quickdraw-client.md`    | the typed client, live entities and collections, views, optimistic mutations, `watch`                                                                                                                              |
| `.claude/rules/quickdraw-testing.md`   | `createTestApp`, access matrices, budgets, strict warnings, component tests                                                                                                                                        |
| `.claude/skills/quickdraw-new-service` | adding a service end to end: contract, service, registration, client, tests                                                                                                                                        |
| `.claude/skills/quickdraw-migrate-v5`  | moving a 4.x app to 5.0 with `@fitzzero/quickdraw-codemod` and the migration guide                                                                                                                                 |
| `.claude/skills/quickdraw-api-docs`    | describes on every contract member, and the API docs kept current: committed and checked, or regenerated on each push by the workflow file it ships (`docs-api.yml`, which an app copies into `.github/workflows`) |
| `.claude/skills/quickdraw-upgrade`     | moving a 5.x app to a newer release: finishing an upgrade pull request, and the daily workflow that opens them                                                                                                     |
| `.claude/hooks/no-bare-bun.mjs`        | a Claude Code hook that refuses `bun <script>` where `bun run <script>` is meant; runs once the settings name it (below)                                                                                           |

Each rule's `paths` frontmatter follows the quickdraw template's layout, so
Claude Code loads it while working on matching files: `quickdraw-services.md`
and `quickdraw-access.md` for `apps/api`, `quickdraw-client.md` for
`apps/web`, all three for the contracts in `packages/shared/src/contracts`
and `packages/shared/src/index.ts` (services and client also for
`packages/shared/src/types`), and `quickdraw-testing.md` for test files, test
helpers (`testing.ts`) and vitest configs. The shared package's other
modules (game logic, math or codec helpers) load none of them.

## The bare-bun hook

`bun test`, `bun build` and `bun audit` run bun's own commands, even when
the `package.json` has a script of that name. `no-bare-bun.mjs` stops an
agent there: it refuses `bun <script>` for every script of the
`package.json` in the project's root, and tells the agent to use
`bun run <script>`. A script named after one of the commands an agent needs
bare (`bun install`, `bun add`, `bun link`, `bun x` and the like) is not
refused. It needs `node` on the PATH, and nothing else.

`quickdraw-skills link` links the hook and never edits your settings. To turn
it on, name it in `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "node \"${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/no-bare-bun.mjs\""
          }
        ]
      }
    ]
  }
}
```

An app with its own copy of the guard (`.claude/hooks/disallow-bare-bun.sh`)
deletes the copy and changes that one `command`. Before the first install the
link is dead, and Claude Code reports the hook's error without blocking the
command.

## The command

- `quickdraw-skills link` writes each link as a relative symlink into
  `node_modules/@fitzzero/quickdraw-skills`, in the project that installs
  the package: the nearest directory above the working directory with a
  `package.json` and `node_modules/@fitzzero/quickdraw-skills`, whatever
  `.git` is around it. It fails when there is none, and refuses to link
  into the home directory, whose `.claude` holds every project's settings.
  It replaces or prunes only
  links that point into this package (through
  `@fitzzero/quickdraw-skills/`, or landing in its directory): a real file
  or directory, or another package's link, is left alone with a warning,
  even under one of this package's names. That is how an app keeps its own
  version of a rule (with different `paths`, say): replace the link with a
  copy.
- It writes links only into real directories of the repo. When `.claude`,
  `.claude/skills`, `.claude/rules` or `.claude/hooks` is a symlink (to a shared or global
  directory, say) or resolves outside the repo, that kind is left alone
  with a warning, since relative links written through it would land
  elsewhere and resolve there.
- `quickdraw-skills link --check` changes nothing and exits 1 when a link is
  missing, stale (points elsewhere) or dangling, or when a link to a rule, skill or
  hook the package no longer ships is left; run it in CI.
- `quickdraw-skills link --check --strict` also exits 1 when a rule, skill or
  hook is left alone: a real file or directory or another package's link holds
  its place, or `.claude` or `.claude/<kind>` is a symlink. Plain `--check`
  only warns there, since that is how an app keeps its own version of a
  rule. Use `--strict` in the CI of an app that keeps no copies, so a local
  copy left behind after an upgrade fails the build. `--strict` without
  `--check` is a usage error (exit 2).

Commit the links. They are dead on a fresh clone, come alive at the first
install, and always show the installed version's text. Claude Code skips a
broken link.
