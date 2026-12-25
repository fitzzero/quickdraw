#!/usr/bin/env bash
# The `upgrade` job of .github/workflows/upgrade-app.yml: upgrades a checkout of an
# app, and hands over what changed as a patch. This one runs code of packages and
# of the app, so its job can only read.
#
# Usage: bash scripts/upgrade-app.sh <app dir> <out dir> <version|latest|next>
#
# <out dir> gets upgrade.patch and notes.md, what the command says it did and what
# it leaves. stdout is the job's outputs:
#
#   changed=true|false
#   version=<version>     what the app has now
#   size=<size>           patch, minor, major or unsure
#   left=true|false       whether something is left to do by hand
#
# It fails, and makes no patch, when the command refuses or the install fails.
set -euo pipefail

# The one place that names the command. Always the newest one: it refuses a version
# newer than itself, and an older one doesn't know the newer notes.
codemod=(bunx @fitzzero/quickdraw-codemod@latest)

# shellcheck source=scripts/upgrade-app-lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/upgrade-app-lib.sh"

[ "$#" -eq 3 ] || fail "usage: upgrade-app.sh <app dir> <out dir> <version|latest|next>"
mkdir -p "$2"
out="$(cd "$2" && pwd)"
to="$3"
cd "$1"

# An app's `prisma generate` can want an address, and nothing here has a database.
export DATABASE_URL="postgresql://nobody:nothing@127.0.0.1:1/none"

status=0
{
  "${codemod[@]}" upgrade . --to "$to" 2>&1 >&3 3>&- < /dev/null | tee "$out/upgrade.log" >&2 \
    || status="${PIPESTATUS[0]}"
} 3> "$out/notes.md"

case "$status" in
  0) left=false ;;
  3) left=true ;;
  *)
    # npm names a version some minutes before it has the files, and the packages of
    # a release come one after another. The command says so for its own install; the
    # rest is the command itself, not there yet or still the one before.
    if grep -qE 'npm is still putting|knows nothing of later releases|quickdraw-[a-z]+-[0-9][^ ]*\.tgz - 404|No version matching .*quickdraw-' \
      "$out/upgrade.log"; then
      fail "npm announced a quickdraw release and does not have all of its files yet. Nothing was opened. The next run picks the release up."
    fi
    fail "quickdraw-codemod upgrade failed (exit code $status). Its message is above. Nothing was opened."
    ;;
esac

# All: an upgrade can bring a file that git doesn't know yet, a link for example.
git add --all
git diff --cached --binary --no-color --no-ext-diff --no-textconv > "$out/upgrade.patch"
if [ ! -s "$out/upgrade.patch" ]; then
  say "Nothing to upgrade."
  printf 'changed=false\nversion=\nsize=\nleft=false\n'
  exit 0
fi
tree="$(git write-tree)"
version="$(locked_version "$tree")" \
  || fail "bun.lock should have one version of quickdraw now. It has: $(locked "$tree" | paste -sd ' ' -)"
size="$(size_from HEAD "$version")"
printf 'changed=true\nversion=%s\nsize=%s\nleft=%s\n' "$version" "$size" "$left"
