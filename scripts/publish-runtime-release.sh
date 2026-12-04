#!/usr/bin/env bash
# Publish an immutable versioned release, or stage the verified existing assets for deployment.
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <candidate-assets-dir> <canonical-deployment-dir>" >&2
  exit 2
fi
candidate="$(cd "$1" && pwd)"
mkdir -p "$2"
canonical="$(cd "$2" && pwd)"
if [[ "${candidate}" == "${canonical}" ]]; then
  echo 'Candidate and canonical deployment directories must differ.' >&2
  exit 2
fi
if [[ ! "${RELEASE_TAG:-}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo 'Invalid SemVer release tag.' >&2
  exit 2
fi
expected_commit="$(git rev-parse --verify "${GITHUB_SHA:?}^{commit}")"
ref="refs/tags/${RELEASE_TAG}"
archive=antigravity-chat-bundle.tar.gz
files=("${archive}" "${archive}.sha256" BUILD_INFO.json)
scratch="$(mktemp -d)"
trap 'rm -rf -- "${scratch}"' EXIT

fail() { echo "[publish-release] ERROR: $*" >&2; exit 1; }

validate_assets() {
  local dir="$1" file expected actual
  for file in "${files[@]}"; do
    [[ -s "${dir}/${file}" ]] || fail "Missing release asset ${file}."
  done
  node -e '
    const fs = require("node:fs");
    const [path, tag, sha, version] = process.argv.slice(1);
    const meta = JSON.parse(fs.readFileSync(path, "utf8"));
    if (meta.tag !== tag || meta.commitSha !== sha || meta.version !== version) {
      console.error("Release metadata does not match the selected tag, commit, and version.");
      process.exit(1);
    }
  ' "${dir}/BUILD_INFO.json" "${RELEASE_TAG}" "${expected_commit}" "${RELEASE_VERSION:?}" ||
    fail 'Invalid or mismatched release metadata.'
  expected="$(awk 'NR==1 { print $1 }' "${dir}/${archive}.sha256")"
  actual="$(sha256sum "${dir}/${archive}" | awk '{print $1}')"
  [[ "${expected}" =~ ^[0-9a-f]{64}$ && "${expected}" == "${actual}" ]] || fail 'Release bundle checksum mismatch.'
  if ! tar -xOzf "${dir}/${archive}" BUILD_INFO.json >"${scratch}/inside.json" 2>/dev/null &&
     ! tar -xOzf "${dir}/${archive}" ./BUILD_INFO.json >"${scratch}/inside.json" 2>/dev/null; then
    fail 'Release bundle is missing its embedded metadata.'
  fi
  cmp -s "${dir}/BUILD_INFO.json" "${scratch}/inside.json" || fail 'External and embedded release metadata differ.'
}

remote_tag_commit() {
  local listing
  listing="$(git ls-remote --tags origin "${ref}" "${ref}^{}")" || return 1
  # Annotated tag objects differ from the commits they point to; use Git's peeled ref.
  awk -v ref="${ref}" '$2==ref { tag=$1 } $2==ref "^{}" { peeled=$1 } END { print (peeled ? peeled : tag) }' <<< "${listing}"
}

require_remote_tag() {
  local commit
  commit="$(remote_tag_commit)" || fail "Could not verify remote tag ${RELEASE_TAG}."
  [[ "${commit}" == "${expected_commit}" ]] || fail "Remote tag ${RELEASE_TAG} does not point to ${expected_commit}."
}

validate_assets "${candidate}"
remote_commit="$(remote_tag_commit)" || fail "Could not verify remote tag ${RELEASE_TAG}."
if [[ -n "${remote_commit}" && "${remote_commit}" != "${expected_commit}" ]]; then
  fail "Remote tag ${RELEASE_TAG} already points to a different commit (${remote_commit})."
fi
# Do not turn a transient/permission failure into a publication attempt.
if gh api "repos/${GITHUB_REPOSITORY:?}/releases/tags/${RELEASE_TAG}" >"${scratch}/release.json" 2>"${scratch}/lookup.err"; then
  require_remote_tag
  node -e '
    const release = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    const names = new Set(release.assets.map(asset => asset.name));
    if (release.tag_name !== process.argv[2] || release.draft || release.prerelease ||
        !process.argv.slice(3).every(name => names.has(name))) process.exit(1);
  ' "${scratch}/release.json" "${RELEASE_TAG}" "${files[@]}" || fail 'Existing release is not a complete published bundle.'
  staged="${scratch}/existing"
  mkdir -p "${staged}"
  gh release download "${RELEASE_TAG}" --dir "${staged}" \
    --pattern "${archive}" --pattern "${archive}.sha256" --pattern BUILD_INFO.json
  validate_assets "${staged}"
  require_remote_tag
  for file in "${files[@]}"; do cp -- "${staged}/${file}" "${canonical}/${file}"; done
  echo "[publish-release] Existing ${RELEASE_TAG} is complete and verified; keeping its published assets."
  exit 0
elif ! grep -qE '\(HTTP 404\)[[:space:]]*$' "${scratch}/lookup.err"; then
  cat "${scratch}/lookup.err" >&2
  fail "Could not determine whether release ${RELEASE_TAG} exists."
fi

if [[ -z "${remote_commit}" ]]; then
  if git show-ref --verify --quiet "${ref}"; then
    [[ "$(git rev-parse --verify "${ref}^{commit}")" == "${expected_commit}" ]] ||
      fail "Local tag ${RELEASE_TAG} already points to a different commit."
  else
    git tag -a "${RELEASE_TAG}" "${expected_commit}" -m "Release ${RELEASE_TAG}"
  fi
  # No forced push: fail if another publisher used the name for another commit.
  if ! git push origin "${ref}"; then
    require_remote_tag
  fi
fi
require_remote_tag

generated="${scratch}/generated-notes.md"
if [[ -n "${PREV_TAG:-}" ]]; then
  gh api "repos/${GITHUB_REPOSITORY}/releases/generate-notes" \
    -f tag_name="${RELEASE_TAG}" -f target_commitish="${expected_commit}" \
    -f previous_tag_name="${PREV_TAG}" --jq '.body' >"${generated}" || true
fi
build_id="$(node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).buildId)' "${candidate}/BUILD_INFO.json")"
node scripts/version.mjs notes --version "${RELEASE_VERSION}" --tag "${RELEASE_TAG}" \
  --prev-tag "${PREV_TAG:-}" --sha "${expected_commit}" --build-id "${build_id}" \
  --generated-file "${generated}" --out "${scratch}/release-notes.md"
require_remote_tag
gh release create "${RELEASE_TAG}" "${candidate}/${archive}" "${candidate}/${archive}.sha256" "${candidate}/BUILD_INFO.json" \
  --verify-tag --title "${RELEASE_TAG}" --notes-file "${scratch}/release-notes.md" --latest
require_remote_tag
for file in "${files[@]}"; do cp -- "${candidate}/${file}" "${canonical}/${file}"; done
