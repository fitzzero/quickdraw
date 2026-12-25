#!/usr/bin/env bash
# What a red check of the template says about the change that CI tried on it.
#
#   With the change | With its base | The change declares it | Verdict
#   red             | red           | -                      | warning: it was red before
#   red             | green         | yes                    | warning, with the entries
#   red             | green         | no                     | error: it breaks an app and doesn't say so
#
# The base commit decides and not the size of the next version: as soon as one
# behaviour change waits for its release the next version is a minor, and by that
# nothing would ever fail. It also answers for a template that is broken by
# itself, and for an earlier change that the template still has to follow.
#
# Usage:
#   bash scripts/template-verdict.sh <change> <base> <entries>
#
#   <change>   a file with the lines of scripts/try-template.sh for the change
#   <base>     the same for its base commit, for the steps that are red in <change>
#   <entries>  a file with what `scripts/changelog.mjs declares` printed: the
#              entries that tell an app of the change. Empty when there is none.
#
# It prints GitHub's annotations and writes the two runs side by side to the
# job's summary, when there is one. Exit codes: 0, 1 for an error of the table,
# and 2 when it could not tell.
set -euo pipefail
export LC_ALL=C

fail() {
  echo "template-verdict: $*" >&2
  exit 2
}

[ "$#" -eq 3 ] || fail "usage: template-verdict.sh <change> <base> <entries>"
for file in "$@"; do
  [ -f "$file" ] || fail "there is no file '$file'"
done
[ -s "$1" ] || fail "the run with the change has no line"
change="$1"
base="$2"
entries="$(cat "$3")"
newline=$'\n'

# line <file> <step>: its result and seconds, or nothing when it did not run.
line() {
  awk -v step="$2" '$1 == step { print $2 " (" $3 " s)" }' "$1"
}

before=""
broken=""
table="| Step | With this change | With its base |$newline| --- | --- | --- |"
while read -r step result seconds; do
  with_base="$(line "$base" "$step")"
  if [ "$result" = failed ]; then
    case "$with_base" in
      ok*) broken="$broken, $step" ;;
      failed*) before="$before, $step" ;;
      *)
        # Nothing runs in an app that can't even be installed with the base.
        [[ "$(line "$base" install)" == failed* ]] || fail "the run with the base has no line for '$step'"
        with_base="not installed"
        before="$before, $step"
        ;;
    esac
  fi
  table="$table$newline| \`$step\` | $result ($seconds s) | ${with_base:-not run} |"
done < "$change"
before="${before#, }"
broken="${broken#, }"

# say <error|warning> <title> <text>: an annotation is one line, with its line
# breaks as %0A, so a % of the text is escaped first.
summary=""
say() {
  local text="${3//\%/%25}"
  echo "::$1 title=$2::${text//$newline/%0A}"
  # Two spaces before one keep it a line break in Markdown.
  summary="$summary$newline$newline**$2.** ${3//$newline/  $newline}"
}

status=0
if [ -n "$before" ]; then
  say warning "The template was red before this change" \
    "Red with the base commit too: $before. If this change adds something to that, only the log shows it."
fi
if [ -n "$broken" ] && [ -n "$entries" ]; then
  say warning "The template needs work for this change" \
    "Green with the base commit and red with this change: $broken. The change says so in CHANGELOG.md, so an app hears of it:$newline$entries"
elif [ -n "$broken" ]; then
  say error "This change breaks an app and doesn't say so" \
    "Green with the base commit and red with this change: $broken. This change needs work in an app. Change it so it doesn't, or put it under '### Behavior changes' in CHANGELOG.md (docs/releasing.md)."
  status=1
fi
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  printf '## The template with this change\n\n%s%s\n' "$table" "$summary" >> "$GITHUB_STEP_SUMMARY"
fi
exit "$status"
