#!/usr/bin/env bash
# The `merge` job of .github/workflows/upgrade-app.yml: merges the pull request that
# an earlier run opened, when it's sure about it. Nobody watches this, so whatever
# is missing or can't be told is a reason not to merge, and the log has them all.
#
# It goes by what it finds itself: the lockfiles, the commit, its CI, and what the
# upgrade gives today. Never by the title, the text or a label, which others can
# change. A draft is never merged, so that is how a person holds one back.
#
# Usage, in a checkout of the app with its whole history:
#   bash scripts/upgrade-app-merge.sh <upgrade.patch>
#
# The environment: GH_TOKEN, GH_REPO, BASE (the branch), BASE_SHA (its commit that
# the patch is for), LEFT (whether today's upgrade leaves something by hand) and CI_FILE
# (the name of the app's CI). stdout is the job's output, merged=true|false.
set -euo pipefail

# shellcheck source=scripts/upgrade-app-lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/upgrade-app-lib.sh"

[ "$#" -eq 1 ] || fail "usage: upgrade-app-merge.sh <upgrade.patch>"

# leave <why>...: ends the run without a merge.
leave() {
  notice "Merged nothing: $1"
  shift
  [ "$#" -eq 0 ] || printf -- '- %s\n' "$@" >&2
  echo "merged=false"
  exit 0
}

patch="$(realpath "$1")"
read_input
tree="$(upgraded_tree "$BASE_SHA" "$patch")" || leave "the upgrade's patch can't be used."
version="$(locked_version "$tree")" || leave "the upgrade's lockfile has no single version."
branch="quickdraw/$version"

pull="$(pulls state=open "base=$BASE" | jq -c --arg branch "$branch" 'map(select(.head.ref == $branch))')"
[ "$(jq length <<< "$pull")" -eq 1 ] \
  || leave "no earlier run has a pull request open for $version."
number="$(jq -r '.[0].number' <<< "$pull")"
head="$(head_of "$branch")"

reasons=()
no() { reasons+=("$1"); }

if [ -z "$head" ] || [ "$(jq -r '.[0].head.sha' <<< "$pull")" != "$head" ]; then
  leave "#$number changed while this run looked at it."
fi
[ "$(jq -r '.[0].draft' <<< "$pull")" = false ] || no "It is a draft."
[ "$LEFT" = false ] || no "Something is left to do by hand."
[ "$(git rev-parse "refs/remotes/origin/$BASE")" = "$BASE_SHA" ] \
  || no "$BASE got a new commit during this run."

[ "$(locked_version "$head" || true)" = "$version" ] || no "Its lockfile does not have $version alone."
size="$(size_from "$BASE_SHA" "$version" || echo unsure)"
[ "$size" = patch ] \
  || no "It is no patch release for this app, which has $(locked "$BASE_SHA" | paste -sd ' ' -) (size: $size)."

if is_own "$head" "$version"; then
  # What the commit says about itself could be made up, what it does can't.
  gives "$BASE_SHA" "$head" "$tree" \
    || no "Merging it gives something else than the upgrade gives today. This run brings it up to date."
else
  no "Somebody else pushed to it."
fi

runs="$(ci_runs "$head")" || leave "GitHub did not say how the CI of #$number went."
if [ "$(jq length <<< "$runs")" -eq 0 ]; then
  no "No run of $CI_FILE was started for its commit. The ones that wait for an approval don't count."
elif [ "$(jq 'all(.status == "completed" and .conclusion == "success")' <<< "$runs")" != true ]; then
  no "$CI_FILE is not green for its commit: $(jq -r 'map(.conclusion // .status) | join(", ")' <<< "$runs")."
fi

[ "${#reasons[@]}" -eq 0 ] || leave "#$number (quickdraw $version) waits for a person or a later run." "${reasons[@]}"

# --match-head-commit: GitHub refuses when somebody pushed since.
if ! gh pr merge "$number" --repo "$GH_REPO" --squash --match-head-commit "$head" \
  --subject "$(commit_subject "$version") (#$number)" --body "" >&2; then
  warn "GitHub did not merge #$number (quickdraw $version). Its reason is above: a rule of $BASE for example, or squash merges that are off."
  echo "merged=false"
  exit 0
fi
notice "Merged #$number: quickdraw $version, a patch release with nothing left to do and a green $CI_FILE."
echo "merged=true"
git push --quiet --force-with-lease="refs/heads/$branch:$head" origin ":refs/heads/$branch" \
  || say "$branch was not deleted. GitHub may have done it already."
