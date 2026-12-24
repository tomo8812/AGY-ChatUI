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
# npm still resolves the locked workspace manifests even for the server-only install.
# SDK source is not needed by the deployed, already-built frontend.
if [[ -f web/vendor/apps-sdk-ui/package.json ]]; then
  mkdir -p "$stage/web/vendor/apps-sdk-ui"
  cp web/vendor/apps-sdk-ui/{package.json,LICENSE} "$stage/web/vendor/apps-sdk-ui/"
fi
mkdir -p "$stage/web/vendor/openui-intelligent-ui"
cp web/vendor/openui-intelligent-ui/{package.json,LICENSE} "$stage/web/vendor/openui-intelligent-ui/"
mkdir -p "$stage/web/vendor/openui-react-lang"
cp web/vendor/openui-react-lang/{package.json,LICENSE} "$stage/web/vendor/openui-react-lang/"

cp scripts/version.mjs "$stage/scripts/"
cp -R server/dist server/scripts "$stage/server/"
cp -R web/dist "$stage/web/"
cp -R deploy "$stage/"
cp -R "$skills_dir" "$stage/builtin-skills"

for prior in beta beta-ui; do
  [[ ! -e "$stage/server/dist/$prior" && ! -L "$stage/server/dist/$prior" ]] || {
    echo "Refusing stale prebundled $prior content in server/dist" >&2
    exit 1
  }
done

npm --prefix "$stage" ci --omit=dev --workspace=server --no-audit --no-fund
node scripts/version.mjs stamp-manifests --dir "$stage" --version "$version"
node scripts/version.mjs stamp-sw --file "$stage/web/dist/sw.js" --version "$version" --sha "${commit:0:8}"
node scripts/version.mjs write-build-info \
  --out "$stage/BUILD_INFO.json" --version "$version" --tag "$tag" --sha "$commit" \
  --files "$stage/web/dist/index.html,$stage/web/dist/sw.js,$stage/server/dist/app.js"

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
