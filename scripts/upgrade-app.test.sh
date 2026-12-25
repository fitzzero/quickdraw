#!/usr/bin/env bash
# Tests for the scripts of .github/workflows/upgrade-app.yml: upgrade-app.sh,
# upgrade-app-open.sh, upgrade-app-merge.sh and upgrade-app-try.sh. Run from
# anywhere:
#   bash scripts/upgrade-app.test.sh [<part>...]
# The parts (upgrade, open, open-again, merge, merge-refused, try) share nothing, so
# without a name all of them run at the same time. Each case has a bare repository of its own as the app on GitHub. `gh` is a small
# stand-in that keeps its pull requests and runs in a file, and `bunx` one that
# upgrades the app as quickdraw-codemod would (packages/codemod/test has the tests of
# the real command). Nothing is fetched.
set -euo pipefail
export LC_ALL=C

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$tmp"' EXIT

parts=(upgrade open open-again merge merge-refused try)
if [ "$#" -ne 1 ]; then
  [ "$#" -eq 0 ] || parts=("$@")
  running=()
  for part in "${parts[@]}"; do
    bash "${BASH_SOURCE[0]}" "$part" > "$tmp/$part.log" 2>&1 &
    running+=("$!")
  done
  failed=0
  for i in "${!parts[@]}"; do
    wait "${running[$i]}" || failed=1
    cat "$tmp/${parts[$i]}.log"
  done
  [ "$failed" -eq 0 ] && echo "All parts passed."
  exit "$failed"
fi
case " ${parts[*]} " in
  *" $1 "*) part="$1" ;;
  *) echo "there is no part '$1' (expected one of: ${parts[*]})" >&2; exit 1 ;;
esac

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=somebody GIT_AUTHOR_EMAIL=somebody@example.com
export GIT_COMMITTER_NAME=somebody GIT_COMMITTER_EMAIL=somebody@example.com
unset GITHUB_STEP_SUMMARY GITHUB_RUN_ID AGAIN

failures=0
status=0
out=""
err=""

# run <command>...: captures its status, stdout and stderr.
run() {
  status=0
  "$@" > "$tmp/stdout" 2> "$tmp/stderr" || status=$?
  out="$(cat "$tmp/stdout")"
  err="$(cat "$tmp/stderr")"
}

# check <description> <command>...: ok when the command succeeds.
check() {
  local description="$1"
  shift
  if "$@"; then
    echo "ok   - $description"
  else
    echo "FAIL - $description"
    echo "       exit $status, stdout: '$out'"
    echo "       stderr: '$err'"
    failures=$((failures + 1))
  fi
}

exits() { [ "$status" -eq "$1" ]; }
says() { [[ "$out$err" == *"$1"* ]]; }
equals() { [ "$1" = "$2" ]; }
not() { ! "$@"; }

# --- The stand-ins -----------------------------------------------------------

mkdir "$tmp/bin"
export PATH="$tmp/bin:$PATH"

# Upgrades to --to, `latest` being $LATEST. $FAKE_CODEMOD changes what it does.
cat > "$tmp/bin/bunx" << 'SH'
#!/usr/bin/env bash
set -euo pipefail
[ "$1 $2 $3 $4" = "@fitzzero/quickdraw-codemod@latest upgrade . --to" ] || { echo "bunx $*" >&2; exit 2; }
to="$5"
[ "$to" != latest ] || to="$LATEST"
echo "bunx prints something" >&2
case "${FAKE_CODEMOD:-}" in
  gap) echo "quickdraw-codemod: npm is still putting $to up: it names the version and doesn't have all of its files yet." >&2; exit 1 ;;
  behind) echo "quickdraw-codemod: this is quickdraw-codemod 5.1.5, which knows nothing of later releases. Run the one" >&2; exit 1 ;;
  unfetched) echo "error: No version matching \"latest\" found for specifier \"@fitzzero/quickdraw-codemod\" (but package exists)" >&2; exit 1 ;;
  refuses) echo "quickdraw-codemod: the working tree has changes" >&2; exit 1 ;;
  usage) echo "quickdraw-codemod: unknown option" >&2; exit 2 ;;
esac
had="$(sed -nE 's/.*quickdraw-core@([^"]*)".*/\1/p' bun.lock)"
if [ "$(printf '%s\n' "$had" "$to" | sort -V | tail -n 1)" = "$had" ]; then
  echo "The app has quickdraw $had already. Nothing to do."
  exit 0
fi
sed -i "s/quickdraw-\([a-z]*\)@$had/quickdraw-\1@$to/" bun.lock
sed -i "s/\^$had/^$to/" package.json
echo "address=$DATABASE_URL" > docs.md
mkdir -p .claude
ln -sfn ../node_modules/skill .claude/skill
[ "${FAKE_CODEMOD:-}" != workflow ] || echo "on: push" > .github/workflows/new.yml
echo "## quickdraw $had to $to"
[ "${FAKE_CODEMOD:-}" != left ] || { echo "- [ ] \`a.ts:1\` do this"; exit 3; }
SH

# GitHub, as far as the scripts ask it. $GH_STATE has the pull requests and the runs,
# $GH_LOG every call that changes something, and $GH_FAILS names one that fails.
cat > "$tmp/bin/gh" << 'SH'
#!/usr/bin/env bash
set -euo pipefail
change() { jq "$@" "$GH_STATE" > "$GH_STATE.new" && mv "$GH_STATE.new" "$GH_STATE"; }
tip() { git -C "$REMOTE" rev-parse --verify --quiet "refs/heads/$1" || true; }
log() { echo "$*" >> "$GH_LOG"; }
fails() { [ "${GH_FAILS:-}" = "$1" ]; }

command="$1 $2"
all="$*"
declare -A fields=()
path=""
method=GET
if [ "$1" = api ]; then
  shift
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --paginate) shift ;;
      -X) method="$2"; shift 2 ;;
      -f) fields["${2%%=*}"]="${2#*=}"; shift 2 ;;
      -F) value="${2#*=}"; [[ "$value" != @* ]] || value="$(cat "${value#@}")"; fields["${2%%=*}"]="$value"; shift 2 ;;
      *) path="$1"; shift ;;
    esac
  done
  command="$method $path"
fi

case "$command" in
  "GET repos/me/app/pulls")
    # As of now: a pull request's commit is its branch's.
    pulls="$(jq -c '.pulls[]' "$GH_STATE" | while IFS= read -r pull; do
      sha="$(tip "$(jq -r .head.ref <<< "$pull")")"
      jq -c --arg sha "$sha" 'if .head.sha == null then .head.sha = $sha else . end' <<< "$pull"
    done | jq -s .)"
    # Two pages, one JSON array each, as `--paginate` prints them.
    jq --arg state "${fields[state]:-open}" --arg base "${fields[base]:-}" --arg head "${fields[head]:-}" '
      map(select($state == "all" or .state == $state))
      | map(select($base == "" or .base.ref == $base))
      | map(select($head == "" or (.head.user + ":" + .head.ref) == $head))
      | .[:1], .[1:]' <<< "$pulls"
    ;;
  "POST repos/me/app/pulls")
    if fails create; then
      echo '{"message":"GitHub Actions is not permitted to create or approve pull requests."}'
      echo "gh: GitHub Actions is not permitted to create or approve pull requests. (HTTP 403)" >&2
      exit 1
    fi
    [ "${#fields[body]}" -le 65536 ] || { echo "gh: body is too long (HTTP 422)" >&2; exit 1; }
    log "create ${fields[head]} into ${fields[base]}: ${fields[title]}"
    change --arg title "${fields[title]}" --arg head "${fields[head]}" --arg base "${fields[base]}" --arg body "${fields[body]}" '
      .pulls += [{ number: (.pulls | length + 1), state: "open", draft: false, title: $title, body: $body,
        head: { ref: $head, user: "me", repo: { full_name: "me/app" } }, base: { ref: $base } }]'
    jq '.pulls[-1]' "$GH_STATE"
    ;;
  "PATCH repos/me/app/pulls/"*)
    log "edit ${path##*/}"
    change --argjson number "${path##*/}" --arg body "${fields[body]}" '(.pulls[] | select(.number == $number)).body = $body'
    ;;
  "GET repos/me/app/actions/workflows/ci.yml/runs")
    ! fails runs || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
    jq --arg sha "${fields[head_sha]}" --arg event "${fields[event]}" \
      '{ workflow_runs: (.runs | map(select(.head_sha == $sha and .event == $event))) }' "$GH_STATE"
    ;;
  "workflow run")
    ! fails dispatch || { echo "could not create workflow dispatch event: HTTP 422: Workflow does not have 'workflow_dispatch' trigger" >&2; exit 1; }
    [ "$all" = "workflow run ci.yml --repo me/app --ref $7" ]
    log "ci $7"
    change --arg sha "$(tip "$7")" '.runs += [{ event: "workflow_dispatch", path: ".github/workflows/ci.yml", head_sha: $sha, status: "queued", conclusion: null }]'
    ;;
  "pr close")
    log "close $3: $7"
    change --argjson number "$3" '(.pulls[] | select(.number == $number)).state = "closed"'
    ;;
  "pr merge")
    [ "$4 $5 $6 $7" = "--repo me/app --squash --match-head-commit" ]
    if fails merge; then echo "X Pull request me/app#$3 is not mergeable: the base branch policy prohibits the merge." >&2; exit 1; fi
    ref="$(jq -r --argjson number "$3" '.pulls[] | select(.number == $number).head.ref' "$GH_STATE")"
    [ "$(tip "$ref")" = "$8" ]
    log "merge $3: ${10}"
    tree="$(git -C "$REMOTE" merge-tree --write-tree refs/heads/dev "$8")"
    git -C "$REMOTE" update-ref refs/heads/dev "$(git -C "$REMOTE" commit-tree "$tree" -p refs/heads/dev -m "${10}")"
    change --argjson number "$3" '(.pulls[] | select(.number == $number)).state = "closed"'
    ;;
  *) echo "the stand-in for gh doesn't know: $command" >&2; exit 64 ;;
esac
SH
chmod +x "$tmp/bin/bunx" "$tmp/bin/gh"

# --- An app, and a run of the workflow on it ---------------------------------

export GH_REPO=me/app GH_TOKEN=none CI_FILE=ci.yml

lockfile() {
  printf '{\n  "packages": {\n'
  printf '    "@fitzzero/quickdraw-%s": ["@fitzzero/quickdraw-%s@%s", "", {}, "sha512-%s"],\n' \
    core core "$1" one skills skills "$1" two
  printf '  },\n}\n'
}

# app <name> <version>: the app on GitHub, with `main` and `dev`.
app() {
  export REMOTE="$tmp/$1.git" GH_STATE="$tmp/$1.json" GH_LOG="$tmp/$1.log"
  export BASE=dev LATEST=5.1.6 FAKE_CODEMOD="" GH_FAILS=""
  person="$tmp/$1.person"
  echo '{ "pulls": [], "runs": [] }' > "$GH_STATE"
  : > "$GH_LOG"
  git init -q --bare "$REMOTE"
  git init -q "$person"
  mkdir -p "$person/.github/workflows"
  echo 'on: workflow_dispatch' > "$person/.github/workflows/ci.yml"
  echo "{ \"dependencies\": { \"@fitzzero/quickdraw-core\": \"^$2\" } }" > "$person/package.json"
  lockfile "$2" > "$person/bun.lock"
  echo 'export const one = 1;' > "$person/a.ts"
  p remote add origin "$REMOTE"
  p checkout -qb dev
  save "the app"
  p push -q origin dev dev:main
}

p() { git -C "$person" "$@"; }
save() {
  p add -A
  p commit -qm "$1"
}
# on_dev <file> <text>: somebody's commit on dev.
on_dev() {
  p fetch -q origin
  p checkout -qB dev origin/dev
  echo "$2" > "$person/$1"
  save "somebody's work"
  p push -q origin dev
}
# on_branch <branch> <file>: somebody's commit on an upgrade branch.
on_branch() {
  p fetch -q origin
  p checkout -qB "$1" "origin/$1"
  echo "by hand" > "$person/$2"
  save "the work that was left"
  p push -q origin "$1"
}
tip() { git -C "$REMOTE" rev-parse --verify --quiet "refs/heads/$1"; }
calls() { cat "$GH_LOG"; }
# pull <number> <jq filter>
pull() { jq -r --argjson number "$1" ".pulls[] | select(.number == \$number) | $2" "$GH_STATE"; }
pulls_open() { jq -r '[.pulls[] | select(.state == "open") | .number] | join(" ")' "$GH_STATE"; }
set_pull() { jq --argjson number "$1" "(.pulls[] | select(.number == \$number))$2" "$GH_STATE" > "$tmp/state" && mv "$tmp/state" "$GH_STATE"; }
# ci_ends <status> <conclusion>: how every run ended, or didn't.
ci_ends() { jq --arg status "$1" --argjson conclusion "$2" '.runs[] |= (.status = $status | .conclusion = $conclusion)' "$GH_STATE" > "$tmp/state" && mv "$tmp/state" "$GH_STATE"; }
green() { ci_ends completed '"success"'; }

clone() {
  rm -rf "$tmp/checkout"
  git clone -q --branch "$BASE" "$REMOTE" "$tmp/checkout"
}
output() { sed -n "s/^$1=//p" "$tmp/outputs"; }

# The three jobs, each with a checkout of its own.
upgrade() {
  clone
  rm -rf "$tmp/handed"
  BASE_SHA="$(git -C "$tmp/checkout" rev-parse HEAD)"
  export BASE_SHA
  run bash "$here/upgrade-app.sh" "$tmp/checkout" "$tmp/handed" "${1:-latest}"
  cp "$tmp/stdout" "$tmp/outputs"
  LEFT="$(output left)"
  export LEFT
}
in_checkout() { (cd "$tmp/checkout" && bash "$@"); }
merge() {
  clone
  run in_checkout "$here/upgrade-app-merge.sh" "$tmp/handed/upgrade.patch"
}
open() {
  clone
  run in_checkout "$here/upgrade-app-open.sh" "$tmp/handed/upgrade.patch" "$tmp/handed/notes.md"
}
# daily: a run with `merge-patches`, up to a job that fails. $merged is the output of
# `merge`.
daily() {
  merged=""
  upgrade
  [ "$status" -eq 0 ] && [ "$(output changed)" = true ] || return 0
  merge
  merged="$out"
  [ "$merged" != merged=true ] || return 0
  open
}

if [ "$part" = upgrade ]; then

# --- upgrade -----------------------------------------------------------------

app upgrades 5.1.5
upgrade
check "an upgrade hands over what the other jobs need" \
  equals "$out" $'changed=true\nversion=5.1.6\nsize=patch\nleft=false'
check "the notes are the command's stdout alone" \
  equals "$(cat "$tmp/handed/notes.md")" "## quickdraw 5.1.5 to 5.1.6"
check "the log has the rest" says "bunx prints something"
check "the patch has a file that git didn't know" grep -q '^+../node_modules/skill' "$tmp/handed/upgrade.patch"
check "the command gets a made-up database address" grep -q '^+address=postgresql://nobody' "$tmp/handed/upgrade.patch"

FAKE_CODEMOD=left upgrade
check "exit code 3 is work that is left" says "left=true"
check "and no failure" exits 0

upgrade 5.1.5
check "nothing to upgrade" equals "$(output changed)" false

for kind in gap behind unfetched; do
  FAKE_CODEMOD="$kind" upgrade
  check "npm's gap makes the run red ($kind)" exits 1
  check "and it says so ($kind)" says "does not have all of its files yet"
  check "and hands over nothing ($kind)" not test -e "$tmp/handed/upgrade.patch"
done
for kind in refuses usage; do
  FAKE_CODEMOD="$kind" upgrade
  check "a command that fails makes the run red ($kind)" exits 1
  check "and isn't taken for npm's gap ($kind)" says "quickdraw-codemod upgrade failed"
done

# size <version it had> <version>
size() { app "size-$1-$2" "$1" && upgrade "$2" && output size; }
check "a minor" equals "$(size 5.1.5 5.2.0)" minor
check "a major" equals "$(size 5.1.5 6.0.0)" major
check "a prerelease is no patch" equals "$(size 5.1.5 5.1.6-rc.1)" unsure
check "10 is more than 9" equals "$(size 5.1.9 5.1.10)" patch

fi

if [ "$part" = open ]; then

# --- open --------------------------------------------------------------------

app opens 5.1.5
daily
check "a new version gets a pull request, and its CI starts" equals "$(calls)" \
  $'create quickdraw/5.1.6 into dev: chore(deps): quickdraw 5.1.6\nci quickdraw/5.1.6'
check "there was nothing to merge" says "Opened #1"
check "and merge said so" equals "$merged" merged=false
check "its body is the notes" equals "$(pull 1 .body)" "## quickdraw 5.1.5 to 5.1.6"
check "the commit is one commit on dev" equals "$(git -C "$REMOTE" rev-parse quickdraw/5.1.6^)" "$(tip dev)"
check "by the bot" equals "$(git -C "$REMOTE" show -s --format='%an %cn: %s' quickdraw/5.1.6)" \
  "github-actions[bot] github-actions[bot]: chore(deps): quickdraw 5.1.6"
check "with a link as a link" equals \
  "$(git -C "$REMOTE" ls-tree quickdraw/5.1.6 .claude/skill | cut -d' ' -f1)" 120000

before="$(tip quickdraw/5.1.6)"
: > "$GH_LOG"
open
check "the same version again changes nothing" equals "$(calls)$(tip quickdraw/5.1.6)" "$before"

on_dev b.ts 'export const two = 2;'
upgrade
open
check "nor when dev got something else" equals "$(calls)$(tip quickdraw/5.1.6)" "$before"

on_dev package.json '{ "name": "app", "dependencies": { "@fitzzero/quickdraw-core": "^5.1.5" } }'
upgrade
open
check "a pull request that conflicts with dev is made again" equals "$(calls)" $'edit 1\nci quickdraw/5.1.6'
check "on dev as it is now" equals "$(git -C "$REMOTE" rev-parse quickdraw/5.1.6^)" "$(tip dev)"

jq '.runs = []' "$GH_STATE" > "$tmp/state" && mv "$tmp/state" "$GH_STATE"
: > "$GH_LOG"
open
check "a CI that never started is started" equals "$(calls)" "ci quickdraw/5.1.6"

export LATEST=5.1.7
: > "$GH_LOG"
daily
check "a newer version replaces the older pull request" equals "$(calls)" \
  $'create quickdraw/5.1.7 into dev: chore(deps): quickdraw 5.1.7\nclose 1: #2 replaces this one: it has quickdraw 5.1.7.\nci quickdraw/5.1.7'
check "and its branch goes" not tip quickdraw/5.1.6

export LATEST=5.1.6
: > "$GH_LOG"
before="$(tip quickdraw/5.1.7)"
daily
check "an older version than the open pull request's is no failure" exits 0
check "it changes nothing and closes nothing" equals \
  "$(calls)$(pulls_open) $(tip quickdraw/5.1.7)" "2 $before"
check "and opens nothing" not tip quickdraw/5.1.6
check "and it says why" says "which is newer"

fi

if [ "$part" = open-again ]; then

app by-hand 5.1.5
export FAKE_CODEMOD=left
daily
check "work that is left is in the body, with a warning on top" equals "$(pull 1 .body | sed -n '1p;$p')" \
  $'> [!WARNING]\n- [ ] `a.ts:1` do this'
on_branch quickdraw/5.1.6 a.ts
before="$(tip quickdraw/5.1.6)"
: > "$GH_LOG"
on_dev package.json '{ "name": "app", "dependencies": { "@fitzzero/quickdraw-core": "^5.1.5" } }'
daily
check "somebody's commit on the branch is left alone" equals "$(calls)$(tip quickdraw/5.1.6)" "$before"
check "and it says why" says "somebody else pushed to quickdraw/5.1.6"
export LATEST=5.1.7
daily
check "also when a newer version comes" equals "$(pulls_open) $(tip quickdraw/5.1.6)" "1 2 $before"
check "and the log says so" says "#1 (quickdraw 5.1.6) stays open"

app amended 5.1.5
daily
p fetch -q origin
p checkout -qB amended origin/quickdraw/5.1.6
echo "by hand" > "$person/a.ts"
p add -A
p commit -q --amend --no-edit
p push -q --force origin amended:quickdraw/5.1.6
before="$(tip quickdraw/5.1.6)"
daily
check "an amended commit is somebody's too" equals "$(tip quickdraw/5.1.6)" "$before"

app closed 5.1.5
daily
set_pull 1 '.state = "closed"'
: > "$GH_LOG"
daily
check "a pull request that somebody closed stays closed" equals "$(calls)" ""
check "and it says what to do" says "reopen it"

app elsewhere 5.1.5
daily
set_pull 1 '.base.ref = "main"'
before="$(tip quickdraw/5.1.6)"
: > "$GH_LOG"
daily
check "the branch of a pull request into another branch is left alone" equals "$(calls)$(tip quickdraw/5.1.6)" "$before"

app fork 5.1.5
jq '.pulls = [{ number: 1, state: "open", draft: false, head: { ref: "quickdraw/9.0.0", sha: "x", user: "other", repo: { full_name: "other/app" } }, base: { ref: "dev" } }]' \
  "$GH_STATE" > "$tmp/state" && mv "$tmp/state" "$GH_STATE"
daily
check "a fork's branch counts for nothing" says "Opened #2"

app workflow 5.1.5
export FAKE_CODEMOD=workflow
upgrade
open
check "a patch that touches .github/ is refused" exits 1
check "and it says so" says "touches .github/workflows/new.yml"
check "nothing was opened" equals "$(calls)$(tip quickdraw/5.1.6 || true)" ""
merge
check "and merge leaves it too" equals "$out" merged=false

app setting 5.1.5
export GH_FAILS=create
daily
check "a repository that doesn't let workflows open pull requests" exits 1
check "is told which setting it needs" says 'Allow GitHub Actions to create and approve pull requests'
export GH_FAILS=""
daily
check "and the next run opens it" equals "$(calls)" \
  $'create quickdraw/5.1.6 into dev: chore(deps): quickdraw 5.1.6\nci quickdraw/5.1.6'

app no-dispatch 5.1.5
export GH_FAILS=dispatch
daily
check "a CI that can't be started makes the run red" exits 1
# shellcheck disable=SC2016
check "and it says what the CI needs" says 'needs `workflow_dispatch:`'

app long 5.1.5
upgrade
seq -f "- [ ] \`a.ts:%g\` something that is left to do by hand" 5000 >> "$tmp/handed/notes.md"
open
check "a list that is too long for GitHub is cut" says "Opened #1"
check "and the body says where the rest is" equals "$(pull 1 .body | tail -n 1 | cut -c1-17)" "The list goes on."

# Somebody pushes after this run looked at the branch, and before it pushes.
app race 5.1.5
daily
on_dev package.json '{ "name": "app", "dependencies": { "@fitzzero/quickdraw-core": "^5.1.5" } }'
p fetch -q origin
p checkout -qB quickdraw/5.1.6 origin/quickdraw/5.1.6
echo "by hand" > "$person/a.ts"
save "the work that was left"
mkdir "$tmp/race"
real="$(command -v git)"
export real person
cat > "$tmp/race/git" << 'SH'
#!/usr/bin/env bash
[ "$1" != commit-tree ] || "$real" -C "$person" push -q origin quickdraw/5.1.6 >&2
exec "$real" "$@"
SH
chmod +x "$tmp/race/git"
upgrade
: > "$GH_LOG"
PATH="$tmp/race:$PATH" open
check "a push in the same moment makes the run red" exits 1
check "and is not overwritten" equals "$(calls)$(tip quickdraw/5.1.6)" "$(p rev-parse HEAD)"

app strange 5.1.5
upgrade
CI_FILE='../ci.yml' open
check "a ci that is no file name is refused" says "has to be the name of a file"
BASE_SHA="$(git -C "$REMOTE" commit-tree 'dev^{tree}' -m 'not on dev')" open
check "a commit that isn't on the base branch is refused" says "is no commit of dev"
check "and nothing was opened" equals "$(calls)" ""

fi

# --- merge -------------------------------------------------------------------

# unmerged <description> <why>: a run on this state merges nothing and says why.
unmerged() {
  local dev
  dev="$(tip dev)"
  : > "$GH_LOG"
  merge
  check "$1: exits 0" exits 0
  check "$1: not merged" equals "$out $(tip dev) $(grep -c '^merge' "$GH_LOG" || true)" "merged=false $dev 0"
  check "$1: says why" says "$2"
}

if [ "$part" = merge ]; then

app merges 5.1.5
daily
upgrade
unmerged "a CI that waits" "ci.yml is not green for its commit: queued"
ci_ends in_progress null
unmerged "a CI that runs" "ci.yml is not green for its commit: in_progress"
ci_ends completed '"failure"'
unmerged "a red CI" "ci.yml is not green for its commit: failure"
ci_ends completed '"cancelled"'
unmerged "a cancelled CI" "ci.yml is not green for its commit: cancelled"
green
jq '.runs += [.runs[0] | .conclusion = "failure"]' "$GH_STATE" > "$tmp/state"
cp "$GH_STATE" "$tmp/green"
cp "$tmp/state" "$GH_STATE"
unmerged "a green run and a red one" "success, failure"
jq '.runs[] |= (.event = "pull_request" | .conclusion = "action_required")' "$tmp/green" > "$GH_STATE"
unmerged "only runs that wait for an approval" "No run of ci.yml was started"
jq '.runs[0].head_sha = "another"' "$tmp/green" > "$GH_STATE"
unmerged "a green CI on another commit" "No run of ci.yml was started"
jq '.runs = []' "$tmp/green" > "$GH_STATE"
unmerged "no CI run" "No run of ci.yml was started"
cp "$tmp/green" "$GH_STATE"
GH_FAILS=runs unmerged "a GitHub that doesn't answer" "did not say how the CI"
LEFT=true unmerged "something is left by hand" "left to do by hand"
LEFT="" merge
check "it isn't known whether something is left: the run is red" exits 1
check "and nothing is merged" equals "$out$(grep -c '^merge' "$GH_LOG" || true)" 0
set_pull 1 '.draft = true'
unmerged "a draft" "It is a draft"
set_pull 1 '.draft = false'
set_pull 1 '.head.sha = "older"'
unmerged "a commit that GitHub doesn't show yet" "changed while this run looked"
set_pull 1 '.head.sha = null'
set_pull 1 '.title = "chore(deps): quickdraw 5.1.6, merge me" | .labels = ["merge"]'
GH_FAILS=merge unmerged "a rule of the base branch" "GitHub did not merge #1"
on_dev b.ts 'export const two = 2;'
unmerged "a dev that moved during the run" "dev got a new commit during this run"

daily
check "a green patch with nothing left is merged" equals "$merged" merged=true
check "with a subject of its own, whatever its title says" equals "$(calls)" \
  "merge 1: chore(deps): quickdraw 5.1.6 (#1)"
check "dev has the version, and what it got meanwhile" equals \
  "$(git -C "$REMOTE" show dev:b.ts; git -C "$REMOTE" show dev:bun.lock | grep -c 5.1.6)" $'export const two = 2;\n2'
check "the branch is gone" not tip quickdraw/5.1.6
: > "$GH_LOG"
open
check "open changes nothing when it still runs after it" equals "$(calls)$(tip quickdraw/5.1.6 || true)" ""
daily
check "the next run has nothing to do" equals "$(output changed)" false

p fetch -q origin
p checkout -qB dev origin/dev
p revert --no-edit dev > /dev/null
p push -q origin dev
: > "$GH_LOG"
daily
check "a release that somebody reverted doesn't come back" equals "$(calls)$merged" merged=false

fi

if [ "$part" = merge-refused ]; then

app minor 5.1.5
export LATEST=5.2.0
daily
green
upgrade
unmerged "a minor" "It is no patch release for this app"

app mixed 5.1.5
on_dev bun.lock "$(lockfile 5.1.5 | sed 's/skills@5.1.5/skills@5.0.9/')"
upgrade 5.1.5
check "an app with two versions is measured from the older one" \
  equals "$(cd "$tmp/checkout" && bash -c 'source "$1"; size_from HEAD 5.1.6' _ "$here/upgrade-app-lib.sh")" minor

app left 5.1.5
export FAKE_CODEMOD=left
daily
green
upgrade
unmerged "a pull request with notes" "left to do by hand"

app pushed 5.1.5
daily
on_branch quickdraw/5.1.6 a.ts
jq --arg sha "$(tip quickdraw/5.1.6)" '.runs[0].head_sha = $sha' "$GH_STATE" > "$tmp/state" && mv "$tmp/state" "$GH_STATE"
green
upgrade
unmerged "somebody's commit" "Somebody else pushed to it"

# A commit that says it is the bot's, and has more than the upgrade in it.
app forged 5.1.5
daily
p fetch -q origin
p checkout -qB forged origin/quickdraw/5.1.6
echo "something else" > "$person/a.ts"
p add -A
GIT_COMMITTER_NAME='github-actions[bot]' GIT_COMMITTER_EMAIL='41898282+github-actions[bot]@users.noreply.github.com' \
  p commit -q --amend --no-edit
p push -q --force origin forged:quickdraw/5.1.6
jq --arg sha "$(tip quickdraw/5.1.6)" '.runs[0].head_sha = $sha' "$GH_STATE" > "$tmp/state" && mv "$tmp/state" "$GH_STATE"
green
upgrade
unmerged "a commit that only looks like open's" "something else than the upgrade gives today"

app superseded 5.1.5
daily
green
export LATEST=5.1.7
upgrade
unmerged "a pull request that a newer version replaces" "no earlier run has a pull request open for 5.1.7"

app stale 5.1.5
export LATEST=5.1.7
daily
green
export LATEST=5.1.6
upgrade
unmerged "npm forgot the newer version" "no earlier run has a pull request open for 5.1.6"

fi

if [ "$part" = try ]; then

# --- try ---------------------------------------------------------------------

quickdraw="$tmp/quickdraw"
mkdir -p "$quickdraw/scripts" "$quickdraw/packages/core/src" "$tmp/tried" "$tmp/tarballs"
cp "$here/shipped-source.sh" "$quickdraw/scripts/"
# The real one has its tests in try-template.test.sh.
cat > "$quickdraw/scripts/try-template.sh" << 'SH'
mkdir -p "$2/logs"
echo "## quickdraw 5.1.6 to 5.1.7" > "$2/logs/upgrade.md"
echo "called with ${*:3}" >&2
[ -z "${FAKE_BROKEN:-}" ] || exit 1
echo "install ok 3"
if [ -n "${FAKE_RED:-}" ]; then
  echo "a.ts: error" > "$2/logs/check.log"
  echo "check failed 5"
  exit 3
fi
echo "check ok 5"
SH
git init -q "$quickdraw"
q() { git -C "$quickdraw" "$@"; }
# ships <file>: a commit of quickdraw that changes this file.
ships() {
  echo "$RANDOM$RANDOM" >> "$quickdraw/$1"
  q add -A
  q commit -qm "change $1"
}
ships packages/core/src/a.ts
last="$tmp/last/try"
changed() { run bash "$here/upgrade-app-try.sh" changed "$quickdraw" "$last"; }
try() { run bash "$here/upgrade-app-try.sh" run "$quickdraw" "$last" "$tmp/tried" "$tmp/tarballs" "$@"; }

changed
check "the first try runs" equals "$out" run=true
try check build
check "a fine try" exits 0
check "takes the steps that the app names" says "called with check build"
check "and reports each one, and what upgrade said" says $'| check | ok | 5 |\n\n## quickdraw 5.1.6 to 5.1.7'
changed
check "the same commit isn't tried again" equals "$out" run=false
ships README.md
changed
check "nor a change that reaches no package" equals "$out" run=false
AGAIN=true changed
check "a person can start it all the same" equals "$out" run=true
ships packages/core/src/a.ts
changed
check "a change to shipped source is tried" equals "$out" run=true
FAKE_BROKEN=1 try
check "a try that can't run fails" exits 1
changed
check "and doesn't count as one" equals "$out" run=true
FAKE_RED=1 try
check "a step that fails makes the run red" exits 3
check "and says which" says "this fails here: check."
check "with what it printed" says "a.ts: error"
changed
check "it isn't tried again either" equals "$out" run=false
check "but the run says that it failed" says "that one failed"
printf '%s\nok\n' 1234567890123456789012345678901234567890 > "$last"
changed
check "a last commit that is gone is a reason to try" equals "$out" run=true

fi

if [ "$failures" -gt 0 ]; then
  echo "$failures failed in $part"
  exit 1
fi
echo "$part passed."
