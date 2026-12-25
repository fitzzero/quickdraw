#!/usr/bin/env bash
# The `merge` job of .github/workflows/upgrade-app.yml: merges the pull request that
# an earlier run opened, when it's sure about it. Nobody watches this, so whatever is
# missing or can't be told is a reason to wait for a person, and its notice has them all.
#
# It goes by what it finds itself: the lockfiles, the commit, its CI, what people did
# with the upgrades so far, and what the upgrade gives today. Never by a title, a text
# or a label, which others can change. Only that nothing is left to do by hand (LEFT) it
# has to believe the job `upgrade`.
#
# Usage, in a checkout of the app with its whole history:
#   bash scripts/upgrade-app-merge.sh <upgrade.patch>
#
# The environment: GH_TOKEN, GH_REPO, BASE (the branch), BASE_SHA (its commit that the
# patch is for), LEFT and CI_FILE (the name of the app's CI). stdout is the job's
# output, merged=true|false.
set -euo pipefail

# shellcheck source=scripts/upgrade-app-lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/upgrade-app-lib.sh"

[ "$#" -eq 1 ] || fail "usage: upgrade-app-merge.sh <upgrade.patch>"

# leave <why>...: ends the run without a merge.
leave() {
  notice "Merged nothing: $*"
  echo "merged=false"
  exit 0
}

reasons=()
no() { reasons+=("$1"); }

patch="$(realpath "$1")"
read_input
tree="$(upgraded_tree "$BASE_SHA" "$patch")" || leave "the upgrade's patch can't be used."
version="$(locked_version "$tree")" || leave "the upgrade's lockfile has no single version."
branch="quickdraw/$version"

pulls="$(pulls state=all "base=$BASE")"
own="$(awk -v version="$version" '$2 == version && $3 == "open" { print $1 }' <<< "$pulls")"
[ -n "$own" ] || leave "no earlier run has a pull request open for $version."
head="$(head_of "$branch")"
if [ -z "$head" ] || ! grep -q "^$own .* $head " <<< "$pulls"; then
  leave "#$own changed while this run looked at it."
fi

# --- What it is: a patch release for this app, and nothing else ---------------

[ "$LEFT" = false ] || no "Something is left to do by hand."
size="$(size_from "$BASE_SHA" "$version" || echo unsure)"
[ "$size" = patch ] \
  || no "It is no patch release for this app, which has $(locked "$BASE_SHA" | paste -sd ' ' -) (size: $size)."
[ "$(locked_version "$head" || true)" = "$version" ] || no "Its lockfile does not have $version alone."
if is_own "$head" "$version"; then
  # What the commit says about itself could be made up, what it does can't.
  gives "$BASE_SHA" "$head" "$tree" \
    || no "Merging it gives something else than the upgrade gives today. This run brings it up to date."
else
  no "Somebody else pushed to it."
fi
more="$(extras "$BASE_SHA" "$tree" "$version")" || no "git did not say what it changes."
[ -z "$more" ] || no "It changes more than an upgrade does: $(paste -sd ' ' - <<< "$more")."
[ "$(git rev-parse "refs/remotes/origin/$BASE")" = "$BASE_SHA" ] \
  || no "$BASE got a new commit during this run."

# --- How its CI went ----------------------------------------------------------

went="$(ci_of "$head" "$branch")" || went="unknown"
read -r ci result address _ <<< "$went"
case "$ci" in
  green) ;;
  none) no "$CI_FILE has no result for its commit. Runs that wait for an approval don't count." ;;
  unknown) no "GitHub did not say how its CI went." ;;
  refused) no "The last run of $CI_FILE that a person let through was not green: $result, $address" ;;
  *) no "$CI_FILE is not green for its commit: $result, $address" ;;
esac

# --- What people say ----------------------------------------------------------

# What a person refused is in every later version too. So a no to any version that the
# base doesn't have holds, until a person brought it that version or a newer one. It has
# a version when all of its quickdraw packages do: somebody can take back core alone. A
# draft that `open` closed is still a draft, and a review stays too.
versions="$(locked "$BASE_SHA" | sorted | paste -sd ' ' -)"
has="${versions%% *}"
newest="$(newest_ever "$BASE_SHA")"
if [ "$has" != "$versions" ]; then
  no "The quickdraw packages of $BASE have different versions, $versions, so somebody may have taken one back."
elif older "$has" "$newest"; then
  no "$BASE had quickdraw $newest before, and somebody took it back."
fi
while read -r -u 3 number had state draft _; do
  if ! is_version "$had" || ! older "$has" "$had"; then continue; fi
  pull="#$number (quickdraw $had)"
  if [ "$state" = merged ]; then
    no "$pull was merged, and $BASE has $versions now."
  elif [ "$state" = open ] && [ "$number" != "$own" ]; then
    no "$pull is still open."
  elif [ "$state" = closed ] && who="$(closed_by "$number" || echo somebody)" && [ "$who" != "$BOT_NAME" ]; then
    no "$pull was closed by ${who:-somebody}."
  elif [ "$draft" != false ]; then
    no "$pull is a draft."
  else
    who="$(critics "$number" || echo somebody)"
    [ -z "$who" ] || no "$pull has a review that asks for changes, by $(paste -sd ' ' - <<< "$who")."
  fi
done 3<<< "$pulls"

[ "${#reasons[@]}" -eq 0 ] || leave "#$own (quickdraw $version) waits for a person or a later run." "${reasons[@]}"

# --- The merge ----------------------------------------------------------------

# It's merged when GitHub answers so. `gh pr merge` also succeeds when it only turns on
# auto-merge, as it does where the base has a merge queue. With `sha`, GitHub refuses
# when somebody pushed since.
answer="$(gh api -X PUT "repos/$GH_REPO/pulls/$own/merge" -f merge_method=squash -f "sha=$head" \
  -f "commit_title=$(commit_subject "$version") (#$own)" -f commit_message=)" || true
if [ "$(jq -r .merged <<< "$answer" || true)" != true ]; then
  why="$(jq -r '.message // empty | gsub("\\s+"; " ")' <<< "$answer" || true)"
  warn "GitHub did not merge #$own (quickdraw $version): ${why:-it gave no reason}"
  echo "merged=false"
  exit 0
fi
notice "Merged #$own: quickdraw $version, a patch release with nothing left to do and a green $CI_FILE."
echo "merged=true"
git push --quiet --force-with-lease="refs/heads/$branch:$head" origin ":refs/heads/$branch" \
  || say "$branch was not deleted. GitHub may have done it already."
# A merge with GitHub's token starts no `on: push` workflow, and the base can have
# commits that no CI has seen together with the upgrade.
gh workflow run "$CI_FILE" --repo "$GH_REPO" --ref "$BASE" >&2 \
  || fail "#$own is merged, but $CI_FILE was not started on $BASE. Start it by hand: nothing else tests this state."
say "Started $CI_FILE on $BASE."
