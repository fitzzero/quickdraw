#!/usr/bin/env bash
# The `open` job of .github/workflows/upgrade-app.yml: makes a pull request of the
# upgrade's patch, and starts the app's CI on it.
#
# It can run again at any time and does only what is missing. It commits anew in two
# cases: a merge of the pull request would give something else than today's upgrade, or
# its CI isn't green and the base branch has new commits, which may have repaired what was
# broken there.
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
while read -r other had _; do
  if is_version "$had" && older "$version" "$had"; then
    leave "this run found quickdraw $version, and #$other has $had, which is newer."
  fi
done <<< "$open"

number=""
closed=()
same="$(pulls state=all "head=${GH_REPO%%/*}:$branch")"
while read -r other had state _ _ base; do
  case "$had $state $base" in
    "$version open $BASE") number="$other" ;;
    "$version open "*) leave "$branch is the branch of #$other, which goes into another branch than $BASE." ;;
    "$version merged $BASE") closed+=("$other merged") ;;
    "$version closed $BASE") closed+=("$other") ;;
  esac
done <<< "$same"
if [ -z "$number" ]; then
  # Who closed it doesn't want it, and who took it back after a merge doesn't either. A
  # run that starts every day must not undo that. One that this workflow closed, because
  # another version came, may come back.
  for other in "${closed[@]}"; do
    [[ "$other" != *merged ]] || leave "#${other% *} brought quickdraw $version already, and $BASE has $(locked "$BASE_SHA" | sorted | paste -sd ' ' -) now."
    who="$(closed_by "$other")" || fail "GitHub did not say who closed #$other, so nothing was opened."
    [ "$who" = "$BOT_NAME" ] || leave "${who:-somebody} closed #$other, which has quickdraw $version. Reopen it to get this upgrade after all."
  done
fi

# --- The commit and its branch -----------------------------------------------

# look <commit>: how its CI went, in the four words of `ci_of`.
look() {
  local went
  went="$(ci_of "$1" "$branch")" || fail "GitHub did not say how the CI of $branch went. Does the app have .github/workflows/$CI_FILE?"
  read -r ci result address run <<< "$went"
}

head="$(head_of "$branch")"
ci=none
run=""
if [ -n "$head" ]; then
  is_own "$head" "$version" || leave "somebody else pushed to $branch, so it is theirs now."
  look "$head"
fi

# another_try: whether its CI has no green result, and the base has commits that it
# didn't see.
another_try() { [[ "$ci" == red || "$ci" == none ]] && [ "$(git rev-parse "$head^")" != "$BASE_SHA" ]; }

fresh=false
if [ -z "$head" ] || ! gives "$BASE_SHA" "$head" "$tree" || another_try; then
  commit="$(
    GIT_AUTHOR_NAME="$BOT_NAME" GIT_AUTHOR_EMAIL="$BOT_EMAIL" \
      GIT_COMMITTER_NAME="$BOT_NAME" GIT_COMMITTER_EMAIL="$BOT_EMAIL" \
      git commit-tree "$tree" -p "$BASE_SHA" -m "$(commit_subject "$version")"
  )"
  # Its own CI is still to come, but what a person's run found on the old one stays.
  [ -z "$head" ] || look "$commit"
  # The lease: only while the branch is as it was at the fetch, or not there.
  git push --quiet --force-with-lease="refs/heads/$branch:$head" origin "$commit:refs/heads/$branch" \
    || fail "$branch was not pushed. The reason is above. If somebody pushed to it in this moment, it is as they left it."
  say "Pushed $commit to $branch."
  fresh=true
fi

# --- Its CI ------------------------------------------------------------------

# GitHub holds back the runs of a pull request that a workflow opened until a person
# approves them. A run that is started with workflow_dispatch starts at once, but GitHub
# doesn't show it on the pull request. So the text there does.
started=true
if [ "$fresh" = true ] || [ "$ci" = none ]; then
  # gh prints the address of the run.
  if run="$(gh workflow run "$CI_FILE" --repo "$GH_REPO" --ref "$branch")"; then
    say "Started $CI_FILE on $branch."
  else
    started=false
  fi
fi
runs="${GITHUB_SERVER_URL:-https://github.com}/$GH_REPO/actions/workflows/$CI_FILE"
badge="$runs/badge.svg?branch=${branch/\//%2F}&event=workflow_dispatch"
[[ "$run" =~ ^https://[^[:space:]]+$ ]] || run="$runs?query=branch%3A${branch/\//%2F}"

# --- The pull request --------------------------------------------------------

body="$work/body.md"
{
  if [ "$LEFT" != false ]; then
    echo '> [!WARNING]'
    echo '> Something is left to do by hand. The list is below. Push the work to this branch: from then on the upgrade workflow leaves it alone.'
    echo
  fi
  if [ "$started" = false ]; then
    echo '> [!CAUTION]'
    echo "> $CI_FILE could not be started for this pull request, so nothing has tested it."
  else
    why=""
    case "$ci" in
      red) why="A run of $CI_FILE for this pull request was not green: [$result]($address)." ;;
      refused) why="The last run of $CI_FILE that a person let through was not green: [$result]($address). \"Approve workflows to run\" below tries it on the new commit." ;;
    esac
    [ -z "$why" ] || printf '> [!CAUTION]\n> %s\n\n' "$why"
    echo "GitHub doesn't show the CI of this pull request among its checks, because a workflow started it. It is here: [![$CI_FILE]($badge)]($run)"
  fi
  echo
  # GitHub takes 65536 characters.
  if [ "$(wc -c < "$notes")" -le 60000 ]; then
    cat "$notes"
  else
    head -c 60000 "$notes" | sed '$d'
    echo
    echo "The list goes on. All of it is in notes.md, an artifact of [the run](${GITHUB_SERVER_URL:-https://github.com}/$GH_REPO/actions/runs/${GITHUB_RUN_ID:-})."
  fi
  printf '\n---\n\nThis text belongs to the upgrade workflow, which writes it again when something changes. Write yours in a comment.\n'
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
else
  if [ "$(gh api "repos/$GH_REPO/pulls/$number" --jq '.body // ""' | tr -d '\r')" != "$(cat "$body")" ]; then
    gh api -X PATCH "repos/$GH_REPO/pulls/$number" -F "body=@$body" > /dev/null
    say "Wrote the text of #$number again."
  fi
  if [ "$fresh" = true ]; then
    notice "Brought #$number up to date: quickdraw $version."
  else
    say "#$number has quickdraw $version and is up to date."
  fi
fi

# --- The older ones that it replaces -----------------------------------------

# Also a draft, or one with a review that asks for changes: it stays one when it's
# closed, and `merge` looks at it.
while read -r -u 3 other had _ _ tip _; do
  if ! is_version "$had" || ! older "$had" "$version"; then continue; fi
  if ! is_own "$tip" "$had"; then
    warn "#$other (quickdraw $had) stays open, because somebody else pushed to it. #$number has $version."
    continue
  fi
  if gh pr close "$other" --repo "$GH_REPO" --comment "#$number replaces this one: it has quickdraw $version." >&2; then
    git push --quiet --force-with-lease="refs/heads/quickdraw/$had:$tip" origin ":refs/heads/quickdraw/$had" \
      || warn "quickdraw/$had was not deleted."
  else
    warn "#$other (quickdraw $had) was not closed. #$number replaces it."
  fi
done 3<<< "$open"

[ "$started" = true ] || fail "#$number is open, but its CI was not started. .github/workflows/$CI_FILE needs \`workflow_dispatch:\` under \`on:\`, on the default branch and on $BASE. The next run tries again."
