#!/usr/bin/env bash
# Build the single dev commit selected by the current main release, never branch HEAD.
set -euo pipefail
if [[ $# -ne 3 ]]; then
  echo "Usage: $0 <git-remote> <fresh-checkout-dir> <release-version>" >&2
  exit 2
fi
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
remote="$1"
checkout="$2"
version="$3"
sha="$(cat "$root/beta-source")"
[[ "$sha" =~ ^[a-f0-9]{40}$ ]] || { echo 'beta-source must contain one full dev commit SHA' >&2; exit 1; }
mkdir "$checkout"
git -C "$checkout" init --quiet
git -C "$checkout" fetch --quiet --depth=1 "$remote" "$sha"
git -C "$checkout" -c advice.detachedHead=false checkout --quiet --detach FETCH_HEAD
[[ "$(git -C "$checkout" rev-parse HEAD)" == "$sha" ]] || { echo 'Paired beta checkout does not match beta-source' >&2; exit 1; }
npm --prefix "$checkout" ci --include=dev --no-audit --no-fund
npm --prefix "$checkout" run typecheck
VITE_BETA_MOUNTED=1 VITE_APP_VERSION="$version" VITE_APP_COMMIT_SHA="${sha:0:8}" npm --prefix "$checkout" run build
test -s "$checkout/server/dist/paired-beta.js"
test -s "$checkout/web/dist/index.html"
grep -q '/beta/assets/' "$checkout/web/dist/index.html"
