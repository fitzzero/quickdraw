#!/usr/bin/env bash
# Tries the packages on an app: installs their tarballs in a clone of the
# template (fitzzero/quickdraw-chat, the reference app) and runs the checks the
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
#                   links and generated files are rewritten.
#   <tarball dir>   what `npm pack` made of the packages, one tarball for each.
#   <step>          run only these of check, knip, build and test. install and
#                   generate always run, so naming one of them adds nothing.
#
# stdout is one line for each step, `<step> ok|failed <seconds>`, and nothing
# else. The steps:
#
#   install   bun install, with every @fitzzero/quickdraw-* entry of the
#             template's manifests pointed at its tarball
#   generate  the skill links, the Prisma client and the API pages
#   check, knip, build, test
#             the template's own scripts of these names
#
# The first two do what an upgrade does by itself: what they rewrite is no edit
# by hand, so only a command of theirs that fails counts. A step that fails runs
# once more, and is `failed` when it fails again: the registry, or a test with a
# time limit, can fail by chance. It doesn't stop the next steps, except install,
# which they all need.
#
# What a step printed is in <tarball dir>/logs/<step>.log, and in
# <step>.first.log what it printed when it failed at first. Exit codes:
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
rm -f "$logs"/{install,generate,check,knip,build,test}{,.first}.log

# Each run gets copies of its own: when the lockfile has a tarball's path, bun
# installs what it unpacked from there before, so a second run on the same clone
# would try the first run's packages.
copies="$(mktemp -d "$tarballs/run.XXXXXX")"
cp "$tarballs"/*.tgz "$copies"/ 2> /dev/null || fail "there is no tarball in $tarballs"

# As text, so that the formatter still finds the manifests as they were.
# shellcheck disable=SC2016
node -e '
  const fs = require("fs");
  const [folder, ...manifests] = process.argv.slice(1);
  const tarballs = fs.readdirSync(folder);
  const pointed = new Set();
  for (const manifest of manifests) {
    const text = fs.readFileSync(manifest, "utf8");
    const entry = /"@fitzzero\/(quickdraw-[a-z0-9-]+)"(\s*:\s*)"[^"]*"/g;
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
    if (next !== text) fs.writeFileSync(manifest, next);
  }
  if (pointed.size === 0) {
    console.error("try-template: no manifest of the template has a @fitzzero/quickdraw-* entry");
    process.exit(1);
  }
' "$copies" "${manifests[@]}" || fail "the template's manifests could not be pointed at the tarballs"

# The template's tests run on PGlite. Prisma wants a URL to generate its client,
# and nothing here may reach the database that the caller's shell names.
export DATABASE_URL="postgresql://nobody:nothing@127.0.0.1:1/none"
unset TEST_DATABASE_URL
# On GitHub's runners the tools would annotate this repository's pull request
# with the template's files.
unset GITHUB_ACTIONS

generate() {
  local failed=0
  # `prepare` makes the links, and --ignore-scripts skips it.
  ./node_modules/.bin/quickdraw-skills link || failed=1
  bun run db:generate || failed=1
  bun run docs:generate || failed=1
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

step install bun install --ignore-scripts || exit 3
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
