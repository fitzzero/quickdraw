#!/usr/bin/env bash
# Tries the packages on an app: installs their tarballs in a clone of the
# template (fitzzero/quickdraw-starter, the reference app) and runs the checks the
# template runs on itself.
#
# .github/workflows/ci.yml runs it for every change to shipped source, so that a
# change that breaks an app shows on its pull request and not in an app after
# the release. docs/releasing.md says how to run it by hand.
#
# Tarballs, as npm hands them out, and never links: a link has every file of a
# package, also one that its `files` list forgets.
#
# Usage:
#   bash scripts/try-template.sh <template dir> <tarball dir> [<step>...]
#
#   <template dir>  a scratch clone of the template. Its manifests, lockfile,
#                   links and generated files are rewritten. What it has changed
#                   already, by a run before this one or by hand, becomes a
#                   commit of the clone.
#   <tarball dir>   what `npm pack` made of the packages, one tarball for each.
#   <step>          run only these of check, knip, build and test. install and
#                   generate always run, so naming one of them adds nothing.
#
# stdout is one line for each step, `<step> ok|failed <seconds>`, and nothing
# else. The steps:
#
#   install   `quickdraw-codemod upgrade --from <tarball dir>`, the packed one:
#             what an app runs to try packages that aren't released
#   generate  the skill links, the Prisma client and the API pages (the scripts
#             db:generate and docs:generate, where the app has them)
#   check, knip, build, test
#             the template's own scripts of these names
#
# The first two do what an upgrade does by itself: what they rewrite is no edit
# by hand, so only a command of theirs that fails counts. Upgrade notes that are
# left by hand, `upgrade`'s exit code 3, are no failure: what the template needs
# shows in the next steps. A step that fails runs once more, and is `failed` when
# it fails again: the registry, or a test with a time limit, can fail by chance.
# It doesn't stop the next steps, except install, which they all need.
#
# A codemod from before `upgrade`, which a base commit can still have, is no use
# for the install. Then this script points the manifests at the tarballs itself.
#
# What a step printed is in <tarball dir>/logs/<step>.log, and in
# <step>.first.log what it printed when it failed at first. What `upgrade` did and
# what it leaves is in logs/upgrade.md, and on stderr. Exit codes:
#
#   0  every step is ok
#   1  it could not run (bad arguments, no template, no tarball for an entry)
#   3  a step failed
set -euo pipefail
export LC_ALL=C

GATES=(check knip build test)

fail() {
  echo "try-template: $*" >&2
  exit 1
}

[ "$#" -ge 2 ] || fail "usage: try-template.sh <template dir> <tarball dir> [<step>...]"
template="$(cd "$1" 2> /dev/null && pwd)" || fail "there is no folder '$1'"
tarballs="$(cd "$2" 2> /dev/null && pwd)" || fail "there is no folder '$2'"
shift 2
for step in "$@"; do
  case "$step" in
    install | generate | check | knip | build | test) ;;
    *) fail "unknown step '$step' (expected install, generate, check, knip, build or test)" ;;
  esac
done
wanted=" ${*:-${GATES[*]}} "

# Found, not listed: a package the template adds later has entries too.
manifests=()
while IFS= read -r manifest; do
  manifests+=("$template/$manifest")
done < <(git -C "$template" ls-files -- ':(glob)**/package.json')
[ "${#manifests[@]}" -gt 0 ] || fail "$template is no clone of the template: git knows no package.json there"

logs="$tarballs/logs"
mkdir -p "$logs"
rm -f "$logs"/{install,generate,check,knip,build,test}{,.first}.log "$logs/upgrade.md"

# Each run gets copies of its own: when the lockfile has a tarball's path, bun
# installs what it unpacked from there before, so a second run on the same clone
# would try the first run's packages.
copies="$(mktemp -d "$tarballs/run.XXXXXX")"
cp "$tarballs"/*.tgz "$copies"/ 2> /dev/null || fail "there is no tarball in $tarballs"

codemod=("$copies"/fitzzero-quickdraw-codemod-[0-9]*.tgz)
[ -f "${codemod[0]}" ] && [ "${#codemod[@]}" -eq 1 ] \
  || fail "there has to be one tarball of @fitzzero/quickdraw-codemod in $tarballs"
# Told by the message of a codemod from before `upgrade`. If it were told by
# something that a newer one has, a fault in that would go unseen here.
upgrades=yes
case "$(tar -xzOf "${codemod[0]}" package/dist/cli.js)" in
  *"the only transform is v5"*) upgrades=no ;;
esac

# The packages that core releases, and so the ones with a tarball. The library only
# defines things, and in a shell of its own none of them reaches this script.
# shellcheck source=scripts/upgrade-app-lib.sh
released="$(. "$(dirname "${BASH_SOURCE[0]}")/upgrade-app-lib.sh" && echo "$RELEASED")"

# Every entry of these needs a tarball. Without `upgrade`, it's pointed at it too: as
# text, so that the formatter still finds the manifests as they were. Another package,
# @fitzzero/quickdraw-ui for example, stays the one that the template asks for.
# shellcheck disable=SC2016
node -e '
  const fs = require("fs");
  const [upgrades, released, folder, ...manifests] = process.argv.slice(1);
  const tarballs = fs.readdirSync(folder);
  const pointed = new Set();
  for (const manifest of manifests) {
    const text = fs.readFileSync(manifest, "utf8");
    const entry = new RegExp(`"@fitzzero/(quickdraw-(?:${released}))"(\\s*:\\s*)"[^"]*"`, "g");
    const next = text.replace(entry, (_, name, colon) => {
      const found = tarballs.filter((it) => new RegExp(`^fitzzero-${name}-\\d.*\\.tgz$`).test(it));
      if (found.length !== 1) {
        console.error(
          `try-template: ${manifest} needs @fitzzero/${name}, and there are ${found.length} tarballs of it`,
        );
        process.exit(1);
      }
      pointed.add(name);
      return `"@fitzzero/${name}"${colon}${JSON.stringify(`file:${folder}/${found[0]}`)}`;
    });
    if (upgrades === "no" && next !== text) fs.writeFileSync(manifest, next);
  }
  if (pointed.size === 0) {
    console.error("try-template: no manifest of the template has an entry of @fitzzero/quickdraw-(" + released + ")");
    process.exit(1);
  }
' "$upgrades" "$released" "$copies" "${manifests[@]}" || fail "the template's manifests don't fit the tarballs"

# `upgrade` wants a tree without changes, and a run before this one leaves some.
# As a commit they stay, also an edit that somebody tries in the clone.
if [ "$upgrades" = yes ] && [ -n "$(git -C "$template" status --porcelain --untracked-files=no)" ]; then
  git -C "$template" -c user.name=try-template -c user.email=try-template@localhost -c commit.gpgSign=false \
    commit --quiet --no-verify --all --message "What the clone had before a run of try-template.sh"
  echo "try-template: committed the changes in $template" >&2
fi

# The template's tests run on PGlite. Prisma wants a URL to generate its client,
# and nothing here may reach the database that the caller's shell names.
export DATABASE_URL="postgresql://nobody:nothing@127.0.0.1:1/none"
unset TEST_DATABASE_URL
# On GitHub's runners the tools would annotate this repository's pull request
# with the template's files.
unset GITHUB_ACTIONS

# The packed command, installed as an app gets it and not run from this
# repository: a file that its `files` list forgets has to be missed here.
upgrade() {
  local status=0
  # What a try of this step that failed has changed.
  git reset --quiet --hard || return 1
  mkdir -p "$copies/codemod"
  echo '{}' > "$copies/codemod/package.json"
  (cd "$copies/codemod" && bun add --ignore-scripts "${codemod[0]}") || return 1
  "$copies/codemod/node_modules/.bin/quickdraw-codemod" upgrade . --from "$tarballs" \
    | tee "$logs/upgrade.md" || status=$?
  [ "$status" -eq 0 ] || [ "$status" -eq 3 ]
}

generate() {
  local failed=0
  # An app other than the template may have no skills, or not these scripts.
  # `prepare` makes the links, and --ignore-scripts skips it.
  if grep -q '"@fitzzero/quickdraw-skills"' package.json; then
    ./node_modules/.bin/quickdraw-skills link || failed=1
  fi
  local script
  for script in db:generate docs:generate; do
    if jq -e --arg script "$script" '.scripts[$script]' package.json > /dev/null; then
      bun run "$script" || failed=1
    else
      echo "try-template: the app has no script $script"
    fi
  done
  return "$failed"
}

failures=0
# step <name> <command>...: runs it in the template and prints its line.
step() {
  local name="$1" started="$SECONDS" result=ok
  local log="$logs/$1.log"
  shift
  if ! (cd "$template" && "$@") > "$log" 2>&1 < /dev/null; then
    mv "$log" "$logs/$name.first.log"
    if (cd "$template" && "$@") > "$log" 2>&1 < /dev/null; then
      echo "try-template: $name failed once and passed when it ran again: $logs/$name.first.log" >&2
    else
      echo "try-template: $name failed twice: $log" >&2
      result=failed
      failures=$((failures + 1))
    fi
  fi
  echo "$name $result $((SECONDS - started))"
  [ "$result" = ok ]
}

if [ "$upgrades" = yes ]; then
  step install upgrade || exit 3
  cat "$logs/upgrade.md" >&2
else
  step install bun install --ignore-scripts || exit 3
fi
step generate generate || true
for gate in "${GATES[@]}"; do
  if [[ "$wanted" == *" $gate "* ]]; then
    # One package at a time, as the template's own CI runs its tests: side by
    # side they reach their time limits on a machine with few cores.
    if [ "$gate" = test ]; then export TURBO_CONCURRENCY=1; fi
    step "$gate" bun run "$gate" || true
  fi
done
[ "$failures" -eq 0 ] || exit 3
