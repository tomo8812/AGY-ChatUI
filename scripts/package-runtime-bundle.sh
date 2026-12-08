#!/usr/bin/env bash
# Build the exact archive uploaded by CI from a production build and staged skills.
set -euo pipefail

if [[ $# -ne 5 ]]; then
  echo "Usage: $0 <output-dir> <skills-dir> <version> <tag> <commit-sha>" >&2
  exit 2
fi
mkdir -p "$1"
output_dir="$(cd "$1" && pwd)"
skills_dir="$(cd "$2" && pwd)"
version="$3"
tag="$4"
commit="$5"
cd "$(dirname "${BASH_SOURCE[0]}")/.."

for file in server/dist/index.js server/dist/app.js web/dist/index.html web/dist/sw.js; do
  if [[ ! -s "$file" ]]; then
    echo "Missing production build file: $file" >&2
    exit 1
  fi
done

stage="$(mktemp -d "$output_dir/.agy-bundle-stage.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage"/{server,web,scripts,release}
cp package.json package-lock.json "$stage/"
cp server/package.json "$stage/server/"
cp web/package.json "$stage/web/"
cp scripts/version.mjs "$stage/scripts/"
cp -R server/dist server/scripts "$stage/server/"
cp -R web/dist "$stage/web/"
cp -R deploy "$stage/"
cp -R "$skills_dir" "$stage/builtin-skills"

# Nest beta under server/dist: older and current installers already replace
# that subtree atomically, including when rolling back to a bundle without beta.
paired_info=""
for prior in beta beta-ui; do
  [[ ! -e "$stage/server/dist/$prior" && ! -L "$stage/server/dist/$prior" ]] || {
    echo "Refusing stale prebundled $prior content in server/dist" >&2
    exit 1
  }
done
if [[ -e beta-source || -n "${BETA_BUILD_ROOT:-}" ]]; then
  [[ -f beta-source ]] || { echo 'Refusing a beta build without beta-source in this checkout' >&2; exit 1; }
  beta_sha="$(cat beta-source)"
  [[ "$beta_sha" =~ ^[a-f0-9]{40}$ ]] || { echo 'Invalid beta-source' >&2; exit 1; }
  : "${BETA_BUILD_ROOT:?A paired release must provide the built pinned dev checkout}"
  beta_root="$(cd "$BETA_BUILD_ROOT" && pwd)"
  [[ "$(git -C "$beta_root" rev-parse HEAD)" == "$beta_sha" ]] || { echo 'Staged beta SHA does not match beta-source' >&2; exit 1; }
  beta_dist="$beta_root/web/dist"
  grep -q '/beta/assets/' "$beta_dist/index.html"
  [[ -f "$beta_dist/index.html" && ! -L "$beta_dist/index.html" ]]
  [[ -d "$beta_dist/assets" && ! -L "$beta_dist/assets" ]]
  [[ -z "$(find "$beta_dist/assets" ! -type d ! -type f -print -quit)" ]] || {
    echo 'Beta build assets must contain only regular files and directories' >&2
    exit 1
  }

  beta="$stage/server/dist/beta-ui"
  mkdir -p "$beta/web/dist"
  cp "$beta_dist/index.html" "$beta/web/dist/"
  cp -R "$beta_dist/assets" "$beta/web/dist/"
  paired_info="$beta/BUILD_INFO.json"
  node scripts/version.mjs write-build-info \
    --out "$paired_info" --version "$version" --tag "$tag" --sha "$beta_sha" \
    --files "$beta/web/dist/index.html"
fi

npm --prefix "$stage" ci --omit=dev --workspace=server --no-audit --no-fund
node scripts/version.mjs stamp-manifests --dir "$stage" --version "$version"
node scripts/version.mjs stamp-sw --file "$stage/web/dist/sw.js" --version "$version" --sha "${commit:0:8}"
node scripts/version.mjs write-build-info \
  --out "$stage/BUILD_INFO.json" --version "$version" --tag "$tag" --sha "$commit" \
  --files "$stage/web/dist/index.html,$stage/web/dist/sw.js,$stage/server/dist/app.js,$paired_info"

# Package an explicit runtime-only set; do not include temporary output or app data.
archive="antigravity-chat-bundle.tar.gz"
tar -czf "$stage/release/$archive" -C "$stage" \
  package.json package-lock.json server web scripts deploy builtin-skills node_modules BUILD_INFO.json
(
  cd "$stage/release"
  sha256sum "$archive" > "$archive.sha256"
)
cp "$stage/BUILD_INFO.json" "$stage/release/"
mv -f "$stage/release/$archive" "$stage/release/$archive.sha256" "$stage/release/BUILD_INFO.json" "$output_dir/"
