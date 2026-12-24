#!/usr/bin/env bash
# Merges a release commit back into `dev`, on a checkout of it.
#
# When a release takes its version by machine (scripts/auto-release.sh), the
# commit that writes it is made on `main`, after the release was merged there.
# Until `dev` has that commit it sits at the last version, its changelog still
# heads what shipped `## [Unreleased]` or by the last version, and the next
# entry lands under a release that is already out. .github/workflows/publish.yml
# runs this in a job of its own, after the bump.
#
# It is a merge and never a push of the release commit itself: Conveyor merges
# `main` back into `dev` seconds after a release merge, before the bump is
# committed, so `dev` always has a commit `main` does not and never
# fast-forwards.
#
# A merge without a conflict can still be wrong. When a card reached `dev`
# after the release was cut and wrote its entry under `## [Unreleased]`, the
# merge renames that heading and the entry lands in a release that does not
# have the change. An entry can also go missing: a card taken back on `dev` in
# between takes its entry out of a release that did ship it. So the release's
# changelog section is compared afterwards, also when HEAD had the commit
# already: Conveyor's sync may have brought it, or a person who solved the
# conflict and overlooked the section.
#
# Usage, on a clean checkout of origin/dev:
#   bash scripts/carry-release.sh <sha> <version>
#
# It commits the merge on HEAD and pushes nothing. Exit codes:
#
#   0  HEAD has the release, merged now or before, and its changelog section
#   1  it could not run (bad arguments, a dirty tree, no such commit)
#   3  the merge conflicts; HEAD and the tree are as they were
#   4  HEAD has the release, merged now or before, but its changelog section
#      is not the one that shipped; the lines missing and the extra ones are
#      printed
set -euo pipefail
export LC_ALL=C

fail() {
  echo "carry-release: $*" >&2
  exit 1
}

note() {
  echo "carry-release: $*" >&2
}

[ "$#" -eq 2 ] || fail "usage: carry-release.sh <sha> <version>"
version="$2"
[ -n "$version" ] || fail "the version is empty"

root="$(git rev-parse --show-toplevel 2> /dev/null)" || fail "not inside a git repository"
cd "$root"
sha="$(git rev-parse --verify --quiet "$1^{commit}")" || fail "there is no commit '$1' here"
[ -z "$(git status --porcelain --untracked-files=no)" ] || fail "the working tree has uncommitted changes"

if git merge-base --is-ancestor "$sha" HEAD; then
  note "HEAD already has $version ($sha): nothing to merge."
# --no-verify: a merge that only moves version strings and a heading, made
# where husky's hooks may not be installed.
elif ! git merge --no-ff --no-edit --no-verify \
  -m "chore(release): bring $version back to dev" "$sha" >&2; then
  conflicts="$(git diff --name-only --diff-filter=U)"
  [ -n "$conflicts" ] || fail "git could not merge $sha"
  git merge --abort
  note "$version does not merge cleanly. In conflict:"
  printf '%s\n' "$conflicts" | sed 's/^/carry-release:   /' >&2
  exit 3
else
  note "merged $version ($sha)."
fi

# section <commit>: the lines of its CHANGELOG under `## [<version>]`, the
# heading included and blank lines left out. Nothing when it has no such
# section: a release whose changes wrote no entry.
section() {
  git show "$1:CHANGELOG.md" | awk -v heading="## [$version]" '
    /^## / { inside = (index($0, heading) == 1) }
    inside && NF
  '
}

released="$(section "$sha")" || fail "could not read the CHANGELOG of $sha"
carried="$(section HEAD)" || fail "could not read the merged CHANGELOG"
difference="$(diff <(printf '%s\n' "$released") <(printf '%s\n' "$carried") || true)"
if [ -z "$difference" ]; then
  exit 0
fi

# list <diff marker> <what they are>: the lines on that side, if any.
list() {
  local lines
  lines="$(printf '%s\n' "$difference" | sed -n "s/^$1 //p")"
  [ -n "$lines" ] || return 0
  note "$2"
  printf '%s\n' "$lines" | sed 's/^/carry-release:   /' >&2
}
note "the changelog section '## [$version]' is not the one that shipped."
list '<' "Missing, though $version shipped with them:"
list '>' "Extra, though $version did not ship with them:"
exit 4
