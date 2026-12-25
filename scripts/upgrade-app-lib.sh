# shellcheck shell=bash
# What the scripts of .github/workflows/upgrade-app.yml share. They source it, in a
# checkout of an app.
#
# `open` and `merge` can write to the app's repository, so nothing here runs code
# of the app or of a package. They also believe nothing that such code could have
# written, as a text or as an output: they read the versions from the lockfiles,
# and build the upgrade's result again from the patch, in git's object store. No
# file of it is ever written to disk.
export LC_ALL=C

BOT_NAME='github-actions[bot]'
BOT_EMAIL='41898282+github-actions[bot]@users.noreply.github.com'

# All of these print to stderr: stdout is for a job's outputs. GitHub reads
# `::error::` and the like from both.
say() { echo "$*" >&2; }
notice() { echo "::notice::$*" >&2; }
warn() { echo "::warning::$*" >&2; }
fail() {
  echo "::error::$*" >&2
  exit 1
}

is_version() {
  [[ "$1" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$ ]]
}

# older <version> <version>: whether the first one is older. `sort -V` puts what
# follows a `~` first, as a prerelease comes before its release.
older() {
  [ "$1" != "$2" ] && [ "$(printf '%s\n' "${1/-/\~}" "${2/-/\~}" | sort -V | sed -n 1p)" = "${1/-/\~}" ]
}

# locked <commit or tree>: every version of a quickdraw package that its bun.lock
# has, once each. Also what is no version, the path of a tarball for example.
locked() {
  local lockfile
  lockfile="$(git show "$1:bun.lock")" || return 1
  { grep -oE '\["@fitzzero/quickdraw-[a-z0-9-]+@[^"]*"' <<< "$lockfile" || true; } \
    | sed -E 's/^\["@fitzzero\/quickdraw-[a-z0-9-]+@(.*)"$/\1/' \
    | sort -u
}

# locked_version <commit or tree>: the one version it has, or it fails.
locked_version() {
  local versions
  versions="$(locked "$1")" || return 1
  is_version "$versions" || return 1
  echo "$versions"
}

# size_from <commit> <version>: how far the app at <commit> goes to <version>:
# patch, minor or major, or `unsure` when a version is a prerelease, isn't one, or
# is newer. The largest step counts, when the app has several versions.
size_from() {
  local had size=patch versions
  versions="$(locked "$1")" || return 1
  if [ -z "$versions" ] || [[ "$2" == *-* ]] || ! is_version "$2"; then
    echo unsure
    return
  fi
  while IFS= read -r had; do
    if ! is_version "$had" || [[ "$had" == *-* ]] || older "$2" "$had"; then
      echo unsure
      return
    elif [ "${had%%.*}" != "${2%%.*}" ]; then
      size=major
    elif [ "${had%.*}" != "${2%.*}" ] && [ "$size" != major ]; then
      size=minor
    fi
  done <<< "$versions"
  echo "$size"
}

# upgraded_tree <commit> <patch>: the tree of <commit> with the patch on it. Fails,
# and says why, on a patch that doesn't apply or that touches `.github`: what a
# package brings must not change what runs with the repository's rights.
upgraded_tree() {
  local index tree path status=0
  index="$(mktemp -d)"
  if ! GIT_INDEX_FILE="$index/index" git read-tree "$1" \
    || ! GIT_INDEX_FILE="$index/index" git apply --cached --whitespace=nowarn "$2" \
    || ! tree="$(GIT_INDEX_FILE="$index/index" git write-tree)"; then
    say "The patch does not apply to $1."
    status=1
  fi
  rm -rf "$index"
  [ "$status" -eq 0 ] || return 1
  git diff-tree -r -z --name-only --no-renames "$1" "$tree" > /dev/null || return 1
  while IFS= read -r -d '' path; do
    case "${path,,}" in
      .github | .github/*)
        say "The patch touches $path. An upgrade never changes .github by itself."
        return 1
        ;;
    esac
  done < <(git diff-tree -r -z --name-only --no-renames "$1" "$tree")
  echo "$tree"
}

commit_subject() { echo "chore(deps): quickdraw $1"; }

# is_own <commit> <version>: whether it's the one commit that `open` makes, on top
# of a commit of the base branch. A commit that somebody pushed after it, amended
# or rebased is not.
is_own() {
  local parent
  [ "$(git show -s --format='%an <%ae> %cn <%ce> %s' "$1")" \
    = "$BOT_NAME <$BOT_EMAIL> $BOT_NAME <$BOT_EMAIL> $(commit_subject "$2")" ] || return 1
  parent="$(git show -s --format=%P "$1")"
  [[ "$parent" =~ ^[0-9a-f]+$ ]] || return 1
  git merge-base --is-ancestor "$parent" "refs/remotes/origin/$BASE"
}

# gives <commit> <commit> <tree>: whether merging the second one into the first
# gives exactly that tree.
gives() {
  local merged
  merged="$(git merge-tree --write-tree --no-messages "$1" "$2" 2> /dev/null)" || return 1
  [ "$merged" = "$3" ]
}

# fetch: the base branch and the upgrade branches as they are now.
fetch() {
  git fetch --quiet --prune origin \
    "+refs/heads/$BASE:refs/remotes/origin/$BASE" \
    '+refs/heads/quickdraw/*:refs/remotes/origin/quickdraw/*' \
    || fail "Could not fetch $BASE."
}

# head_of <branch>: its commit on GitHub at the last `fetch`, or nothing.
head_of() { git rev-parse --verify --quiet "refs/remotes/origin/$1^{commit}" || true; }

# pulls <field>=<value>...: the repository's own pull requests from upgrade
# branches, those of forks left out, as a JSON array. The fields are those of
# GitHub's list, `state` for example.
pulls() {
  local field fields=()
  for field in "$@"; do fields+=(-f "$field"); done
  gh api --paginate -X GET "repos/$GH_REPO/pulls" -f per_page=100 "${fields[@]}" \
    | jq -s --arg repo "$GH_REPO" \
      'add // [] | map(select(.head.repo.full_name == $repo and (.head.ref | startswith("quickdraw/"))))'
}

# ci_runs <commit>: the runs of the app's CI that a `workflow_dispatch` started on
# this commit, as a JSON array. The runs that GitHub starts for the pull request
# wait for a person's approval, and are none of these.
ci_runs() {
  gh api --paginate -X GET "repos/$GH_REPO/actions/workflows/$CI_FILE/runs" \
    -f per_page=100 -f event=workflow_dispatch -f "head_sha=$1" \
    | jq -s --arg sha "$1" --arg path ".github/workflows/$CI_FILE" '
      map(.workflow_runs) | add // []
      | map(select(.head_sha == $sha and .event == "workflow_dispatch" and .path == $path))'
}

# read_input: checks what the workflow hands over in the environment.
read_input() {
  : "${GH_REPO:?}" "${BASE:?}" "${BASE_SHA:?}" "${LEFT:?}" "${CI_FILE:?}"
  [[ "$CI_FILE" =~ ^[A-Za-z0-9._-]+\.ya?ml$ ]] \
    || fail "\`ci\` has to be the name of a file in .github/workflows, such as ci.yml. It is \"$CI_FILE\"."
  [[ "$BASE_SHA" =~ ^[0-9a-f]{40,64}$ ]] || fail "\"$BASE_SHA\" is no commit."
  fetch
  git merge-base --is-ancestor "$BASE_SHA" "refs/remotes/origin/$BASE" \
    || fail "$BASE_SHA is no commit of $BASE."
}
