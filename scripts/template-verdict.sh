#!/usr/bin/env bash
# What a red check of the template says about the change that CI tried on it.
#
#   With the change | With its base | Declared | Listed | Verdict
#   red             | red           | -        | -      | warning: it was red before
#   red             | green         | yes      | yes    | warning, with the entries and the places
#   red             | green         | yes      | no     | error: an app that upgrades hears nothing of it
#   red             | green         | no       | -      | error: it breaks an app and doesn't say so
#
# Declared: the change has an entry for apps in CHANGELOG.md. Listed: `upgrade` names
# a place in the template that it doesn't name with the base, so an app that upgrades
# hears where its work is.
#
# The base commit decides and not the size of the next version: as soon as one
# behaviour change waits for its release the next version is a minor, and by that
# nothing would ever fail. It also answers for a template that is broken by
# itself, and for an earlier change that the template still has to follow.
#
# Usage:
#   bash scripts/template-verdict.sh <change> <base> <entries> <notes> <base notes>
#
#   <change>   a file with the lines of scripts/try-template.sh for the change
#   <base>     the same for its base commit, for the steps that are red in <change>
#   <entries>  a file with what `scripts/changelog.mjs declares` printed: the
#              entries that tell an app of the change. Empty when there is none.
#   <notes>    logs/upgrade.md of the run with the change: what `upgrade` printed
#   <base notes>
#              the same with its base commit. Neither has to exist: an install that
#              failed, or that needed no `upgrade`, printed nothing.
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

[ "$#" -eq 5 ] || fail "usage: template-verdict.sh <change> <base> <entries> <notes> <base notes>"
for file in "${@:1:3}"; do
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

# places <file>: the places in the app's code that `upgrade` left to a person, a line
# each: `<note>` in `<file>`. Not the line number, which another edit in the file moves,
# and not the commands that failed, which stand in the same list without a note.
places() {
  [ -f "$1" ] || return 0
  awk '
    /^### / {
      note = ""
      if (match($0, /\(`[a-z0-9-]+`, [^()]*\)$/)) {
        note = substr($0, RSTART + 2)
        sub(/`.*/, "", note)
      }
    }
    note != "" && /^- \[ \] `/ {
      place = substr($0, 8)
      sub(/(:[0-9]+)?`.*/, "", place)
      print "`" note "` in `" place "`"
    }
  ' "$1" | sort
}

# A second place in the same file counts too: comm pairs the lines one by one.
listed="$(comm -23 <(places "$4") <(places "$5") | uniq)"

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
if [ -n "$broken" ] && [ -n "$entries" ] && [ -n "$listed" ]; then
  say warning "The template needs work for this change" \
    "Green with the base commit and red with this change: $broken. The change says so in CHANGELOG.md, so an app hears of it:$newline$entries${newline}And 'quickdraw-codemod upgrade' lists where:$newline$listed"
elif [ -n "$broken" ] && [ -n "$entries" ]; then
  say error "An app that upgrades hears nothing of this change" \
    "Green with the base commit and red with this change: $broken. The change says so in CHANGELOG.md, but 'quickdraw-codemod upgrade' lists no place in the template that it doesn't list without the change. Write the upgrade note that finds it (docs/releasing.md, \"An upgrade note\"), or change it so that it breaks nothing."
  status=1
elif [ -n "$broken" ]; then
  say error "This change breaks an app and doesn't say so" \
    "Green with the base commit and red with this change: $broken. This change needs work in an app. Change it so it doesn't, or put it under '### Behavior changes' in CHANGELOG.md (docs/releasing.md)."
  status=1
fi
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  printf '## The template with this change\n\n%s%s\n' "$table" "$summary" >> "$GITHUB_STEP_SUMMARY"
fi
exit "$status"
