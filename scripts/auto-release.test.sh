#!/usr/bin/env bash
# Tests for scripts/auto-release.sh. Run from anywhere:
#   bash scripts/auto-release.test.sh
# Each case builds a throwaway repository in the shape this one publishes from
# (four manifests at one version, core's version.ts, bun.lock's workspace
# entries, a CHANGELOG), isolated from the caller's git config.
set -euo pipefail
export LC_ALL=C

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/auto-release.sh"
here="$(dirname "$script")"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com

failures=0
status=0
out=""
err=""
repo=""

# run <args...>: runs auto-release.sh in $repo, capturing status, stdout, stderr.
run() {
  status=0
  (cd "$repo" && bash "$script" "$@") > "$tmp/stdout" 2> "$tmp/stderr" || status=$?
  out="$(cat "$tmp/stdout")"
  err="$(cat "$tmp/stderr")"
}

report() {
  if [ "$1" = ok ]; then
    echo "ok   - $2"
  else
    echo "FAIL - $2"
    echo "       exit $status, stdout: '$out'"
    echo "       stderr: '$err'"
    failures=$((failures + 1))
  fi
}

# expect_plan <description> <key=value>...: the run succeeded and printed each
# of these lines.
expect_plan() {
  local description="$1"
  shift
  local missing=""
  for pair in "$@"; do
    printf '%s\n' "$out" | grep -qxF "$pair" || missing="$missing $pair"
  done
  if [ "$status" -eq 0 ] && [ -z "$missing" ]; then
    report ok "$description"
  else
    report fail "$description (missing:$missing)"
  fi
}

# expect_refused <description> <stderr text>: the run failed and said why.
expect_refused() {
  if [ "$status" -ne 0 ] && [[ "$err" == *"$2"* ]]; then report ok "$1"; else report fail "$1"; fi
}

# expect_file <description> <path> <text>: <path> in $repo contains <text>.
expect_file() {
  if grep -qF "$3" "$repo/$2" 2> /dev/null; then report ok "$1"; else report fail "$1 ($2 lacks '$3')"; fi
}

# seed <name> <version>: a repository at <version>, committed, $repo set to it.
seed() {
  repo="$tmp/$1"
  local version="$2"
  mkdir -p "$repo"/packages/{core/src,lint/plugin,skills/rules,codemod/src}
  for pkg in core lint skills codemod; do
    cat > "$repo/packages/$pkg/package.json" << JSON
{
  "name": "@fitzzero/quickdraw-$pkg",
  "version": "$version",
  "type": "module"
}
JSON
  done
  printf 'export const QUICKDRAW_VERSION = "%s";\n' "$version" > "$repo/packages/core/src/version.ts"
  {
    echo '{'
    echo '  "lockfileVersion": 1,'
    echo '  "workspaces": {'
    for pkg in core lint skills codemod; do
      echo "    \"packages/$pkg\": {"
      echo "      \"name\": \"@fitzzero/quickdraw-$pkg\","
      echo "      \"version\": \"$version\","
      echo '    },'
    done
    echo '  },'
    echo '}'
  } > "$repo/bun.lock"
  printf '# Changelog\n\n## [Unreleased]\n\n- something\n' > "$repo/CHANGELOG.md"
  echo 'export const made = 1;' > "$repo/packages/core/src/index.ts"
  echo '# readme' > "$repo/README.md"
  git -C "$repo" init -q
  git -C "$repo" add -A
  git -C "$repo" commit -qm "seed $version"
}

# commit <path> <text>: writes the file and commits it.
commit() {
  mkdir -p "$(dirname "$repo/$1")"
  printf '%s\n' "$2" > "$repo/$1"
  git -C "$repo" add -A
  git -C "$repo" commit -qm "change $1"
}

# changelog <line>...: commits a CHANGELOG with these lines under its title.
changelog() {
  commit CHANGELOG.md "$(printf '%s\n' '# Changelog' '' "$@")"
}

# seed_changed <name> <version>: <version> is out and tagged, and shipped
# source changed since.
seed_changed() {
  seed "$1" "$2"
  git -C "$repo" tag "core-v$2"
  commit packages/core/src/feature.ts "export const feature = 1;"
}

# --- the version in the repository is not on npm: publish it -----------------

seed unpublished 5.0.1
changelog '## [5.0.1]' '' '### Server' '' '- something'
run
expect_plan "an unpublished version is the release" action=publish version=5.0.1 previous=5.0.1 size=

seed unpublished-minor 5.1.0
changelog '## [Unreleased]' '' '## [5.1.0]' '' '### Behavior changes' '' '- a call differs'
run
expect_plan "an unpublished minor may change behaviour" action=publish version=5.1.0

seed unpublished-prerelease 5.0.1-rc.1
changelog '## [5.0.1-rc.1]' '' '### Behavior changes' '' '- a call differs'
run
expect_plan "and so may a prerelease" action=publish version=5.0.1-rc.1

seed unpublished-patch 5.0.10
changelog '## [5.0.10]' '' '### Behavior changes' '' '- a call differs'
run
expect_refused "an unpublished patch that changes behaviour" "5.0.10 is a patch"

seed unpublished-leftover 5.0.1
changelog '## [Unreleased]' '' '- a later fix' '' '## [5.0.1]' '' '- something'
run
expect_refused "an unpublished version with entries under Unreleased" "to '## [5.0.1]'"
expect_refused "it says what else a missing tag can mean" "git fetch --tags"
if [ -z "$out" ]; then report ok "a refusal prints no plan"; else report fail "a refusal prints no plan"; fi

seed unpublished-headings 5.1.7
for heading in 'Breaking changes' 'Upgrading from 5.1.6'; do
  changelog '## [5.1.7]' '' "### $heading" '' '- a call differs'
  run
  expect_refused "an unpublished patch with '$heading'" "- a call differs"
done
changelog '## [5.1.7]' '' '### Removed' '' '- an internal helper'
run
expect_refused "an unpublished patch with 'Removed'" "or under the part it is about"
changelog '## [5.1.7]' '' '### Server' '' '- **Behavior change: a call differs.**'
run
expect_refused "an unpublished patch with a marker in an entry" "**Behavior change: a call differs.**"

seed unpublished-breaking 5.2.0
changelog '## [5.2.0]' '' '### Breaking changes' '' '- a call is gone'
run
expect_refused "an unpublished minor with a breaking change" "5.2.0 is not a major"
changelog '## [Unreleased]' '' '### Breaking changes' '' '- a call is gone' '' '## [5.2.0]' '' '- something'
run
expect_refused "and with one that waits under Unreleased" "bumps the four packages to 6.0.0"
changelog '## [5.2.0]' '' '### Server' '' '- **Behavior change: a call differs.**'
run
expect_plan "an unpublished minor with a marker in an entry" action=publish version=5.2.0
changelog '## [5.2.0]' '' '### Server' '' '- **Breaking for types: x**'
run
expect_refused "but not with 'breaking' in one" "- **Breaking for types: x**"
for heading in Changed 'Changed (breaking)' 'Upgrading from 5.1'; do
  changelog '## [5.2.0]' '' "### $heading" '' '- **Breaking for types: x**'
  run
  expect_refused "nor below '$heading'" "- **Breaking for types: x**"
done

seed unpublished-major 6.0.0
changelog '## [6.0.0]' '' '### Breaking changes' '' '- a call is gone' '' '### Upgrading from 5' '' 'Read this.' \
  '' '### Removed' '' '- another call'
run
expect_plan "an unpublished major may break" action=publish version=6.0.0

# 5.1.10 is not 5.1.1, whose section stands below it.
seed unpublished-prefix 5.1.10
changelog '## [5.1.10]' '' '- a fix' '' '## [5.1.1]' '' '### Behavior changes' '' '- a call differs'
run
expect_plan "a section is found by its whole version" action=publish version=5.1.10

# What stands there would ship inside this version.
for newer in 5.2.0 5.1.10 6.0.0; do
  seed "unpublished-below-$newer" 5.1.7
  changelog "## [$newer]" '' '### Behavior changes' '' '- a call differs' '' '## [5.1.7]' '' '- a fix'
  run
  expect_refused "an unpublished version below a section for $newer" "under '## [5.1.7]'"
  expect_refused "it names that section" "## [$newer]"
done
seed unpublished-prerelease-below 5.2.0-rc.1
changelog '## [5.2.0]' '' '- the next' '' '## [5.2.0-rc.1]' '' '- a fix'
run
expect_plan "a prerelease below its own release" action=publish version=5.2.0-rc.1
changelog '## [5.3.0]' '' '- the next' '' '## [5.2.0-rc.1]' '' '- a fix'
run
expect_refused "but not below a later one" "under '## [5.2.0-rc.1]'"

seed npm-silent 5.1.6
git -C "$repo" tag core-v5.1.6
run
expect_refused "a version with a tag that npm does not show" "run this again when npm answers"

# --- what CI says before main does -------------------------------------------

# Nobody published these yet: a major bumped by hand, or a publish that failed.
seed ci-major 6.0.0
major=('## [6.0.0]' '' '### Breaking changes' '' '- a call is gone')
changelog "${major[@]}"
run --by-tag --write
expect_plan "--by-tag: an honest major" action=publish version=6.0.0
changelog '## [Unreleased]' '' '### Server' '' '- a fix' '' "${major[@]}"
run --by-tag --write
expect_refused "--by-tag: a fix under Unreleased" "to '## [6.0.0]'"
expect_refused "it says what to do while the release runs" "wait until the tag core-v6.0.0"
changelog '## [Unreleased]' '' '### Breaking changes' '' '- another is gone' '' "${major[@]}"
run --by-tag --write
expect_refused "--by-tag: a breaking entry under Unreleased" "to '## [6.0.0]'"

seed ci-patch 5.1.7
changelog '## [5.1.7]' '' '### Behavior changes' '' '- a call differs'
run --by-tag --write
expect_refused "--by-tag: a patch by hand that changes behaviour" "5.1.7 is a patch"

seed ci-published 5.1.6
git -C "$repo" tag core-v5.1.6
commit packages/core/src/feature.ts "export const feature = 1;"
run --by-tag
expect_plan "--by-tag: a version with a tag is published" action=bump version=5.1.7
git -C "$repo" tag core-v5.1.7
run --published
expect_refused "a next version that is out already" "core-v5.1.7 exists already"
run --by-tag
expect_plan "--by-tag: only says so" action=bump version=5.1.7

# --- it is on npm, with no tag to compare against: seed the tag --------------

seed unanchored 5.0.1
run --published
expect_plan "a published version with no release tag releases nothing" action=none version=5.0.1 anchor=

# --- it is on npm and tagged ------------------------------------------------

seed quiet 5.0.1
git -C "$repo" tag core-v5.0.1
commit packages/core/src/index.test.ts "// a test"
commit packages/core/README.md "# docs"
commit bench/run.ts "// not published"
run --published
expect_plan "tests, docs and unpublished code release nothing" action=none version=5.0.1 anchor=core-v5.0.1 changed=0

seed bumped 5.0.1
git -C "$repo" tag core-v5.0.1
commit packages/core/src/feature.ts "export const feature = 1;"
run --published
expect_plan "shipped source bumps the patch" action=bump version=5.0.2 previous=5.0.1 anchor=core-v5.0.1 changed=1 size=patch

seed manifest 5.0.1
git -C "$repo" tag core-v5.0.1
commit packages/lint/package.json '{ "name": "@fitzzero/quickdraw-lint", "version": "5.0.1", "dependencies": {} }'
run --published
expect_plan "a manifest is shipped source" action=bump version=5.0.2

# @fitzzero/quickdraw-skills ships Markdown, so .md counts there and nowhere else.
seed skills 5.0.1
git -C "$repo" tag core-v5.0.1
commit packages/skills/rules/quickdraw-access.md "# a rule"
run --published
expect_plan "the skills package's Markdown is shipped source" action=bump version=5.0.2 changed=1

seed hooks 5.0.1
git -C "$repo" tag core-v5.0.1
commit packages/skills/hooks/no-bare-bun.mjs "export {};"
run --published
expect_plan "the skills package's hooks are shipped source" action=bump version=5.0.2 changed=1

# --- the size, from the CHANGELOG -------------------------------------------

seed docs-only 5.1.6
git -C "$repo" tag core-v5.1.6
changelog '## [Unreleased]' '' '### Breaking changes' '' '- a call is gone'
run --published
expect_refused "a wrong entry without a change to shipped source" "is a major"

older=('## [5.1.6] - 2026-01-01' '' '### Behavior changes' '' '- an older change')

seed_changed behavior 5.1.6
changelog '## [Unreleased]' '' '### Server' '' '- a fix' '' '### Behavior changes' '' '- a call differs'
run --published
expect_plan "a behaviour change is a minor" action=bump version=5.2.0 previous=5.1.6 size=minor
run --published --write --date 2026-10-10
expect_file "--write bumps to the minor" packages/core/src/version.ts 'QUICKDRAW_VERSION = "5.2.0"'
expect_file "--write dates the minor's heading" CHANGELOG.md '## [5.2.0] - 2026-10-10'

seed_changed behavior-suffix 5.1.6
changelog '## [Unreleased]' '' '### Behavior changes for 5.1 apps' '' '- a call differs'
run --published
expect_plan "a longer heading counts" version=5.2.0 size=minor

seed_changed behavior-spelling 5.1.6
changelog '## [Unreleased]' '' '### Behaviour Changes' '' '- a call differs'
run --published
expect_plan "the other spelling counts" version=5.2.0 size=minor

seed_changed behavior-crlf 5.1.6
changelog $'## [Unreleased]\r' $'\r' $'### Behavior changes\r' $'\r' $'- a call differs\r'
run --published
expect_plan "Windows line endings count" version=5.2.0 size=minor
run --published --write --date 2026-10-10
expect_file "and --write dates their heading" CHANGELOG.md '## [5.2.0] - 2026-10-10'

seed_changed behavior-empty 5.1.6
changelog '## [Unreleased]' '' '### Behavior changes' '' '### Server' '' '- a fix'
run --published
expect_plan "a heading with no entry is a patch" version=5.1.7 size=patch

seed_changed behavior-older 5.1.6
changelog '## [Unreleased]' '' '### Server' '' '- a fix' '' "${older[@]}"
run --published
expect_plan "a behaviour change in an older section is a patch" version=5.1.7 size=patch

seed_changed no-unreleased 5.1.6
changelog "${older[@]}"
run --published
expect_plan "no Unreleased section is a patch" version=5.1.7 size=patch

seed_changed breaking 5.1.6
changelog '## [Unreleased]' '' '### Behavior changes' '' '- a call differs' '' '### Breaking changes' '' '- a call is gone'
run --published
expect_refused "a breaking change" "is a major"
expect_refused "it names the entry" "- a call is gone"
expect_refused "and says who bumps" "The pull request that brings it bumps the four packages to 6.0.0"

seed_changed upgrading 5.1.6
changelog '## [Unreleased]' '' '### Upgrading from 5.1.6' '' '- a call differs'
run --published
expect_refused "an Upgrading heading" "under '### Behavior changes'"

seed_changed removed 5.1.6
changelog '## [Unreleased]' '' '### Removed' '' '- an internal helper'
run --published
expect_refused "a heading that says something changes, and not for whom" "or under the part it is about"
expect_refused "it names the heading" ": ### Removed"
expect_refused "and the entry" ": - an internal helper"

# --- near misses: never a patch without a word --------------------------------

seed_changed near 5.1.6
released=$'\n\n## [5.1.6] - 2026-01-01\n\n### Behavior changes\n\n- shipped\n'
# expect_size <minor|patch|refused> <description> <changelog, as printf %b>:
# what the script's reader answers. It is asked alone, to keep this table quick.
expect_size() {
  printf '# Changelog\n\n%b%s' "$3" "$released" > "$repo/CHANGELOG.md"
  status=0
  out="$(cd "$repo" && node "$here/changelog.mjs" next 5.1.6 2> "$tmp/stderr")" || status=$?
  err="$(cat "$tmp/stderr")"
  case "$1" in
    refused) expect_refused "$2" "auto-release:   CHANGELOG.md:" ;;
    *) expect_plan "$2" "$1" ;;
  esac
}
u='## [Unreleased]\n\n'
e='\n\n- a call differs'

expect_size minor "two spaces after ###" "$u###  Behavior changes$e"
expect_size minor "a tab after ###" "$u###\tBehavior changes$e"
expect_size minor "a space before ###" "$u ### Behavior changes$e"
expect_size minor "a bold heading" "$u### **Behavior changes**$e"
expect_size minor "a closing ###" "$u### Behavior changes ###$e"
expect_size minor "a sub-heading above the entry" "$u### Behavior changes\n\n#### Server$e"
expect_size minor "a paragraph above the entry" "$u### Behavior changes\n\nRead these.$e"
expect_size minor "the adjective in the heading" "$u### Behavioral changes$e"
expect_size minor "types that break, below the heading" "$u### Behavior changes\n\n- **Breaking for types: x**"
expect_size minor "a '## ' line in a code block above" "$u- a fix:\n\n\`\`\`bash\n## x\n\`\`\`\n\n### Behavior changes$e"

for heading in '## Behavior changes' '#### Behavior changes' '### Server\n\n#### Behavior changes' \
  '### Server: behavior changes' '### Changed behavior' '### Changes in behavior' \
  '### Security (behavior changes)' '**Behavior changes**' 'Behavior changes\n----' \
  '### Changed (breaking)' '### Behavior and breaking changes' '### Upgrade notes' \
  '### Behavior changes\n\n#### Breaking' '### Removed' '### Removals' '### Changed' '### Changes' \
  '### Deprecated' '### Deprecations' '### Migration' '### Migrating from 5.1' '## Removed' '#### Changed'; do
  expect_size refused "a heading '$heading'" "$u$heading$e"
done
for entry in '* a call differs' '+ a call differs' ' - a call differs' '1. a call differs' \
  'A call differs now.' '| before | after |' '#### get() refuses unknown ids\n\nIt answered null.'; do
  expect_size refused "below the heading, '$entry'" "$u### Behavior changes\n\n$entry"
  expect_size refused "below a breaking one, '$entry'" "$u### Breaking changes\n\n$entry"
done
for entry in '- **Behavior change: a call differs.**' '- **Breaking for types: x**' \
  '- A fix. Later calls.\n  **Behaviour\n  change:** a call differs.' '- it changes the behavior of a call' \
  '- **Behavioral change: a call differs.**' '- a fix, with a behavioural change'; do
  expect_size refused "below ### Server, '$entry'" "$u### Server\n\n$entry"
done
for section in '## Unreleased' '## [unreleased]' '##  [Unreleased]' '## [Unreleased] - soon' \
  '## [5.1.7]' '## [5.2.0] (unreleased)' '## [6.0.0]'; do
  expect_size refused "a section '$section'" "$section\n\n### Behavior changes$e"
done
expect_size refused "two unreleased sections" "$u- a fix\n\n$u- another"
expect_size refused "above every section" "### Behavior changes$e"
expect_size refused "a code block that never ends" "$u- a fix:\n\n\`\`\`bash\n## x\n\n### Behavior changes$e"

expect_size patch "an empty heading at another level" "$u### Server\n\n- a fix\n\n#### Behavior changes"
expect_size patch "an empty heading that decides nothing" "$u### Removed\n\n### Server\n\n- a fix"
expect_size patch "a heading about change topics" "$u### Change topics\n\n- a fix"
expect_size patch "an entry that speaks of behaviour alone" "$u### Server\n\n- the documented behavior is back"

mkdir -p "$tmp/bin"
printf '#!/usr/bin/env bash\ncase "$*" in *changelog.mjs*) exit 0 ;; esac\nexec "%s" "$@"\n' "$(command -v node)" > "$tmp/bin/node"
chmod +x "$tmp/bin/node"
real_path="$PATH"
PATH="$tmp/bin:$PATH"
run --published
PATH="$real_path"
expect_refused "a reader that answers nothing" "gave no size"

# --- the changelog as it stood before real releases ---------------------------

# before <version> <last version>: this repository's CHANGELOG just before
# <version>, above the one that <last version> shipped. Only the last version
# gets a tag: 5.1.2's entries stood under 5.1.1 until 5.1.6 was out.
before() {
  seed "before-$1" "$2"
  git -C "$here" show "core-v$2:CHANGELOG.md" > "$repo/CHANGELOG.md"
  commit packages/core/src/feature.ts "export const feature = 1;"
  git -C "$repo" tag "core-v$2"
  git -C "$here" show "core-v$1^:CHANGELOG.md" > "$repo/CHANGELOG.md"
  commit packages/core/src/feature.ts "export const feature = 2;"
  run --published
}
if git -C "$here" rev-parse --verify --quiet 'core-v5.1.5^' > /dev/null; then
  before 5.1.1 5.1.0
  expect_plan "5.1.1 is a patch" version=5.1.1 size=patch
  before 5.1.5 5.1.4
  expect_plan "5.1.5 is a patch" version=5.1.5 size=patch
  before 5.1.3 5.1.2
  for entry in "**Behavior change: the admin kit's reads" '**Behavior change: a server that cannot' \
    '**Behavior change: calls through' '**Behavior change: a handshake' '**Breaking for types: `trackPrisma`'; do
    expect_refused "5.1.3 is not a patch: $entry" "$entry"
  done
  if [ "$(grep -c 'CHANGELOG.md:' <<< "$err")" = 5 ]; then report ok "and it names no other"; else report fail "and it names no other"; fi
else
  echo "skip - the changelog before real releases: this clone has no tags or no history"
fi

# --- entries under a version that is already out -----------------------------

seed late 5.1.6
changelog '## [5.1.6] - 2026-01-01' '' '- the first change' '- the second change'
git -C "$repo" tag core-v5.1.6
changelog '## [5.1.6] - 2026-01-01' '' '- the first change' '- the late change' '- the second change'
run --published
expect_refused "an entry under a released version" "'## [Unreleased]'"
expect_refused "it names the entry" "- the late change"
if [[ "$err" != *"- the first change"* ]]; then
  report ok "and not the ones that shipped"
else
  report fail "and not the ones that shipped"
fi

changelog '## [Unreleased]' '' '- the late change' '' \
  '## [5.1.6] - 2026-01-01' '' '- the first change, corrected' '- the second change'
commit packages/core/src/feature.ts "export const feature = 1;"
run --published
expect_plan "a corrected entry is not a late one" action=bump version=5.1.7

expect_late() {
  run --published
  expect_refused "$1" "Not in core-v5.1.6"
}
changelog '## [5.1.6] - 2026-01-01' '' '- the first change' '- the second change' '* the late change'
expect_late "a late entry with another bullet"
expect_refused "what to do with one that did ship" "If it did ship with it"
changelog '## [5.1.6] - 2026-01-01' '' '- the first change' '- the second change, in two parts:' '  - one' '  - two'
run --published
expect_plan "an indented line is no late entry" action=bump version=5.1.7

# The card stayed open over two releases.
changelog '## [5.1.7] - 2026-01-02' '' '- a fix' '' \
  '## [5.1.6] - 2026-01-01' '' '- the first change' '- the late change' '- the second change'
sed -i.bak 's/5\.1\.6/5.1.7/' "$repo"/packages/*/package.json
rm "$repo"/packages/*/package.json.bak
git -C "$repo" tag core-v5.1.7
expect_late "an entry under an older version"
expect_refused "it names that entry" "- the late change"

# 5.1.6 shipped with its entries under another version, moved afterwards.
seed_changed sectionless 5.1.6
changelog '## [5.1.6] - 2026-01-01' '' '- the first change'
run --published
expect_plan "a release that shipped without a section is not compared" action=bump version=5.1.7

# --- what it refuses -------------------------------------------------------

seed split 5.0.1
printf '{\n  "name": "@fitzzero/quickdraw-lint",\n  "version": "5.0.2"\n}\n' > "$repo/packages/lint/package.json"
run
expect_refused "four versions that disagree" "share one version"

seed broken 5.0.1
printf '{\n  "name": "@fitzzero/quickdraw-core"\n}\n' > "$repo/packages/core/package.json"
run
expect_refused "a manifest with no version" "has no version"

seed prerelease 5.1.0-rc.1
git -C "$repo" tag core-v5.1.0-rc.1
commit packages/core/src/feature.ts "export const feature = 1;"
run --published
expect_plan "a published prerelease is never bumped by machine" action=none version=5.1.0-rc.1
changelog '## [Unreleased]' '' '### Breaking changes' '' '- a call is gone' '' '## [5.1.0-rc.1]' '' '- something'
run --published
expect_plan "whatever waits for the next one" action=none version=5.1.0-rc.1

# --- --write ---------------------------------------------------------------

seed written 5.0.1
git -C "$repo" tag core-v5.0.1
commit packages/core/src/feature.ts "export const feature = 1;"
run --published --write --date 2026-10-10
expect_plan "--write still prints the plan" action=bump version=5.0.2
expect_file "--write bumps core's manifest" packages/core/package.json '"version": "5.0.2"'
expect_file "--write bumps the codemod's manifest" packages/codemod/package.json '"version": "5.0.2"'
expect_file "--write bumps QUICKDRAW_VERSION" packages/core/src/version.ts 'QUICKDRAW_VERSION = "5.0.2"'
expect_file "--write dates the CHANGELOG's Unreleased heading" CHANGELOG.md '## [5.0.2] - 2026-10-10'
if [ "$(grep -c '"version": "5.0.2"' "$repo/bun.lock")" = 4 ]; then
  report ok "--write bumps all four bun.lock entries"
else
  report fail "--write bumps all four bun.lock entries"
fi

seed quiet-write 5.0.1
git -C "$repo" tag core-v5.0.1
run --published --write
expect_plan "--write with nothing to release writes nothing" action=none
expect_file "the manifest is untouched" packages/core/package.json '"version": "5.0.1"'
expect_file "the CHANGELOG heading is untouched" CHANGELOG.md '## [Unreleased]'

if [ "$failures" -eq 0 ]; then
  echo "auto-release.test: all cases passed"
else
  echo "auto-release.test: $failures case(s) failed" >&2
  exit 1
fi
