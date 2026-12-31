#!/usr/bin/env bash
# Keeps the issue of .github/workflows/app-advisories.yml: opens it with the first
# advisory, writes the report into it again every day, and closes it when none is left.
# Tested by packages/skills/test/app-ci-scripts.test.mjs.
#
# Usage: bash scripts/app-advisories.sh <exit code of quickdraw-audit> <its report>
#
# TITLE is the issue's title and BASE the branch that was audited. GH_TOKEN and GH_REPO
# are for gh. It fails while an advisory is open, so that the day's run is red.
set -euo pipefail

status="$1"
report="$2"

# An audit that could not run says nothing: leave the issue alone. A finding always comes
# with a report.
if [ "$status" != 0 ] && { [ "$status" != 1 ] || [ ! -s "$report" ]; }; then
  echo "::error::The audit could not run"
  exit 1
fi

# Only an issue that a workflow wrote, because anybody can open one of that title.
# (gh's `--app github-actions` finds none: it asks for another login.)
issue="$(gh issue list --author "github-actions[bot]" --state open --limit 100 \
  --json number,title --jq 'map(select(.title == env.TITLE)) | .[0].number // empty')"

if [ "$status" = 0 ]; then
  if [ -n "$issue" ]; then
    gh issue close "$issue" --comment "No open advisories on $BASE any more."
  fi
  exit 0
fi

if [ -n "$issue" ]; then
  gh issue edit "$issue" --body-file "$report"
else
  gh issue create --title "$TITLE" --body-file "$report"
fi
echo "::error::$BASE has open advisories, see the issue \"$TITLE\""
exit 1
