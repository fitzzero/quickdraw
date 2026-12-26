# shellcheck shell=bash
# What the scripts of .github/workflows/upgrade-app.yml share. They source it, in a
# checkout of an app.
#
# `open` and `merge` can write to the app's repository, so nothing here runs code of
# the app or of a package. They read the versions from the lockfiles, and build the
# upgrade's result again from the patch, in git's object store. No file of it is ever
# written to disk.
#
# But the patch, the notes and LEFT, whether something is left to do by hand, come from
# `upgrade`, the job that runs such code. `open` shows them to a person. `merge` has
# nobody to show them to: it leaves a patch that is more than an upgrade to a person
# (`extras`), and what it can't check, LEFT and the inside of bun.lock, it believes. So
# `merge-patches` trusts all code that runs in `upgrade`.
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

# sorted: the versions on stdin, once each, the oldest first. `sort -V` puts what
# follows a `~` first, as a prerelease comes before its release.
sorted() { sed 's/-/~/' | sort -Vu | sed 's/~/-/'; }

# older <version> <version>: whether the first one is older.
older() { [ "$1" != "$2" ] && [ "$(printf '%s\n' "$1" "$2" | sorted | sed -n 1p)" = "$1" ]; }

# The packages that core releases, all with core's version. Only these say which version
# of quickdraw an app has: another one, @fitzzero/quickdraw-ui for example, has versions of
# its own, and an upgrade leaves it alone. Keep this the same as PACKAGES in
# packages/codemod/src/upgrade/manifests.ts (packages/skills/test/upgrade-app.test.mjs
# compares the two).
RELEASED='core|lint|skills|codemod'

# locked <commit or tree>: every version of the RELEASED packages that its bun.lock
# has, once each. Also what is no version, the path of a tarball for example.
locked() {
  local lockfile
  lockfile="$(git show "$1:bun.lock")" || return 1
  { grep -oE '\["@fitzzero/quickdraw-('"$RELEASED"')@[^"]*"' <<< "$lockfile" || true; } \
    | sed -E 's/^\["@fitzzero\/quickdraw-('"$RELEASED"')@(.*)"$/\2/' \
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

# newest_ever <commit>: the newest version of quickdraw that this branch has had, also
# when somebody took it back since. With `--text`, because an app's .gitattributes can
# say that git shows no diff of bun.lock.
newest_ever() {
  git log --text --first-parent -p --format= "$1" -- bun.lock \
    | sed -nE 's/^\+.*\["@fitzzero\/quickdraw-('"$RELEASED"')@([0-9][^"]*)".*/\2/p' \
    | sorted | tail -n 1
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
        say "The patch touches $(printf '%q' "$path"). An upgrade never changes .github by itself."
        return 1
        ;;
    esac
  done < <(git diff-tree -r -z --name-only --no-renames "$1" "$tree")
  echo "$tree"
}

# quickdraws <mode> <blob> <path>: whether one side of a change is a link to
# quickdraw's skills or a page that quickdraw-docs wrote, or isn't there.
quickdraws() {
  case "$1 $3" in
    "000000 "*) ;;
    "120000 .claude/"*)
      [ "$(git cat-file blob "$2")" = "../../node_modules/@fitzzero/quickdraw-skills/${3#.claude/}" ]
      ;;
    "100644 docs/api/"*.md)
      [[ "$(git cat-file blob "$2")" == '<!-- Generated by quickdraw-docs '* ]]
      ;;
    *) return 1 ;;
  esac
}

# extras <commit> <tree> <version>: the files that the tree changes and that an
# upgrade to this version doesn't, one a line. An upgrade writes bun.lock, the skill
# links and the API docs, and sets quickdraw's versions in package.json files, those
# in a form that the codemod knows (`movedRange`).
extras() {
  local changes change from to old new path status=0
  local entry='("@fitzzero\/quickdraw-[a-z0-9-]+"[[:space:]]*:[[:space:]]*")'
  local range='(([~^])[0-9]+(\.[0-9]+){0,2}|=?[0-9]+\.[0-9]+\.[0-9]+)(-[0-9A-Za-z.-]+)?"'
  changes="$(mktemp)"
  git diff-tree -r -z --no-renames "$1" "$2" > "$changes" || status=1
  while IFS= read -r -d '' change && IFS= read -r -d '' path; do
    read -r from to old new _ <<< "${change#:}"
    case "$from $to $path" in
      "100644 100644 bun.lock") continue ;;
      "100644 100644 package.json" | "100644 100644 "*/package.json)
        # The old file with the new version in it has to be the new file.
        if [ "$(git cat-file blob "$old" | sed -E "s/$entry$range/\1\3$3\"/g" | git hash-object --stdin)" = "$new" ]; then
          continue
        fi
        ;;
    esac
    if quickdraws "$from" "$old" "$path" && quickdraws "$to" "$new" "$path"; then continue; fi
    printf '%q\n' "$path"
  done < "$changes"
  rm -f "$changes"
  return "$status"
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
# branches, those of forks left out, the newest first. The fields are those of GitHub's
# list, `state` for example. One a line: its number, version, state (open, closed or
# merged), whether it's a draft, its commit and its base branch. gh filters each page,
# because an app can have thousands of pull requests, and each one is 20 kB there.
pulls() {
  local field fields=()
  for field in "$@"; do fields+=(-f "$field"); done
  gh api --paginate -X GET "repos/$GH_REPO/pulls" -f per_page=100 "${fields[@]}" --jq '
    .[] | select(.head.repo.full_name == env.GH_REPO and (.head.ref | startswith("quickdraw/")))
    | [.number, (.head.ref | ltrimstr("quickdraw/")), (if .merged_at then "merged" else .state end),
      .draft, .head.sha, .base.ref] | map(tostring) | join(" ")'
}

# closed_by <number>: who closed a pull request, the last time. By its events: the
# issue's `closed_by` needs the right to read issues, which the caller doesn't give.
closed_by() {
  local names
  names="$(gh api --paginate "repos/$GH_REPO/issues/$1/events?per_page=100" \
    --jq '.[] | select(.event == "closed") | .actor.login // "somebody"')" || return 1
  tail -n 1 <<< "$names"
}

# critics <number>: who asks for changes in a review, one a line. The last review of
# each one counts, and only of those who can write to the repository: in a public one
# anybody can review. An app that reviews was given the right to.
critics() {
  local reviews logins login right
  reviews="$(gh api --paginate "repos/$GH_REPO/pulls/$1/reviews?per_page=100" \
    --jq '.[] | select(.state != "COMMENTED") | {(.user.login // "ghost"): .state}')" || return 1
  logins="$(jq -rs 'add // {} | to_entries[] | select(.value == "CHANGES_REQUESTED").key' <<< "$reviews")" || return 1
  while read -r -u 3 login; do
    case "$login" in
      "") continue ;;
      *"[bot]") right="write" ;;
      *) right="$(gh api "repos/$GH_REPO/collaborators/$login/permission" --jq .permission)" || return 1 ;;
    esac
    case "$right" in admin | write) echo "$login" ;; esac
  done 3<<< "$logins"
}

# ci_of <commit> <branch>: how the app's CI went on this commit, the branch's last, as
# four words: a state, the result and the address of the run that decides it, and the
# address of the newest run that a `workflow_dispatch` started. A `-` stands for what
# isn't there. The state is the first of these that fits:
#
#   red      a run on this commit failed, whatever started it
#   refused  the last run that a person let through failed, on an earlier commit. GitHub
#            holds back the runs of a pull request that a workflow opened until a person
#            approves them, and does so again on each new commit. Without this, a new
#            commit would hide what such a run found
#   running  a run isn't done yet
#   none     there is no result: no run, or a cancelled one and no green one after it
#   green    a run that a `workflow_dispatch` started is green
#
# A run that still waits for its approval doesn't count, and one that skipped all jobs
# neither. Nor does one of a fork, which can have a branch of the same name. When that
# fork is deleted, its runs name no repository.
ci_of() {
  gh api --paginate -X GET "repos/$GH_REPO/actions/workflows/$CI_FILE/runs" \
    -f per_page=100 -f "branch=$2" \
    | jq -rs --arg sha "$1" --arg branch "$2" --arg repo "$GH_REPO" --arg path ".github/workflows/$CI_FILE" '
      def dispatched: .event == "workflow_dispatch";
      def state:
        if .status != "completed" then "running"
        elif .conclusion == "cancelled" then "none"
        elif .conclusion != "success" then (if .head_sha == $sha then "red" else "refused" end)
        elif dispatched then "green"
        else "" end;
      map(.workflow_runs // [] | .[])
      | map(select(.path == $path and .head_branch == $branch and .head_repository.full_name == $repo))
      | sort_by(-.id)
      | (map(select(.head_sha == $sha and dispatched))[0].html_url // "-") as $started
      | map(select(.conclusion != "action_required" and .conclusion != "skipped"))
      | (map(select((dispatched | not) and .conclusion != "cancelled"))[:1]) as $approved
      | map(select(.head_sha == $sha))
      | (map(select(.conclusion == "success").id) | max // 0) as $green
      | map(select(.conclusion != "cancelled" or .id > $green)) + $approved
      | first(("red", "refused", "running", "none", "green") as $state | .[] | select(state == $state)) // {}
      | if . == {} then "none - - \($started)"
        else "\(state) \(.conclusion // .status) \(.html_url // "-") \($started)" end'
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
