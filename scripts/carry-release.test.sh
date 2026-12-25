#!/usr/bin/env bash
# Tests for scripts/carry-release.sh. Run from anywhere:
#   bash scripts/carry-release.test.sh
# Each case builds a throwaway repository with the history a release leaves:
# `dev` merged into `main`, Conveyor's merge of `main` back into `dev`, then
# the version commit on `main`, isolated from the caller's git config.
set -euo pipefail
export LC_ALL=C

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/carry-release.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com

failures=0
status=0
err=""
repo=""
before=""

report() {
  if [ "$1" = ok ]; then
    echo "ok   - $2"
  else
    echo "FAIL - $2"
    echo "       exit $status, stderr: '$err'"
    failures=$((failures + 1))
  fi
}

# check <description> <command...>: the command succeeds.
check() {
  local description="$1"
  shift
  if "$@" > /dev/null 2>&1; then report ok "$description"; else report fail "$description"; fi
}

g() { git -C "$repo" "$@"; }

# carry <version>: runs the script on dev for main's tip, capturing its status
# and stderr, and dev's tip from before in $before.
carry() {
  g checkout -q dev
  before="$(g rev-parse HEAD)"
  status=0
  (cd "$repo" && bash "$script" "$(g rev-parse main)" "$1") > /dev/null 2> "$tmp/stderr" || status=$?
  err="$(cat "$tmp/stderr")"
}

expect_exit() {
  if [ "$status" -eq "$1" ]; then report ok "$2"; else report fail "$2 (wanted exit $1)"; fi
}

version_is() { [ "$(jq -r .version "$repo/package.json")" = "$1" ]; }
says() { [[ "$err" == *"$1"* ]]; }
clean() { [ -z "$(g status --porcelain)" ]; }

# has_in_order <text>...: the CHANGELOG has these lines, in this order.
has_in_order() {
  local at=0 line
  for text in "$@"; do
    line="$(grep -nxF -- "$text" "$repo/CHANGELOG.md" | head -n 1 | cut -d: -f1)"
    [ -n "$line" ] && [ "$line" -gt "$at" ] || return 1
    at="$line"
  done
}

save() {
  g add -A
  g commit -qm "$1"
}

set_version() {
  printf '{\n  "name": "made",\n  "version": "%s",\n  "type": "module"\n}\n' "$1" > "$repo/package.json"
}

# bump <version>: the workflow's version commit, on main: the manifest, and
# the date on `## [Unreleased]` when there is one.
bump() {
  g checkout -q main
  set_version "$1"
  sed -i.bak "s/^## \[Unreleased\]$/## [$1] - 2026-01-02/" "$repo/CHANGELOG.md"
  rm "$repo/CHANGELOG.md.bak"
  save "chore(release): $1"
}

# changelog <line>...: a CHANGELOG with these lines above the 5.0.1 section.
changelog() {
  {
    printf '# Changelog\n\n'
    [ "$#" -eq 0 ] || printf '%s\n' "$@"
    printf '## [5.0.1] - 2026-01-01\n\n### Server\n\n- the first change\n'
  } > "$repo/CHANGELOG.md"
}

# merge_release: dev's release merges into main.
merge_release() {
  g checkout -q main
  g merge -q --no-ff -m "Merge the release" dev
}

# sync: Conveyor's merge of main back into dev, which always comes before the
# version commit.
sync() {
  g checkout -q dev
  g merge -q --no-ff -m "chore: sync main into dev after release merge" main
}

# seed <name>: 5.0.1 on main and dev, and on dev a change with its entry under
# `## [Unreleased]`. $repo is set to it.
seed() {
  repo="$tmp/$1"
  mkdir -p "$repo"
  git init -q "$repo"
  g symbolic-ref HEAD refs/heads/main
  set_version 5.0.1
  changelog
  save "seed 5.0.1"
  g checkout -qb dev
  echo 'export const second = 2;' > "$repo/second.ts"
  changelog '## [Unreleased]' '' '### Server' '' '- the second change' ''
  save "the second change"
}

# --- the release Conveyor always leaves --------------------------------------

seed synced
merge_release
sync
bump 5.0.2
g checkout -q dev
check "the release commit does not fast-forward dev" \
  eval '! g merge-base --is-ancestor dev main'
carry 5.0.2
expect_exit 0 "a release merges into a dev that has Conveyor's merge commit"
check "dev is at the released version" version_is 5.0.2
check "dev's changelog has the release's heading" \
  has_in_order '## [5.0.2] - 2026-01-02' '- the second change' '## [5.0.1] - 2026-01-01'
check "it is a merge of dev and the release" \
  test "$(g rev-parse HEAD^1 HEAD^2)" = "$before"$'\n'"$(g rev-parse main)"
check "the merge says what it brings" \
  test "$(g log -1 --format=%s)" = "chore(release): bring 5.0.2 back to dev"

merged="$(g rev-parse dev)"
carry 5.0.2
expect_exit 0 "a second run has nothing to merge"
check "and commits nothing" test "$(g rev-parse HEAD)" = "$merged"

# --no-ff: a dev with nothing of its own still gets a merge commit.
seed behind
merge_release
g checkout -q dev
bump 5.0.2
carry 5.0.2
expect_exit 0 "a dev that could fast-forward"
check "gets a merge commit too" g rev-parse --verify --quiet HEAD^2

# --- a new entry under Unreleased ---------------------------------------------

# The release's section had its version already, so dev's Unreleased is new.
seed unreleased
changelog '## [5.0.2] - 2026-01-02' '' '### Server' '' '- the second change' ''
save "head the entry"
merge_release
sync
changelog '## [Unreleased]' '' '### Client' '' '- the third change' '' \
  '## [5.0.2] - 2026-01-02' '' '### Server' '' '- the second change' ''
save "the third change"
bump 5.0.2
carry 5.0.2
expect_exit 0 "dev has a new entry under Unreleased"
check "the entry stays under Unreleased" \
  has_in_order '## [Unreleased]' '- the third change' '## [5.0.2] - 2026-01-02' '- the second change'
check "and dev is at the released version" version_is 5.0.2

# A release whose changes wrote no entry has no section to compare.
seed silent
changelog
save "drop the entry"
merge_release
sync
changelog '## [Unreleased]' '' '- the third change' ''
save "the third change"
bump 5.0.2
carry 5.0.2
expect_exit 0 "a release without a changelog section"
check "leaves dev's Unreleased alone" has_in_order '## [Unreleased]' '- the third change'

# --- what needs a person ------------------------------------------------------

seed hand-bumped
merge_release
sync
set_version 5.1.0
save "take 5.1.0"
bump 5.0.2
carry 5.0.2
expect_exit 3 "a version bumped by hand on dev conflicts"
check "it names the file" says package.json
check "dev is where it was" test "$(g rev-parse HEAD)" = "$before"
check "and the tree is clean" clean

# The bump dates the Unreleased heading, and a card's entry that reached dev
# after the release was cut goes with it, without a conflict.
seed late-entry
merge_release
sync
changelog '## [Unreleased]' '' '### Server' '' '- the second change' '- the third change' ''
save "the third change"
bump 5.0.2
carry 5.0.2
expect_exit 4 "an entry added to the section the release shipped"
check "it prints the entry" says '- the third change'
check "and not the ones the release has" eval '! says "- the second change"'
check "and calls it extra" says 'Extra, though 5.0.2 did not'
check "and nothing missing" eval '! says Missing'
check "the merge is made, for a person to finish" version_is 5.0.2

merged="$(g rev-parse dev)"
carry 5.0.2
expect_exit 4 "the same section on a second run, with nothing to merge"
check "and commits nothing more" test "$(g rev-parse HEAD)" = "$merged"

# A card taken back on dev in between takes its entry along.
seed taken-back
changelog '## [Unreleased]' '' '### Server' '' '- the second change' '- the third change' ''
save "the third change"
merge_release
sync
changelog '## [Unreleased]' '' '### Server' '' '- the second change' ''
save "take the third change back"
bump 5.0.2
carry 5.0.2
expect_exit 4 "an entry that shipped and is missing on dev"
check "it prints the missing entry" says '- the third change'
check "and calls it missing" says 'Missing, though 5.0.2 shipped'
check "and nothing extra" eval '! says Extra'

# --- dev has the release commit before the job looks --------------------------

# Somebody solved the conflict and overlooked the entry; then the job runs again.
seed half-solved
merge_release
sync
set_version 5.1.0
changelog '## [Unreleased]' '' '### Server' '' '- the second change' '- the third change' ''
save "take 5.1.0, and the third change"
bump 5.0.2
carry 5.0.2
expect_exit 3 "a conflict and a late entry are a conflict first"
g merge -q main > /dev/null 2>&1 || true
set_version 5.1.0
save "solve the conflict only"
carry 5.0.2
expect_exit 4 "a run after somebody solved only the conflict"
check "it prints the late entry" says '- the third change'

# Conveyor's sync ran late, or again, and took the version commit with it.
seed synced-first
merge_release
changelog '## [Unreleased]' '' '### Server' '' '- the second change' '- the third change' ''
g stash -q
g checkout -q dev
g stash pop -q
save "the third change"
bump 5.0.2
sync
check "dev has the release commit already" g merge-base --is-ancestor main dev
carry 5.0.2
expect_exit 4 "a sync that brought the version commit first"
check "it prints the entry the sync misfiled" says '- the third change'
check "and commits nothing" test "$(g rev-parse HEAD)" = "$before"

# --- an earlier release that dev got as one squashed commit -------------------

# A release that dated no heading, brought back in a pull request that was
# squashed: dev has its content and not its history, so the next merges start
# from before it. (A release that did date `## [Unreleased]` must not come back
# this way: docs/releasing.md.)
seed squashed
changelog
echo '- the second change' >> "$repo/CHANGELOG.md"
save "write the entry under the last version"
merge_release
sync
bump 5.0.2
g checkout -q dev
g merge -q --squash main > /dev/null 2>&1
changelog '## [5.0.2] - 2026-01-02' '' '### Server' '' '- the second change' ''
save "bring 5.0.2 back, squashed"
check "dev does not have the earlier release's commit" eval '! g merge-base --is-ancestor main dev'
echo 'export const third = 3;' > "$repo/third.ts"
changelog '## [Unreleased]' '' '### Client' '' '- the third change' '' \
  '## [5.0.2] - 2026-01-02' '' '### Server' '' '- the second change' ''
save "the third change"
merge_release
sync
bump 5.0.3
carry 5.0.3
expect_exit 0 "a release after one that dev got squashed"
check "dev is at the later version" version_is 5.0.3
check "with both releases in its changelog" has_in_order \
  '## [5.0.3] - 2026-01-02' '- the third change' '## [5.0.2] - 2026-01-02' '- the second change'

# --- what it refuses ----------------------------------------------------------

seed refused
carry ""
expect_exit 1 "an empty version"
status=0
(cd "$repo" && bash "$script" 0123456789 5.0.2) > /dev/null 2> "$tmp/stderr" || status=$?
err="$(cat "$tmp/stderr")"
expect_exit 1 "a commit that does not exist"
bump 5.0.2
g checkout -q dev
echo 'dirty' >> "$repo/second.ts"
carry 5.0.2
expect_exit 1 "a tree with uncommitted changes"

if [ "$failures" -eq 0 ]; then
  echo "carry-release.test: all cases passed"
else
  echo "carry-release.test: $failures case(s) failed" >&2
  exit 1
fi
