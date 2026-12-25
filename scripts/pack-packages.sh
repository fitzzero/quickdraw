#!/usr/bin/env bash
# Builds a checkout of this repository and packs its packages as npm would
# publish them: the tarballs that scripts/try-template.sh tries on the template.
#
# Usage: bash scripts/pack-packages.sh <checkout dir> <tarball dir>
#
# The checkout can be of another commit: CI packs a change's base as well.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: bash scripts/pack-packages.sh <checkout dir> <tarball dir>" >&2
  exit 1
fi
mkdir -p "$2"
tarballs="$(cd "$2" && pwd)"
cd "$1"
bun install --frozen-lockfile --ignore-scripts
bun run build
for manifest in packages/*/package.json; do
  (cd "$(dirname "$manifest")" && npm pack --silent --pack-destination "$tarballs")
done
