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
# have the change. So the release's changelog section is compared afterwards.
#
# Usage, on a clean checkout of origin/dev:
#   bash scripts/carry-release.sh <sha> <version>
#
# It commits the merge on HEAD and pushes nothing. Exit codes:
#
#   0  HEAD has the release: merged, or it was there already
#   1  it could not run (bad arguments, a dirty tree, no such commit)
#   3  the merge conflicts; HEAD and the tree are as they were
#   4  merged, but the release's changelog section has lines on HEAD that the
#      release does not have; they are printed, and HEAD is the merge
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
  exit 0
fi

# --no-verify: a merge that only moves version strings and a heading, made
# where husky's hooks may not be installed.
if ! git merge --no-ff --no-edit --no-verify \
  -m "chore(release): bring $version back to dev" "$sha" >&2; then
  conflicts="$(git diff --name-only --diff-filter=U)"
  [ -n "$conflicts" ] || fail "git could not merge $sha"
  git merge --abort
  note "$version does not merge cleanly. In conflict:"
  printf '%s\n' "$conflicts" | sed 's/^/carry-release:   /' >&2
  exit 3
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
extra="$(diff <(printf '%s\n' "$released") <(printf '%s\n' "$carried") | sed -n 's/^> //p' || true)"
if [ -n "$extra" ]; then
  note "merged, but '## [$version]' now has lines that $version did not ship with:"
  printf '%s\n' "$extra" | sed 's/^/carry-release:   /' >&2
  exit 4
fi

note "merged $version ($sha)."
