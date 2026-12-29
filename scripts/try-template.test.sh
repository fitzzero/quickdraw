#!/usr/bin/env bash
# Tests for the scripts of CI's template job: try-template.sh,
# template-verdict.sh, shipped-source.sh and `changelog.mjs declares`.
# Run from anywhere:
#   bash scripts/try-template.test.sh
# The template here is a small workspace with the template's script names, and
# the packages are a file or two each, so nothing is fetched. The packed codemod is
# a stand-in too: packages/codemod/test has the tests of the real `upgrade`. It
# needs bun, as the script does.
set -euo pipefail
export LC_ALL=C

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$tmp"' EXIT

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com
unset GITHUB_STEP_SUMMARY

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
silent() { [ -z "$out" ]; }
equals() { [ "$1" = "$2" ]; }
# lines <line>...: stdout is these lines, with every number of seconds as N.
lines() { [ "$(sed -E 's/ [0-9]+$/ N/' <<< "$out")" = "$(printf '%s\n' "$@")" ]; }

# --- try-template.sh ---------------------------------------------------------

# pack_codemod [old]: the tarball of the codemod, or of one from before `upgrade`.
pack_codemod() {
  rm -rf "$tmp/package"
  mkdir -p "$tmp/package/dist"
  echo '{"name":"@fitzzero/quickdraw-codemod","version":"5.1.6","type":"module","bin":{"quickdraw-codemod":"cli.mjs"}}' \
    > "$tmp/package/package.json"
  # Installs the tarballs in the template's place as the real one does, from a
  # folder that is new for each content, and notes how it was called. It ends with
  # the exit code in the file exit-upgrade, one time with that in once-upgrade.
  cat > "$tmp/package/cli.mjs" << 'JS'
#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const [command, app, option, from] = process.argv.slice(2);
appendFileSync("ran", "upgrade\n");
console.error(`called with ${command} ${app} ${option} ${from}`);
if (execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" }) !== "") {
  console.error("the tree has changes");
  process.exit(1);
}
const tarballs = readdirSync(from).filter((it) => it.endsWith(".tgz"));
const hash = createHash("sha256");
for (const it of tarballs) hash.update(readFileSync(`${from}/${it}`));
const folder = `${from}/upgrade-${hash.digest("hex").slice(0, 12)}`;
for (const it of tarballs) cpSync(`${from}/${it}`, `${folder}/${it}`);
for (const manifest of ["package.json", "packages/shared/package.json"]) {
  const text = readFileSync(manifest, "utf8").replace(
    /"@fitzzero\/(quickdraw-[a-z]+)": "[^"]*"/g,
    (_, name) => `"@fitzzero/${name}": "file:${folder}/${tarballs.find((it) => it.includes(`${name}-5`))}"`,
  );
  writeFileSync(manifest, text);
}
const { status } = spawnSync("bun", ["install", "--ignore-scripts"], { stdio: "inherit" });
console.log("what upgrade says");
const once = existsSync("once-upgrade");
const wanted = [once ? "once-upgrade" : "exit-upgrade"].filter((it) => existsSync(it));
process.exitCode = status || Number(wanted.map((it) => readFileSync(it, "utf8")).join("") || 0);
if (once) rmSync("once-upgrade");
JS
  chmod +x "$tmp/package/cli.mjs"
  if [ "${1:-}" = old ]; then
    echo 'fail("the only transform is v5")' > "$tmp/package/dist/cli.js"
  else
    echo '// upgrade or v5' > "$tmp/package/dist/cli.js"
  fi
  tar -czf "$tarballs/fitzzero-quickdraw-codemod-5.1.6.tgz" -C "$tmp" package
}

# pack <content of core>: the tarballs of the other packages, which the template
# installs.
pack() {
  rm -rf "$tmp/package"
  mkdir -p "$tmp/package" "$tarballs"
  echo '{"name":"@fitzzero/quickdraw-core","version":"5.1.6"}' > "$tmp/package/package.json"
  echo "$1" > "$tmp/package/made.txt"
  tar -czf "$tarballs/fitzzero-quickdraw-core-5.1.6.tgz" -C "$tmp" package
  echo '{"name":"@fitzzero/quickdraw-lint","version":"5.1.6"}' > "$tmp/package/package.json"
  tar -czf "$tarballs/fitzzero-quickdraw-lint-5.1.6.tgz" -C "$tmp" package
  echo '{"name":"@fitzzero/quickdraw-skills","version":"5.1.6","bin":{"quickdraw-skills":"cli.mjs"}}' \
    > "$tmp/package/package.json"
  cat > "$tmp/package/cli.mjs" << 'JS'
#!/usr/bin/env node
import { appendFileSync } from "node:fs";
appendFileSync("ran", `skills ${process.argv.slice(2).join(" ")}\n`);
JS
  chmod +x "$tmp/package/cli.mjs"
  tar -czf "$tarballs/fitzzero-quickdraw-skills-5.1.6.tgz" -C "$tmp" package
}

# app <name> [old]: a template and the tarballs for it, $template and $tarballs.
app() {
  template="$tmp/$1/template"
  tarballs="$tmp/$1/tarballs"
  mkdir -p "$template/packages/shared"
  cat > "$template/package.json" << 'JSON'
{
  "name": "app",
  "private": true,
  "workspaces": ["packages/*"],
  "scripts": {
    "db:generate": "sh script.sh db",
    "docs:generate": "sh script.sh docs",
    "check": "sh script.sh check",
    "knip": "sh script.sh knip",
    "build": "sh script.sh build",
    "test": "sh script.sh test"
  },
  "devDependencies": {
    "@fitzzero/quickdraw-lint": "^5.1.6",
    "@fitzzero/quickdraw-skills": "^5.1.6"
  }
}
JSON
  cat > "$template/packages/shared/package.json" << 'JSON'
{
  "name": "@project/shared",
  "dependencies": { "@fitzzero/quickdraw-core": "^5.1.6" }
}
JSON
  # Each script notes that it ran, prints what it sees, and fails when told to:
  # always with a file fail-<script>, one time with a file once-<script>.
  cat > "$template/script.sh" << 'SH'
echo "$1" >> ran
echo "side by side: ${TURBO_CONCURRENCY-yes}"
echo "urls: $DATABASE_URL ${TEST_DATABASE_URL-unset} actions: ${GITHUB_ACTIONS-unset}"
(cd packages/shared && node -e '
  const made = require.resolve("@fitzzero/quickdraw-core/made.txt");
  console.log("core: " + require("fs").readFileSync(made, "utf8"));
')
if [ -e "once-$1" ]; then
  rm "once-$1"
  echo "by chance"
  exit 1
fi
[ ! -e "fail-$1" ]
SH
  git -C "$template" init -q
  git -C "$template" add -A
  git -C "$template" commit -qm template
  pack first
  pack_codemod "${2:-}"
}

try() { run bash "$here/try-template.sh" "$template" "$tarballs" "$@"; }
log() { cat "$tarballs/logs/$1.log"; }
ran() { paste -sd ',' - < "$template/ran"; }
says_log() { grep -qF "$2" "$tarballs/logs/$1.log"; }

app green
export DATABASE_URL=postgresql://real/one TEST_DATABASE_URL=postgresql://real/two GITHUB_ACTIONS=true
try
unset DATABASE_URL TEST_DATABASE_URL GITHUB_ACTIONS
check "every step is ok" exits 0
check "a line for each step" lines "install ok N" "generate ok N" "check ok N" "knip ok N" "build ok N" "test ok N"
check "in this order" equals "$(ran)" "upgrade,skills link,db,docs,check,knip,build,test"
check "the install is the packed upgrade from the tarballs" says_log install "called with upgrade . --from $tarballs"
check "what it says is on stderr" grep -qx "what upgrade says" <<< "$err"
check "and in a file of its own" grep -qx "what upgrade says" "$tarballs/logs/upgrade.md"
check "the app has the packages of the tarballs" equals "$(log check | grep '^core:')" "core: first"
check "the caller's databases stay out" equals \
  "$(log test | grep '^urls:')" "urls: postgresql://nobody:nothing@127.0.0.1:1/none unset actions: unset"
check "the tests run one package at a time" says_log test "side by side: 1"
check "and nothing else does" says_log build "side by side: yes"

# The first run has changed the clone, and somebody tries an edit there.
echo 'echo edited' >> "$template/script.sh"
pack second
try check
check "a second run on the clone tries the new packages" equals "$(log check | grep '^core:')" "core: second"
check "with the edit that was made in the clone" says_log check "edited"
check "it says that it committed what was changed" says "committed the changes in $template"
check "in one commit" equals "$(git -C "$template" rev-list --count HEAD)" 2

app notes
echo 3 > "$template/exit-upgrade"
try check
check "notes that are left by hand are no failure" exits 0
check "and the steps go on" lines "install ok N" "generate ok N" "check ok N"
check "what is left is said" says "what upgrade says"
echo 1 > "$template/exit-upgrade"
try check
check "an upgrade that fails is one" lines "install failed N"
check "and nothing else runs" exits 3
check "after a second try" equals "$(ran)" "upgrade,skills link,db,docs,check,upgrade,upgrade"
rm "$template/exit-upgrade"
echo 1 > "$template/once-upgrade"
: > "$template/ran"
try check
check "one that failed by chance starts from the clone as it was" lines "install ok N" "generate ok N" "check ok N"
check "and what it printed is kept" grep -qx "what upgrade says" "$tarballs/logs/install.first.log"

# As the base commit of a change can have it.
app old old
try
check "with a codemod from before upgrade, every step is ok too" exits 0
check "without it" equals "$(ran)" "skills link,db,docs,check,knip,build,test"
check "the app has the packages of the tarballs all the same" equals "$(log check | grep '^core:')" "core: first"
check "the entry of a nested manifest points at its tarball" grep -qE \
  '^  "dependencies": \{ "@fitzzero/quickdraw-core": "file:/.*/fitzzero-quickdraw-core-5\.1\.6\.tgz" \}$' \
  "$template/packages/shared/package.json"
check "and those of the root at theirs" equals \
  "$(grep -oE '"file:.*"' "$template/package.json" | sed -E 's/.*(quickdraw-[a-z]+).*/\1/' | paste -sd ',' -)" \
  "quickdraw-lint,quickdraw-skills"
check "nothing else in a manifest changes" equals "$(git -C "$template" diff --numstat -- package.json | cut -f 1,2)" $'2\t2'

# The lockfile has the paths of the first run now.
pack second
try check
check "a second run on that clone tries the new packages too" equals "$(log check | grep '^core:')" "core: second"
check "and commits nothing" equals "$(git -C "$template" rev-list --count HEAD)" 1

# An app that has quickdraw-ui too, which core doesn't release: nobody packs it. The
# manifest is of no workspace, so that bun doesn't fetch it from GitHub.
for codemod in new old; do
  app "ui-$codemod" "$codemod"
  mkdir -p "$template/apps/web"
  cat > "$template/apps/web/package.json" << 'JSON'
{
  "name": "web",
  "dependencies": {
    "@fitzzero/quickdraw-core": "^5.1.6",
    "@fitzzero/quickdraw-ui": "github:fitzzero/quickdraw-ui#21a812a"
  }
}
JSON
  git -C "$template" add -A
  git -C "$template" commit -qm "a second web app"
  try
  check "with quickdraw-ui in a manifest, every step is ok ($codemod codemod)" lines \
    "install ok N" "generate ok N" "check ok N" "knip ok N" "build ok N" "test ok N"
  check "and its entry is as it was" grep -qxF \
    '    "@fitzzero/quickdraw-ui": "github:fitzzero/quickdraw-ui#21a812a"' "$template/apps/web/package.json"
  # The stand-in for `upgrade` leaves this manifest alone, so only the old way shows here.
  if [ "$codemod" = old ]; then
    check "beside one of core's, which points at its tarball" grep -qE \
      '^    "@fitzzero/quickdraw-core": "file:/.*/fitzzero-quickdraw-core-5\.1\.6\.tgz",$' \
      "$template/apps/web/package.json"
  fi
  rm "$tarballs"/*core*
  try
  check "one of core's without a tarball still stops it" says \
    "needs @fitzzero/quickdraw-core, and there are 0 tarballs of it"
  check "as no red step" exits 1
done

app red
touch "$template/fail-check" "$template/fail-build"
try
check "a step that fails has an exit code of its own" exits 3
check "and doesn't stop the next ones" lines \
  "install ok N" "generate ok N" "check failed N" "knip ok N" "build failed N" "test ok N"
check "it says where the output is" says "try-template: check failed twice: $tarballs/logs/check.log"
check "a step that fails runs once more" equals "$(ran)" "upgrade,skills link,db,docs,check,check,knip,build,build,test"
rm "$template/fail-check" "$template/fail-build"
: > "$template/ran"
try knip build
check "only the named steps run" equals "$(ran)" "upgrade,skills link,db,docs,knip,build"
: > "$template/ran"
try generate
check "naming a step of the set-up runs none of the others" equals "$(ran)" "upgrade,skills link,db,docs"
check "the logs are those of the last run" [ ! -e "$tarballs/logs/check.log" ]

app chance
touch "$template/once-test"
try test
check "a step that fails by chance is not red" lines "install ok N" "generate ok N" "test ok N"
check "and no failure" exits 0
check "it is said" says "test failed once and passed when it ran again: $tarballs/logs/test.first.log"
check "and what it printed then is kept" grep -qx "by chance" "$tarballs/logs/test.first.log"

app generate
touch "$template/fail-db"
try test
check "a set-up that fails is red, and the steps still run" lines "install ok N" "generate failed N" "test ok N"
check "with all of its commands" equals "$(ran)" "upgrade,skills link,db,docs,skills link,db,docs,test"

app install
sed -i.bak 's|"devDependencies": {|"devDependencies": { "nowhere": "file:./nowhere.tgz",|' "$template/package.json"
try
check "nothing runs when the install fails" lines "install failed N"
check "which is red too" exits 3

app refused
rm "$tarballs"/*core*
try
check "an entry without a tarball" says "needs @fitzzero/quickdraw-core, and there are 0 tarballs"
check "is no red step" exits 1
check "and prints no line" silent
cp "$tarballs/fitzzero-quickdraw-lint-5.1.6.tgz" "$tarballs/fitzzero-quickdraw-lint-5.1.7.tgz"
try
check "two tarballs of one package" says "needs @fitzzero/quickdraw-lint, and there are 2 tarballs"
try lint
check "a step that does not exist" says "unknown step 'lint'"
rm "$tarballs"/*codemod*
try
check "a folder without the codemod" says "one tarball of @fitzzero/quickdraw-codemod in $tarballs"
check "is no red step either" exits 1
rm "$tarballs"/*.tgz
try
check "a folder without tarballs" says "there is no tarball in $tarballs"
pack first
pack_codemod
git -C "$template" rm -rq --cached packages package.json
try
check "a folder git has no manifest of" says "is no clone of the template"
echo '{ "name": "@fitzzero/quickdraw-starter" }' > "$template/package.json"
git -C "$template" add package.json
try
check "an app without quickdraw" says "no manifest of the template has"
template="$tmp/nowhere"
try
check "no template" says "there is no folder '$tmp/nowhere'"

# --- template-verdict.sh -----------------------------------------------------

entry='CHANGELOG.md:9: - **A call differs,** within 5% of it'
# What `upgrade` prints about an app with a place of each note, which its own tests
# hold to the real thing, and the same without one note. Neither file has to exist.
report="$here/../packages/codemod/test/fixtures/v5-app.notes.md"
without="$tmp/without.md"
awk '/^### /{ skip = /`rowless-methods`/ } !skip' "$report" > "$without"
# verdict <with the change> <with its base> <entries> [<notes> <base notes>]: the
# first three are the text of a file, as printf's %b, and the last two are files.
verdict() {
  printf '%b' "$1" > "$tmp/change"
  printf '%b' "$2" > "$tmp/base"
  printf '%s' "$3" > "$tmp/entries"
  run bash "$here/template-verdict.sh" \
    "$tmp/change" "$tmp/base" "$tmp/entries" "${4:-$tmp/none.md}" "${5:-$tmp/none.md}"
}
setup='install ok 9\ngenerate ok 20\n'

verdict "${setup}check ok 60\n" "" "$entry"
check "green says nothing" silent
check "and passes" exits 0
verdict "${setup}check failed 60\n" "${setup}check failed 50\n" ""
check "red before is a warning" says "::warning title=The template was red before this change::"
check "and passes" exits 0
verdict "${setup}check failed 60\n" "${setup}check ok 50\n" ""
check "red by this change fails" exits 1
check "it is an error" says "::error title=This change breaks an app and doesn't say so::"
check "that names the step" says "red with this change: check."
check "and says what to do" says "put it under '### Behavior changes' in CHANGELOG.md"
red_by_change() { verdict "${setup}check failed 60\n" "${setup}check ok 50\n" "$@"; }
red_by_change "$entry"$'\n''CHANGELOG.md:12: - another' "$report" "$without"
check "red by a change that says so and lists where passes" exits 0
check "with a warning, and the entries in one line" says \
  "so an app hears of it:%0ACHANGELOG.md:9: - **A call differs,** within 5%25 of it%0ACHANGELOG.md:12: - another%0A"
check "and the place that upgrade lists only with the change" says \
  "lists where:%0A\`rowless-methods\` in \`apps/api/src/services/message.ts\`"
check "and no other" equals "$(grep -o '` in `' <<< "$out" | wc -l | tr -d ' ')" 1
red_by_change "$entry" "$report"
check "with a base whose codemod said nothing, every place is new" exits 0
red_by_change "$entry" "$report" "$report"
check "red by a change that says so and lists nothing new fails" exits 1
check "it is an error of its own" says "::error title=An app that upgrades hears nothing of this change::"
check "that says what to write" says 'Write the upgrade note that finds it (docs/releasing.md, "An upgrade note")'
red_by_change "$entry"
check "and so does one that says nothing at all" exits 1
red_by_change "" "$report" "$without"
check "a place in the list doesn't stand in for the entry" says "This change breaks an app and doesn't say so"
sed -E 's/^(- \[ \] `[^`]*):[0-9]+`/\1:999`/' "$report" > "$tmp/moved.md"
red_by_change "$entry" "$tmp/moved.md" "$report"
check "a place that only moved is not new" exits 1
{ cat "$without"; printf '%s\n' '### `bun run docs:generate` failed' '' '- [ ] `a.ts:1` nothing of a note'; } > "$tmp/failed.md"
red_by_change "$entry" "$tmp/failed.md" "$without"
check "nor is a command that failed" exits 1
awk '{ print } /`socketOptions`|quickdraw\.ts:/ && /^- / { sub(/:[0-9]+/, ":70"); print }' "$report" > "$tmp/second.md"
red_by_change "$entry" "$tmp/second.md" "$report"
check "a second place in the same file is" says "%0A\`socket-retries\` in \`apps/web/src/quickdraw.ts\`"
verdict "${setup}check failed 60\nknip failed 5\nbuild failed 9\n" "${setup}check ok 50\nknip failed 5\nbuild ok 70\n" ""
check "a step that was red before excuses no other" exits 1
check "the error names those of this change" says "red with this change: check, build."
check "and the warning the other" says "Red with the base commit too: knip."
verdict "install failed 3\n" "${setup}" ""
check "an install that this change breaks fails" exits 1
verdict "${setup}check failed 60\n" "install failed 3\n" ""
check "an app that could not be installed with the base was red before" exits 0
verdict "" "" ""
check "a run with the change that has no line is no answer" exits 2
verdict "${setup}check failed 60\n" "$setup" ""
check "nor is one with the base that broke off" exits 2
check "and names the step" says "has no line for 'check'"
export GITHUB_STEP_SUMMARY="$tmp/summary"
verdict "${setup}check failed 60\nknip ok 5\n" "${setup}check ok 50\n" "$entry" "$report" "$without"
unset GITHUB_STEP_SUMMARY
check "the summary has the two runs side by side" grep -qxF '| `check` | failed (60 s) | ok (50 s) |' "$tmp/summary"
check "and the steps that ran once" grep -qxF '| `knip` | ok (5 s) | not run |' "$tmp/summary"
check "and the entries as they are" grep -qF "$entry" "$tmp/summary"
check "and the places" grep -qF '`rowless-methods` in `apps/api/src/services/message.ts`' "$tmp/summary"

# --- changelog.mjs declares --------------------------------------------------

repo="$tmp/changelog"
mkdir "$repo"
git -C "$repo" init -q
# changelog <line>...: commits a CHANGELOG with these lines under its title.
changelog() {
  printf '%s\n' '# Changelog' '' "$@" > "$repo/CHANGELOG.md"
  git -C "$repo" add -A
  git -C "$repo" commit -qm changelog --allow-empty
}
# declares <version>: what the last commit declares, against the one before.
declares() { cd "$repo" && node "$here/changelog.mjs" declares "$1" "${2:-HEAD^}"; }

old=('- an older change' '  over two lines')
changelog '## [Unreleased]' '' '### Behavior changes' '' "${old[@]}" '' '### Server' '' '- a call differs' \
  '' '## [5.1.6]' '' '### Behavior changes' '' '- one that is out'
git -C "$repo" tag core-v5.1.6
run declares 5.1.6 HEAD
check "the same changelog declares nothing" silent
check "which is no error" exits 0

changelog '## [Unreleased]' '' '### Behavior changes' '' "${old[@]}" '- a call differs' '' \
  '## [5.1.6]' '' '### Behavior changes' '' '- one that is out'
run declares 5.1.6
check "an entry that moved under the heading is new" equals "$out" "CHANGELOG.md:9: - a call differs"

changelog '## [Unreleased]' '' '### Server' '' '- **Behavior change: another call differs.**' '' \
  '### Behaviour changes for apps' '' \
  '- an **older** change over two lines' '- a call differs' '' \
  '## [5.1.6]' '' '### Behavior changes' '' '- one that is out' '- one that came late'
run declares 5.1.6
check "one under another heading, one that wraps otherwise and one of a release are not" silent

changelog '## [Unreleased]' '' '### Behavior changes' '' "${old[@]}" '- a call differs, and so does another'
run declares 5.1.6
check "an entry that says more is" equals "$out" "CHANGELOG.md:9: - a call differs, and so does another"

changelog '## [6.0.0]' '' '### Behavior changes' '' '- a call differs, and so does another' '' \
  '### Breaking changes' '' '- a call is gone'
run declares 6.0.0
check "a major bumped by hand has its entry under its own version" equals \
  "$out" "CHANGELOG.md:11: - a call is gone"

run declares 6.0.0 nowhere
check "a base that does not exist is an error" [ "$status" -ne 0 ]

# --- shipped-source.sh -------------------------------------------------------

# put <path>...: commits a change to each file.
put() {
  for path in "$@"; do
    mkdir -p "$(dirname "$repo/$path")"
    echo x >> "$repo/$path"
  done
  git -C "$repo" add -A
  git -C "$repo" commit -qm "change $*"
}
shipped() { cd "$repo/packages" && bash "$here/shipped-source.sh" "${1:-HEAD^}" HEAD; }

put packages/core/src/index.ts packages/skills/rules/a.md packages/lint/package.json packages/core/src/index.test.ts \
  packages/core/README.md packages/core/test/app.ts docs/a.md bench/run.ts
run shipped
check "shipped source, and nothing else that changed" lines \
  packages/core/src/index.ts packages/lint/package.json packages/skills/rules/a.md
put packages/core/src/index.test.ts packages/lint/README.md
run shipped
check "tests and documents print nothing" silent
check "and are no error" exits 0
run shipped nowhere
check "a commit that does not exist is one" [ "$status" -ne 0 ]

if [ "$failures" -eq 0 ]; then
  echo "try-template.test: all cases passed"
else
  echo "try-template.test: $failures case(s) failed" >&2
  exit 1
fi
