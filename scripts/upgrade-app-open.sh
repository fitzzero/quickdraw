#!/usr/bin/env bash
# The `open` job of .github/workflows/upgrade-app.yml: makes a pull request of the
# upgrade's patch, and starts the app's CI on it.
#
# It can run again at any time and does only what is missing. When the branch, the
# pull request and a CI run are there, it changes nothing. It commits anew only when
# a merge of the pull request would give something else than today's upgrade, because
# the base branch moved on for example.
#
# Usage, in a checkout of the app with its whole history:
#   bash scripts/upgrade-app-open.sh <upgrade.patch> <notes.md>
#
# The environment: GH_TOKEN, GH_REPO, BASE (the branch), BASE_SHA (its commit that
# the patch is for), LEFT (whether something is left to do by hand) and CI_FILE (the
# name of the app's CI).
set -euo pipefail

# shellcheck source=scripts/upgrade-app-lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/upgrade-app-lib.sh"

[ "$#" -eq 2 ] || fail "usage: upgrade-app-open.sh <upgrade.patch> <notes.md>"

# leave <why>: ends the run with everything as it was.
leave() {
  notice "Changed nothing: $1"
  exit 0
}

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
patch="$(realpath "$1")"
notes="$(realpath "$2")"
read_input
tree="$(upgraded_tree "$BASE_SHA" "$patch")" || fail "The upgrade's patch can't be used, so nothing was opened. The reason is above."
version="$(locked_version "$tree")" || fail "The upgrade's lockfile has no single version of quickdraw, so nothing was opened."
branch="quickdraw/$version"

# --- What is there already ---------------------------------------------------

open="$(pulls state=open "base=$BASE")"
# npm can answer with an older version than it had an hour ago.
while IFS=$'\t' read -r other ref; do
  if is_version "${ref#quickdraw/}" && older "$version" "${ref#quickdraw/}"; then
    leave "this run found quickdraw $version, and #$other has ${ref#quickdraw/}, which is newer."
  fi
done < <(jq -r '.[] | [.number, .head.ref] | @tsv' <<< "$open")

same="$(pulls state=all "head=${GH_REPO%%/*}:$branch" | jq -c --arg branch "$branch" 'map(select(.head.ref == $branch))')"
elsewhere="$(jq -r --arg base "$BASE" 'map(select(.state == "open" and .base.ref != $base))[0].number // empty' <<< "$same")"
[ -z "$elsewhere" ] || leave "$branch is the branch of #$elsewhere, which goes into another branch than $BASE."
number="$(jq -r --arg base "$BASE" 'map(select(.state == "open" and .base.ref == $base))[0].number // empty' <<< "$same")"
if [ -z "$number" ]; then
  # Closed by somebody who doesn't want it, or merged and then reverted. Either way
  # a person decided, and a run that starts every day must not undo it.
  closed="$(jq -r --arg base "$BASE" 'map(select(.state == "closed" and .base.ref == $base))[0].number // empty' <<< "$same")"
  [ -z "$closed" ] || leave "#$closed brought quickdraw $version already, and it is closed or merged. If it was only closed, reopen it to get this upgrade."
fi

# --- The commit and its branch -----------------------------------------------

head="$(head_of "$branch")"
if [ -n "$head" ] && ! is_own "$head" "$version"; then
  leave "somebody else pushed to $branch, so it is theirs now."
fi
fresh=false
if [ -z "$head" ] || ! gives "$BASE_SHA" "$head" "$tree"; then
  commit="$(
    GIT_AUTHOR_NAME="$BOT_NAME" GIT_AUTHOR_EMAIL="$BOT_EMAIL" \
      GIT_COMMITTER_NAME="$BOT_NAME" GIT_COMMITTER_EMAIL="$BOT_EMAIL" \
      git commit-tree "$tree" -p "$BASE_SHA" -m "$(commit_subject "$version")"
  )"
  # The lease: only while the branch is as it was at the fetch, or not there.
  git push --quiet --force-with-lease="refs/heads/$branch:$head" origin "$commit:refs/heads/$branch" \
    || fail "$branch was not pushed. The reason is above. If somebody pushed to it in this moment, it is as they left it."
  say "Pushed $commit to $branch."
  head="$commit"
  fresh=true
fi

# --- The pull request --------------------------------------------------------

body="$work/body.md"
{
  if [ "$LEFT" != false ]; then
    echo '> [!WARNING]'
    echo '> Something is left to do by hand. The list is below. Push the work to this branch: from then on the upgrade workflow leaves it alone.'
    echo
  fi
  # GitHub takes 65536 characters.
  if [ "$(wc -c < "$notes")" -le 60000 ]; then
    cat "$notes"
  else
    head -c 60000 "$notes" | sed '$d'
    echo
    echo "The list goes on. All of it is in notes.md, an artifact of [the run](${GITHUB_SERVER_URL:-https://github.com}/$GH_REPO/actions/runs/${GITHUB_RUN_ID:-})."
  fi
} > "$body"

if [ -z "$number" ]; then
  if ! gh api -X POST "repos/$GH_REPO/pulls" -f "title=$(commit_subject "$version")" \
    -f "head=$branch" -f "base=$BASE" -F "body=@$body" > "$work/pull.json" 2> "$work/error"; then
    cat "$work/pull.json" "$work/error" >&2
    if grep -q 'not permitted to create' "$work/pull.json" "$work/error"; then
      fail "GitHub does not let workflows open pull requests in this repository. Turn on Settings, Actions, General, \"Workflow permissions\", \"Allow GitHub Actions to create and approve pull requests\". The next run then opens it from $branch."
    fi
    fail "The pull request was not opened. The reason is above. $branch is there, and the next run tries again."
  fi
  number="$(jq -r .number "$work/pull.json")"
  notice "Opened #$number: quickdraw $version."
elif [ "$fresh" = true ]; then
  gh api -X PATCH "repos/$GH_REPO/pulls/$number" -F "body=@$body" > /dev/null
  notice "Brought #$number up to date: quickdraw $version."
else
  say "#$number has quickdraw $version and is up to date."
fi

# --- The older ones that it replaces -----------------------------------------

while IFS=$'\t' read -r other ref; do
  had="${ref#quickdraw/}"
  if ! is_version "$had" || ! older "$had" "$version"; then continue; fi
  tip="$(head_of "$ref")"
  if [ -z "$tip" ] || ! is_own "$tip" "$had"; then
    warn "#$other (quickdraw $had) stays open, because somebody else pushed to it. #$number has $version."
    continue
  fi
  if gh pr close "$other" --repo "$GH_REPO" --comment "#$number replaces this one: it has quickdraw $version." >&2 < /dev/null; then
    git push --quiet --force-with-lease="refs/heads/$ref:$tip" origin ":refs/heads/$ref" < /dev/null \
      || warn "$ref was not deleted."
  else
    warn "#$other (quickdraw $had) was not closed. #$number replaces it."
  fi
done < <(jq -r '.[] | [.number, .head.ref] | @tsv' <<< "$open")

# --- Its CI ------------------------------------------------------------------

# GitHub holds back the runs of a pull request that a workflow opened until a person
# approves them. A run that is started with workflow_dispatch starts at once.
if [ "$fresh" = false ]; then
  runs="$(ci_runs "$head")" || fail "GitHub did not say whether $CI_FILE ran for #$number. Does the app have .github/workflows/$CI_FILE?"
  if [ "$(jq length <<< "$runs")" -gt 0 ]; then exit 0; fi
fi
gh workflow run "$CI_FILE" --repo "$GH_REPO" --ref "$branch" >&2 \
  || fail "#$number is open, but its CI was not started. .github/workflows/$CI_FILE needs \`workflow_dispatch:\` under \`on:\`, on the default branch and on $BASE. The next run tries again."
say "Started $CI_FILE on $branch."
