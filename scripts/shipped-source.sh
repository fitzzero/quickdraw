#!/usr/bin/env bash
# Prints the shipped source that changed between two commits, a path a line,
# and nothing when none did.
#
# Shipped source is what npm would hand a consumer, by the `files` list of each
# package.json. Two callers read it here, so that they agree: a release asks
# what changed since the last one (scripts/auto-release.sh), and a pull request
# what it changes itself (`template-changes` in .github/workflows/ci.yml).
#
# Usage: bash scripts/shipped-source.sh <from> <to>
set -euo pipefail
export LC_ALL=C

# Tests, generated output and documentation are cut out below, with one
# exception — @fitzzero/quickdraw-skills ships its rules and skills AS Markdown,
# so .md is shipped source there (conveyor makes the same exception for
# @rallycry/conveyor-skills, whose payload is also Markdown). A manifest counts:
# it carries the dependencies and the export map.
SHIPPED_PATHS=(
  packages/core/src
  packages/core/package.json
  packages/lint/plugin
  packages/lint/bin
  packages/lint/oxlint.base.jsonc
  packages/lint/oxlint.template.jsonc
  packages/lint/package.json
  packages/skills/rules
  packages/skills/skills
  packages/skills/hooks
  packages/skills/bin
  packages/skills/package.json
  packages/codemod/src
  packages/codemod/bin
  packages/codemod/package.json
)
NOT_SHIPPED='(\.test\.tsx?$|\.test-d\.ts$|/__tests__/|/test/|/dist/)'

if [ "$#" -ne 2 ]; then
  echo "usage: bash scripts/shipped-source.sh <from> <to>" >&2
  exit 1
fi
cd "$(git rev-parse --show-toplevel)"
# On its own line: a comparison that fails must not look like no change.
changed="$(git diff --name-only "$1" "$2" -- "${SHIPPED_PATHS[@]}")"
printf '%s\n' "$changed" \
  | { grep -Ev "$NOT_SHIPPED" || true; } \
  | awk 'NF && (!/\.md$/ || /^packages\/skills\//)'
