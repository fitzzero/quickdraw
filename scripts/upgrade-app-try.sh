#!/usr/bin/env bash
# The `try` job of .github/workflows/upgrade-app.yml: runs an app's own checks with
# the quickdraw that isn't released yet, and reports what breaks. It opens nothing
# and its job can only read.
#
# Usage:
#   bash scripts/upgrade-app-try.sh changed <quickdraw dir> <last file>
#   bash scripts/upgrade-app-try.sh run <quickdraw dir> <last file> <app dir> <tarball dir> [<step>...]
#
#   changed  prints run=true, or run=false when the shipped source is the same as at
#            the last try. With AGAIN=true, a run that a person started, it always
#            says true.
#   run      tries the tarballs on the app with <quickdraw dir>'s own
#            scripts/try-template.sh, where the steps are explained. Exit code 3
#            when one of them failed.
#
# <last file> is what the last try leaves for the next one: the commit, and how it
# went. A try that could not run doesn't write it, so the next one tries again.
set -euo pipefail
export LC_ALL=C

fail() {
  echo "::error::$*" >&2
  exit 1
}

[ "$#" -ge 3 ] || fail "usage: upgrade-app-try.sh changed|run <quickdraw dir> <last file> ..."
mode="$1"
quickdraw="$(cd "$2" && pwd)"
last="$3"
shift 3
commit="$(git -C "$quickdraw" rev-parse HEAD)"

case "$mode" in
  changed)
    run=true
    if [ "${AGAIN:-false}" != true ] && [ -f "$last" ]; then
      { read -r tried && read -r result; } < "$last" || fail "$last is not what a try leaves."
      # A commit that is gone, or a comparison that fails, is a reason to try.
      if git -C "$quickdraw" cat-file -e "$tried^{commit}" 2> /dev/null \
        && changed="$(cd "$quickdraw" && bash scripts/shipped-source.sh "$tried" "$commit")" \
        && [ -z "$changed" ]; then
        run=false
        if [ "$result" = ok ]; then
          echo "::notice::Nothing that quickdraw ships changed since the last try ($tried), and that one was fine." >&2
        else
          echo "::warning::Nothing that quickdraw ships changed since the last try ($tried), and that one failed. To try again, start this workflow by hand." >&2
        fi
      fi
    fi
    echo "run=$run"
    ;;
  run)
    [ "$#" -ge 2 ] || fail "usage: upgrade-app-try.sh run <quickdraw dir> <last file> <app dir> <tarball dir> [<step>...]"
    app="$1"
    tarballs="$(cd "$2" && pwd)"
    shift 2
    status=0
    lines="$(bash "$quickdraw/scripts/try-template.sh" "$app" "$tarballs" "$@")" || status=$?
    [ "$status" -eq 0 ] || [ "$status" -eq 3 ] || fail "The try could not run (exit code $status). The reason is above."
    red="$(awk '$2 == "failed" { print $1 }' <<< "$lines")"
    # Between two markers GitHub follows no command that a step printed.
    token="$(node -p 'crypto.randomUUID()')"
    for step in $red; do
      echo "::group::What $step printed"
      echo "::stop-commands::$token"
      cat "$tarballs/logs/$step.log"
      echo "::$token::"
      echo "::endgroup::"
    done
    {
      echo "## quickdraw's dev (${commit:0:7}) in this app"
      echo
      echo '| Step | Result | Seconds |'
      echo '| --- | --- | --- |'
      awk '{ print "| " $1 " | " $2 " | " $3 " |" }' <<< "$lines"
      echo
      if [ -f "$tarballs/logs/upgrade.md" ]; then cat "$tarballs/logs/upgrade.md"; fi
    } | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
    mkdir -p "$(dirname "$last")"
    if [ -n "$red" ]; then
      printf '%s\nfailed\n' "$commit" > "$last"
      echo "::error::With quickdraw's dev (${commit:0:7}) this fails here: $(paste -sd ' ' - <<< "$red")." >&2
      exit 3
    fi
    printf '%s\nok\n' "$commit" > "$last"
    ;;
  *) fail "unknown mode '$mode' (expected changed or run)" ;;
esac
